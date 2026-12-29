# Deploying SplitSquad HKD v3 to Production (Vercel + Supabase + Google OAuth)

Estimated time: **~5 minutes**. Total cost for private friends usage: **\$0/month**.

---

## Step 1: Create Your Free Supabase Project & Run the Schema

1. Go to [supabase.com](https://supabase.com) and create a new project (region: **Singapore** or **Tokyo** for lowest latency from Hong Kong).
2. Open **SQL Editor** → **New query**, paste the full contents of [`supabase/migrations/001_initial_schema.sql`](./supabase/migrations/001_initial_schema.sql), and click **Run**.
   * Creates all 9 tables, enables **Row-Level Security (RLS)** on every table, sets the first registered user as **Admin**, enforces unique case-insensitive per-group nicknames, and installs the ACID `create_expense_atomic` RPC.
3. Go to **Project Settings → API** and copy:
   * `Project URL` → `SUPABASE_URL`
   * `anon public` key → `SUPABASE_ANON_KEY`
   * `service_role secret` key → `SUPABASE_SERVICE_ROLE_KEY`

---

## Step 2: Enable Google Sign-In (2 Supported Paths)

### Path A — Supabase Auth Google OAuth (Recommended for Vercel + Supabase)
1. Open [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials).
2. Create an **OAuth 2.0 Client ID** (Application type: **Web application**):
   * **Authorized redirect URI**: `https://<YOUR-SUPABASE-REF>.supabase.co/auth/v1/callback`
3. In **Supabase Dashboard → Authentication → Providers → Google**, enable Google and paste your **Client ID** and **Client Secret**.
4. In **Supabase Dashboard → Authentication → URL Configuration**:
   * Set **Site URL** to your Vercel domain (e.g. `https://splitsquad-hkd.vercel.app` or `https://split.midnitestrafing.com`).
   * Add `https://<your-domain>/**` to **Redirect URLs**.

### Path B — Direct Google Identity Services (GIS) Popup (Optional)
* Add your site origin (e.g. `https://midniteharry.github.io` or `https://splitsquad-hkd.vercel.app`) under **Authorized JavaScript origins** in Google Cloud Console.
* Set `GOOGLE_CLIENT_ID` in Vercel env vars (or set `googleClientId` inside `public/config.js` for GitHub Pages). Clicking **Continue with Google** then opens Google's official OAuth account-picker popup directly.

---

## Step 3: Deploy to Vercel (Free Hobby Tier)

1. Go to [vercel.com/new](https://vercel.com/new), import `midniteHarry/splitsquad-hkd`, and leave **Framework Preset** as **Other** (zero npm dependencies, no build step required).
2. Generate 3 strong secrets locally:
   ```bash
   openssl rand -hex 32   # -> FIELD_ENCRYPTION_KEY (AES-256-GCM)
   openssl rand -hex 32   # -> SESSION_SECRET (HMAC-SHA256 HttpOnly cookies)
   openssl rand -hex 24   # -> CRON_SECRET (protects weekly FX cron)
   ```
3. Add these **Environment Variables** in Vercel Project Settings:
   * `APP_URL` = `https://<your-domain>`
   * `SUPABASE_URL` = `https://<your-ref>.supabase.co`
   * `SUPABASE_ANON_KEY` = `...`
   * `SUPABASE_SERVICE_ROLE_KEY` = `...`
   * `GOOGLE_CLIENT_ID` = *(optional — for direct GIS popup)*
   * `FIELD_ENCRYPTION_KEY` = *(64 hex chars)*
   * `SESSION_SECRET` = *(64 hex chars)*
   * `CRON_SECRET` = *(48 hex chars)*
4. Click **Deploy**!

---

## Step 4: First Sign-In & Inviting Friends

1. Open your deployed URL and sign in with **Continue with Google** or **Create Account** (username & password of any length). The **very first account** is automatically promoted to **Admin**.
2. Confirm your **Master Display Name** once, then click **`+ New`** next to **GROUPS** to create your first group and copy its shareable **Group Join Code**.
3. Send the URL and Group Join Code to your friends — each friend enters the code and picks their preferred nickname for that group.
4. Once all friends have joined, you can optionally click **Lock New Sign-Ups** in **Admin & Security**.

### Automatic Weekly FX Updates
`vercel.json` schedules `GET /api/cron/refresh-fx` every **Monday at 00:00 UTC**. Vercel automatically sends `Authorization: Bearer <CRON_SECRET>`, refreshes all 12 HKD rates, logs the refresh in `audit_logs`, and keeps Supabase free-tier Postgres continuously active.
