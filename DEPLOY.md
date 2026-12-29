# Deploying SplitSquad HKD to Production (Vercel + Supabase + Google OAuth)

Estimated time: **~5 minutes**. Total cost for ≤ 20 friends: **\$0/month**.

---

## Step 1: Create Your Free Supabase Project & Run the Schema

1. Go to [supabase.com](https://supabase.com) and create a new project (region: **Singapore** or **Tokyo** for lowest latency from Hong Kong).
2. Open **SQL Editor** → **New query**, paste the full contents of [`supabase/migrations/001_initial_schema.sql`](./supabase/migrations/001_initial_schema.sql), and click **Run**.
   * This creates all tables, enables **Row-Level Security (RLS)** on every table, installs the atomic **20-user cap trigger**, and creates the ACID `create_expense_atomic` RPC.
3. Go to **Project Settings → API** and copy:
   * `Project URL` → `SUPABASE_URL`
   * `anon public` key → `SUPABASE_ANON_KEY`
   * `service_role secret` key → `SUPABASE_SERVICE_ROLE_KEY`

---

## Step 2: Enable Google Sign-In in Supabase Auth

1. Open [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials).
2. Create an **OAuth 2.0 Client ID** (Application type: **Web application**):
   * **Authorized redirect URI**:
     ```
     https://<YOUR-SUPABASE-REF>.supabase.co/auth/v1/callback
     ```
3. In **Supabase Dashboard → Authentication → Providers → Google**:
   * Enable **Google** and paste your Google **Client ID** and **Client Secret**.
4. In **Supabase Dashboard → Authentication → URL Configuration**:
   * Set **Site URL** to your Vercel domain (e.g., `https://splitsquad-hkd.vercel.app` or `https://split.midnitestrafing.com`).
   * Add `https://<your-domain>/**` to **Redirect URLs**.

---

## Step 3: Deploy to Vercel (Free Hobby Tier)

1. Push this folder to a **private** GitHub repository under your `midniteHarry` account.
2. Go to [vercel.com/new](https://vercel.com/new), import the repository, and leave **Framework Preset** as **Other** (no build step required — zero npm dependencies!).
3. Generate 3 strong secrets locally in any terminal:
   ```bash
   openssl rand -hex 32   # -> FIELD_ENCRYPTION_KEY (AES-256-GCM)
   openssl rand -hex 32   # -> SESSION_SECRET (HMAC-SHA256 cookies)
   openssl rand -hex 24   # -> CRON_SECRET (protects weekly FX cron)
   ```
4. Add these **Environment Variables** in Vercel Project Settings:
   * `APP_URL` = `https://<your-domain>`
   * `SUPABASE_URL` = `https://<your-ref>.supabase.co`
   * `SUPABASE_ANON_KEY` = `...`
   * `SUPABASE_SERVICE_ROLE_KEY` = `...`
   * `FIELD_ENCRYPTION_KEY` = *(64 hex chars)*
   * `SESSION_SECRET` = *(64 hex chars)*
   * `CRON_SECRET` = *(48 hex chars)*
   * `INVITE_CODE` = *(your chosen passphrase, e.g. `HK-FRIENDS-2026`)*
   * `MAX_USERS` = `20`
5. Click **Deploy**!

---

## Step 4: First Sign-In & Custom Domain (Optional)

1. Open your deployed URL and click **Continue with Google** — the **very first user** to sign in is automatically promoted to **Admin** (no invite code needed for the first user).
2. Open **Friends & Security** → click **Copy Link** and drop the invite link in your friends' private Discord server.
3. Once all friends have joined, click **Lock Registration** to seal the group.
4. *(Optional)* Attach a custom domain (e.g., `split.midnitestrafing.com`) for free in **Vercel → Settings → Domains**, then update **Site URL** & **Redirect URLs** in Supabase Auth.

### Automatic Weekly FX Updates
`vercel.json` schedules `GET /api/cron/refresh-fx` every **Monday at 00:00 UTC**. Vercel automatically sends `Authorization: Bearer <CRON_SECRET>`, refreshes all 12 HKD rates, logs the refresh in `audit_logs`, and keeps your Supabase free-tier Postgres database active continuously.
