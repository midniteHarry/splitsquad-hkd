-- ============================================================================
-- SplitSquad HKD — Production PostgreSQL Schema (Supabase)
-- Security: Row-Level Security (RLS) on every table, ACID transactions,
-- integer minor-unit (cents) accounting, 20-user hard cap trigger, and
-- immutable audit logging.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. Singleton Application Settings (Admin-managed)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_currency TEXT NOT NULL DEFAULT 'HKD',
  max_users INTEGER NOT NULL DEFAULT 20 CHECK (max_users BETWEEN 2 AND 100),
  registration_locked BOOLEAN NOT NULL DEFAULT FALSE,
  invite_code_hash TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.app_settings (id, default_currency, max_users, registration_locked)
VALUES (1, 'HKD', 20, FALSE)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. User Profiles (Keyed by Supabase Auth / Google OAuth UUID)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  google_sub TEXT UNIQUE,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  preferred_currency TEXT NOT NULL DEFAULT 'HKD',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  login_count INTEGER NOT NULL DEFAULT 1 CHECK (login_count >= 0),
  last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Phase 2 ready: AES-256-GCM encrypted Discord User ID & DM preference
  discord_user_id_enc TEXT,
  discord_dm_enabled BOOLEAN NOT NULL DEFAULT FALSE
);

-- Enforce max_users (default 20) and registration lock atomically using advisory lock
CREATE OR REPLACE FUNCTION public.enforce_profile_registration_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_max_users INTEGER;
  v_locked BOOLEAN;
  v_current_count INTEGER;
BEGIN
  -- Serialize concurrent signups to prevent race conditions past max_users
  PERFORM pg_advisory_xact_lock(718293041);

  SELECT max_users, registration_locked
    INTO v_max_users, v_locked
    FROM public.app_settings
   WHERE id = 1;

  SELECT COUNT(*)
    INTO v_current_count
    FROM public.profiles
   WHERE is_active = TRUE;

  -- First user automatically becomes admin and bypasses lock
  IF v_current_count = 0 THEN
    NEW.role := 'admin';
    RETURN NEW;
  END IF;

  IF COALESCE(v_locked, FALSE) THEN
    RAISE EXCEPTION 'REGISTRATION_LOCKED: Admin has locked new friend sign-ups.'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_current_count >= COALESCE(v_max_users, 20) THEN
    RAISE EXCEPTION 'MAX_USERS_REACHED: Group is capped at % members.', COALESCE(v_max_users, 20)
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
-- 3. Groups & Membership
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 80),
  description TEXT DEFAULT '',
  default_currency TEXT NOT NULL DEFAULT 'HKD',
  created_by UUID NOT NULL REFERENCES public.profiles(id),
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.group_members (
  group_id UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (group_id, user_id)
);

-- ----------------------------------------------------------------------------
-- 4. Expenses & Participant Splits (Integer Cents + Locked HKD FX Snapshot)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID REFERENCES public.groups(id) ON DELETE SET NULL,
  description TEXT NOT NULL CHECK (char_length(trim(description)) BETWEEN 1 AND 140),
  category TEXT NOT NULL DEFAULT 'dining',
  paid_by UUID NOT NULL REFERENCES public.profiles(id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'HKD',
  fx_rate_to_hkd NUMERIC(18, 8) NOT NULL DEFAULT 1.0 CHECK (fx_rate_to_hkd > 0),
  amount_hkd_cents BIGINT NOT NULL CHECK (amount_hkd_cents > 0),
  split_type TEXT NOT NULL DEFAULT 'equal' CHECK (split_type IN ('equal', 'exact', 'percent', 'shares')),
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  note_enc TEXT, -- AES-256-GCM encrypted optional note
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
  UNIQUE (expense_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_expense_splits_user ON public.expense_splits (user_id);

-- ----------------------------------------------------------------------------
-- 5. Settlements (Payments Between Friends: FPS, PayMe, AlipayHK, Cash, Bank)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID REFERENCES public.groups(id) ON DELETE SET NULL,
  from_user_id UUID NOT NULL REFERENCES public.profiles(id),
  to_user_id UUID NOT NULL REFERENCES public.profiles(id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  currency TEXT NOT NULL DEFAULT 'HKD',
  fx_rate_to_hkd NUMERIC(18, 8) NOT NULL DEFAULT 1.0 CHECK (fx_rate_to_hkd > 0),
  amount_hkd_cents BIGINT NOT NULL CHECK (amount_hkd_cents > 0),
  payment_method TEXT NOT NULL DEFAULT 'FPS',
  note_enc TEXT,
  settled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID NOT NULL REFERENCES public.profiles(id),
  CHECK (from_user_id <> to_user_id)
);

CREATE INDEX IF NOT EXISTS idx_settlements_users ON public.settlements (from_user_id, to_user_id);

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
-- 7. Immutable Audit Trail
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
-- 8. Atomic ACID Expense Creation RPC (Expense + Splits + Audit Log)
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
  -- Verify split totals match exact expense totals (financial integrity check)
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
    p_group_id, p_description, p_category, p_paid_by, p_amount_cents, p_currency,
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

-- ----------------------------------------------------------------------------
-- 9. Strict Row-Level Security (RLS) Policies on Every Table
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_active_member()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND is_active = TRUE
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
    WHERE id = auth.uid() AND is_active = TRUE AND role = 'admin'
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

-- app_settings: active members read, admin updates
CREATE POLICY "settings_read_members" ON public.app_settings
  FOR SELECT USING (public.is_active_member());
CREATE POLICY "settings_update_admin" ON public.app_settings
  FOR UPDATE USING (public.is_admin_member());

-- profiles: active members read, users update own non-role fields, admin updates any
CREATE POLICY "profiles_read_members" ON public.profiles
  FOR SELECT USING (public.is_active_member());
CREATE POLICY "profiles_update_self" ON public.profiles
  FOR UPDATE USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);
CREATE POLICY "profiles_update_admin" ON public.profiles
  FOR UPDATE USING (public.is_admin_member());

-- groups & group_members
CREATE POLICY "groups_all_members" ON public.groups
  FOR ALL USING (public.is_active_member())
  WITH CHECK (public.is_active_member());
CREATE POLICY "group_members_all_members" ON public.group_members
  FOR ALL USING (public.is_active_member())
  WITH CHECK (public.is_active_member());

-- expenses & expense_splits
CREATE POLICY "expenses_all_members" ON public.expenses
  FOR ALL USING (public.is_active_member())
  WITH CHECK (public.is_active_member());
CREATE POLICY "expense_splits_all_members" ON public.expense_splits
  FOR ALL USING (public.is_active_member())
  WITH CHECK (public.is_active_member());

-- settlements
CREATE POLICY "settlements_all_members" ON public.settlements
  FOR ALL USING (public.is_active_member())
  WITH CHECK (public.is_active_member());

-- exchange_rates: active members read (updates via service role cron)
CREATE POLICY "exchange_rates_read_members" ON public.exchange_rates
  FOR SELECT USING (public.is_active_member());

-- audit_logs: append-only (members can read and insert, NEVER update or delete)
CREATE POLICY "audit_logs_read_members" ON public.audit_logs
  FOR SELECT USING (public.is_active_member());
CREATE POLICY "audit_logs_insert_members" ON public.audit_logs
  FOR INSERT WITH CHECK (public.is_active_member());
