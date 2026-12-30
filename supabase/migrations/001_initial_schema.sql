-- ============================================================================
-- SplitSquad HKD v2 — Production PostgreSQL Schema (Supabase)
-- Features:
--   - Dual Auth: Google OAuth + Username/Password (scrypt hashed, no min len)
--   - First registered account automatically becomes Admin
--   - Multi-group isolation with shareable Group Join Codes
--   - Per-group unique (case-insensitive) Preferred Names
--   - Auto-Friends across shared groups + 1-on-1 Friend Expenses
--   - Account-to-Account settlements: Mode A (Net) & Mode B (Selected splits)
--   - Optional Category (default empty), integer cents, AES-256-GCM notes
--   - Row-Level Security (RLS) enabled on every table
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. Singleton Application Settings (Admin-managed)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_currency TEXT NOT NULL DEFAULT 'HKD',
  registration_locked BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.app_settings (id, default_currency, registration_locked)
VALUES (1, 'HKD', FALSE)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. User Profiles (Permanent Unique User ID for Google & Username/PW users)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  username TEXT UNIQUE,
  password_hash TEXT,
  google_sub TEXT UNIQUE,
  email TEXT UNIQUE,
  display_name TEXT NOT NULL,
  needs_display_name_confirm BOOLEAN NOT NULL DEFAULT TRUE,
  avatar_url TEXT,
  avatar_color TEXT NOT NULL DEFAULT '#0F5C43',
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  preferred_currency TEXT NOT NULL DEFAULT 'HKD',
  preferred_theme TEXT NOT NULL DEFAULT 'system' CHECK (preferred_theme IN ('system', 'light', 'dark')),
  preferred_lang TEXT NOT NULL DEFAULT 'en' CHECK (preferred_lang IN ('en', 'zh-HK')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  login_count INTEGER NOT NULL DEFAULT 1 CHECK (login_count >= 0),
  last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Phase 2 ready: AES-256-GCM encrypted Discord User ID & Mobile Push subscription
  discord_user_id_enc TEXT,
  discord_dm_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  push_subscription_enc TEXT,
  CHECK (username IS NOT NULL OR email IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_lower
  ON public.profiles (lower(trim(username)))
  WHERE username IS NOT NULL;

-- Serialize first-user admin promotion and registration lock check atomically
CREATE OR REPLACE FUNCTION public.enforce_profile_registration_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_locked BOOLEAN;
  v_existing_count INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(718293041);

  SELECT registration_locked
    INTO v_locked
    FROM public.app_settings
   WHERE id = 1;

  SELECT COUNT(*)
    INTO v_existing_count
    FROM public.profiles;

  -- Very first registered account automatically becomes global Admin
  IF v_existing_count = 0 THEN
    NEW.role := 'admin';
    RETURN NEW;
  END IF;

  IF COALESCE(v_locked, FALSE) THEN
    RAISE EXCEPTION 'REGISTRATION_LOCKED: Admin has temporarily locked new account registration.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_profile_registration_guard ON public.profiles;
CREATE TRIGGER trg_enforce_profile_registration_guard
  BEFORE INSERT ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_profile_registration_guard();

-- ----------------------------------------------------------------------------
-- 3. Groups & Per-Group Preferred Names
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '',
  default_currency TEXT NOT NULL DEFAULT 'HKD',
  join_code TEXT NOT NULL UNIQUE,
  created_by UUID NOT NULL REFERENCES public.profiles(id),
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_join_code_upper
  ON public.groups (upper(trim(join_code)));

CREATE TABLE IF NOT EXISTS public.group_members (
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  preferred_name TEXT NOT NULL CHECK (char_length(trim(preferred_name)) BETWEEN 1 AND 40),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_id, user_id)
);

-- Enforce unique per-group preferred names (case-insensitive)
CREATE UNIQUE INDEX IF NOT EXISTS idx_group_members_unique_nickname
  ON public.group_members (group_id, lower(trim(preferred_name)));

-- ----------------------------------------------------------------------------
-- 4. Settlements (Mode A: Net Settlement, Mode B: Selected Transactions)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID REFERENCES public.groups(id) ON DELETE SET NULL,
  from_user_id UUID NOT NULL REFERENCES public.profiles(id),
  to_user_id UUID NOT NULL REFERENCES public.profiles(id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'HKD',
  fx_rate_to_hkd NUMERIC(18, 8) NOT NULL DEFAULT 1.0 CHECK (fx_rate_to_hkd > 0),
  amount_hkd_cents BIGINT NOT NULL CHECK (amount_hkd_cents >= 0),
  settlement_mode TEXT NOT NULL DEFAULT 'net' CHECK (settlement_mode IN ('net', 'selected')),
  payment_method TEXT NOT NULL DEFAULT 'FPS',
  note_enc TEXT,
  settled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID NOT NULL REFERENCES public.profiles(id),
  CHECK (from_user_id <> to_user_id)
);

CREATE INDEX IF NOT EXISTS idx_settlements_users ON public.settlements (from_user_id, to_user_id);

-- ----------------------------------------------------------------------------
-- 5. Expenses & Participant Splits (Optional Category, Locked HKD FX, Per-Split Status)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID REFERENCES public.groups(id) ON DELETE SET NULL,
  description TEXT NOT NULL CHECK (char_length(trim(description)) BETWEEN 1 AND 140),
  category TEXT NOT NULL DEFAULT '',
  paid_by UUID NOT NULL REFERENCES public.profiles(id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'HKD',
  fx_rate_to_hkd NUMERIC(18, 8) NOT NULL DEFAULT 1.0 CHECK (fx_rate_to_hkd > 0),
  amount_hkd_cents BIGINT NOT NULL CHECK (amount_hkd_cents > 0),
  split_type TEXT NOT NULL DEFAULT 'equal' CHECK (split_type IN ('equal', 'exact', 'percent', 'shares')),
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  note_enc TEXT,
  created_by UUID NOT NULL REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_expenses_group_date ON public.expenses (group_id, expense_date DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_expenses_paid_by ON public.expenses (paid_by) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.expense_splits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id UUID NOT NULL REFERENCES public.expenses(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id),
  owed_cents BIGINT NOT NULL CHECK (owed_cents >= 0),
  owed_hkd_cents BIGINT NOT NULL CHECK (owed_hkd_cents >= 0),
  share_value NUMERIC(12, 4) NOT NULL DEFAULT 1,
  settled_by_settlement_id UUID REFERENCES public.settlements(id) ON DELETE SET NULL,
  settled_at TIMESTAMPTZ,
  UNIQUE (expense_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_expense_splits_user ON public.expense_splits (user_id);
CREATE INDEX IF NOT EXISTS idx_expense_splits_settlement ON public.expense_splits (settled_by_settlement_id) WHERE settled_by_settlement_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 6. Weekly Exchange Rates (HKD Base)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.exchange_rates (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  base_currency TEXT NOT NULL DEFAULT 'HKD',
  rates_json JSONB NOT NULL,
  source TEXT NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  next_refresh_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days')
);

-- ----------------------------------------------------------------------------
-- 7. Immutable Audit Trail (Admin Panel)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES public.profiles(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);

-- ----------------------------------------------------------------------------
-- 8. Atomic ACID Expense Creation RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_expense_atomic(
  p_group_id UUID,
  p_description TEXT,
  p_category TEXT,
  p_paid_by UUID,
  p_amount_cents BIGINT,
  p_currency TEXT,
  p_fx_rate_to_hkd NUMERIC,
  p_amount_hkd_cents BIGINT,
  p_split_type TEXT,
  p_expense_date DATE,
  p_note_enc TEXT,
  p_created_by UUID,
  p_splits JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_expense_id UUID;
  v_split JSONB;
  v_sum_cents BIGINT := 0;
  v_sum_hkd BIGINT := 0;
BEGIN
  FOR v_split IN SELECT * FROM jsonb_array_elements(p_splits)
  LOOP
    v_sum_cents := v_sum_cents + (v_split->>'owed_cents')::BIGINT;
    v_sum_hkd := v_sum_hkd + (v_split->>'owed_hkd_cents')::BIGINT;
  END LOOP;

  IF v_sum_cents <> p_amount_cents OR v_sum_hkd <> p_amount_hkd_cents THEN
    RAISE EXCEPTION 'SPLIT_TOTAL_MISMATCH: Splits must sum exactly to expense total.';
  END IF;

  INSERT INTO public.expenses (
    group_id, description, category, paid_by, amount_cents, currency,
    fx_rate_to_hkd, amount_hkd_cents, split_type, expense_date, note_enc, created_by
  )
  VALUES (
    p_group_id, p_description, COALESCE(p_category, ''), p_paid_by, p_amount_cents, p_currency,
    p_fx_rate_to_hkd, p_amount_hkd_cents, p_split_type, p_expense_date, p_note_enc, p_created_by
  )
  RETURNING id INTO v_expense_id;

  INSERT INTO public.expense_splits (expense_id, user_id, owed_cents, owed_hkd_cents, share_value)
  SELECT
    v_expense_id,
    (s->>'user_id')::UUID,
    (s->>'owed_cents')::BIGINT,
    (s->>'owed_hkd_cents')::BIGINT,
    COALESCE((s->>'share_value')::NUMERIC, 1)
  FROM jsonb_array_elements(p_splits) AS s;

  INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, summary, metadata)
  VALUES (
    p_created_by,
    'expense.created',
    'expense',
    v_expense_id::TEXT,
    format('Added "%s" (%s %s)', p_description, p_currency, to_char(p_amount_cents / 100.0, 'FM999999990.00')),
    jsonb_build_object('amount_cents', p_amount_cents, 'currency', p_currency, 'amount_hkd_cents', p_amount_hkd_cents)
  );

  RETURN v_expense_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_expense_atomic(
  p_expense_id UUID,
  p_group_id UUID,
  p_description TEXT,
  p_category TEXT,
  p_paid_by UUID,
  p_amount_cents BIGINT,
  p_currency TEXT,
  p_fx_rate_to_hkd NUMERIC,
  p_amount_hkd_cents BIGINT,
  p_split_type TEXT,
  p_expense_date DATE,
  p_note_enc TEXT,
  p_actor_id UUID,
  p_splits JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_split JSONB;
  v_sum_cents BIGINT := 0;
  v_sum_hkd BIGINT := 0;
  v_settled_count INTEGER := 0;
BEGIN
  SELECT COUNT(*) INTO v_settled_count
    FROM public.expense_splits
   WHERE expense_id = p_expense_id AND settled_by_settlement_id IS NOT NULL;

  IF v_settled_count > 0 THEN
    RAISE EXCEPTION 'EXPENSE_HAS_SETTLED_SPLITS: Undo the linked settlement first before editing.'
      USING ERRCODE = 'P0002';
  END IF;

  FOR v_split IN SELECT * FROM jsonb_array_elements(p_splits)
  LOOP
    v_sum_cents := v_sum_cents + (v_split->>'owed_cents')::BIGINT;
    v_sum_hkd := v_sum_hkd + (v_split->>'owed_hkd_cents')::BIGINT;
  END LOOP;

  IF v_sum_cents <> p_amount_cents OR v_sum_hkd <> p_amount_hkd_cents THEN
    RAISE EXCEPTION 'SPLIT_TOTAL_MISMATCH: Splits must sum exactly to expense total.';
  END IF;

  UPDATE public.expenses
     SET group_id = p_group_id,
         description = p_description,
         category = COALESCE(p_category, ''),
         paid_by = p_paid_by,
         amount_cents = p_amount_cents,
         currency = p_currency,
         fx_rate_to_hkd = p_fx_rate_to_hkd,
         amount_hkd_cents = p_amount_hkd_cents,
         split_type = p_split_type,
         expense_date = p_expense_date,
         note_enc = p_note_enc,
         updated_at = NOW()
   WHERE id = p_expense_id AND deleted_at IS NULL;

  DELETE FROM public.expense_splits WHERE expense_id = p_expense_id;

  INSERT INTO public.expense_splits (expense_id, user_id, owed_cents, owed_hkd_cents, share_value)
  SELECT
    p_expense_id,
    (s->>'user_id')::UUID,
    (s->>'owed_cents')::BIGINT,
    (s->>'owed_hkd_cents')::BIGINT,
    COALESCE((s->>'share_value')::NUMERIC, 1)
  FROM jsonb_array_elements(p_splits) AS s;

  INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, summary, metadata)
  VALUES (
    p_actor_id,
    'expense.updated',
    'expense',
    p_expense_id::TEXT,
    format('Updated "%s" (%s %s)', p_description, p_currency, to_char(p_amount_cents / 100.0, 'FM999999990.00')),
    jsonb_build_object('amount_cents', p_amount_cents, 'currency', p_currency, 'amount_hkd_cents', p_amount_hkd_cents)
  );

  RETURN p_expense_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Strict Row-Level Security (RLS) on Every Table
-- Note: Server API uses service_role key with explicit session authorization;
-- RLS denies all direct anonymous/client-side PostgREST access by default.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_active_member()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE auth_user_id = auth.uid() AND is_active = TRUE
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin_member()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE auth_user_id = auth.uid() AND is_active = TRUE AND role = 'admin'
  );
$$;

ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_splits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "settings_read_members" ON public.app_settings FOR SELECT USING (public.is_active_member());
CREATE POLICY "settings_update_admin" ON public.app_settings FOR UPDATE USING (public.is_admin_member());
CREATE POLICY "profiles_read_self_or_admin" ON public.profiles FOR SELECT USING (auth_user_id = auth.uid() OR public.is_admin_member());
CREATE POLICY "profiles_update_admin" ON public.profiles FOR UPDATE USING (public.is_admin_member());
CREATE POLICY "groups_read_member" ON public.groups FOR SELECT USING (
  public.is_admin_member() OR EXISTS (
    SELECT 1 FROM public.group_members gm
    JOIN public.profiles p ON p.id = gm.user_id
    WHERE gm.group_id = groups.id AND p.auth_user_id = auth.uid()
  )
);
CREATE POLICY "group_members_read_member" ON public.group_members FOR SELECT USING (
  public.is_admin_member() OR EXISTS (
    SELECT 1 FROM public.group_members gm2
    JOIN public.profiles p ON p.id = gm2.user_id
    WHERE gm2.group_id = group_members.group_id AND p.auth_user_id = auth.uid()
  )
);
CREATE POLICY "expenses_read_member" ON public.expenses FOR SELECT USING (public.is_active_member());
CREATE POLICY "expense_splits_read_member" ON public.expense_splits FOR SELECT USING (public.is_active_member());
CREATE POLICY "settlements_read_member" ON public.settlements FOR SELECT USING (public.is_active_member());
CREATE POLICY "exchange_rates_read_members" ON public.exchange_rates FOR SELECT USING (public.is_active_member());
CREATE POLICY "audit_logs_read_admin" ON public.audit_logs FOR SELECT USING (public.is_admin_member());

-- ----------------------------------------------------------------------------
-- 10. Explicit Role Grants (Required for Supabase PostgreSQL 17 + PostgREST)
-- ----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO service_role, authenticated, anon;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO service_role;
NOTIFY pgrst, 'reload schema';
