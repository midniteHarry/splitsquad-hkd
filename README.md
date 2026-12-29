# SplitSquad HKD

A private, invite-only Splitwise web application built for up to **20 friends**, anchored in **HKD** (`HK$`), powered by **Google Sign-In (Supabase Auth)**, **PostgreSQL Row-Level Security (RLS)**, **AES-256-GCM field encryption**, and **weekly automated HKD FX rate updates (Vercel Cron)**.

---

## Key Features (Phase 1 — Ready Now)

* **Google Sign-In & Login Audit Records**: Every friend signs in with Google, recording their immutable Google UID, Gmail address, display name, login count, and last sign-in timestamp.
* **Invite-Only Registration & Hard 20-User Cap**: Protected by a shareable `?invite=CODE` link, an Admin **Lock Registration** toggle, and a PostgreSQL `BEFORE INSERT` advisory-locked trigger enforcing the 20-user maximum at the database engine level.
* **Full Splitwise Ledger in HKD**:
  * Groups (e.g., *Tokyo Winter Trip*, *HK Weekend Eats*, *Sai Kung Junk Boat*) + Direct 1-on-1 splits.
  * All 4 split modes: **Equal** (fair remainder-cent allocation), **Exact**, **Percent (%)**, and **Shares**.
  * Exact integer-cent (`BIGINT`) accounting — zero floating-point penny drift.
  * **Smart Debt Simplification** (min-cash-flow algorithm) with 1-click **Settle Up** supporting **FPS**, **PayMe**, **AlipayHK**, **Bank Transfer**, and **Cash**.
* **Multi-Currency + Weekly HKD FX Sync**:
  * 12 currencies (`HKD`, `USD`, `JPY`, `TWD`, `CNY`, `GBP`, `EUR`, `SGD`, `AUD`, `CAD`, `KRW`, `THB`).
  * Creation-time FX rate locking on every expense so historical balances never shift.
  * Automated Monday `00:00 UTC` Vercel Cron (`/api/cron/refresh-fx`) that refreshes mid-market HKD rates and keeps Supabase's free PostgreSQL tier awake 24/7.
* **High Security & Encryption**:
  * **Zero third-party npm runtime dependencies** (zero supply-chain bloat on Node.js 22).
  * **TLS 1.3 + HSTS + strict CSP + `X-Robots-Tag: noindex, nofollow`** configured in `vercel.json`.
  * **AES-256-GCM** authenticated encryption (`lib/crypto.js`) for sensitive notes and Phase 2 Discord User IDs.
  * **HMAC-SHA256 signed `HttpOnly` session cookies**.
  * **PostgreSQL Row-Level Security (RLS)** on every table + atomic ACID expense RPC (`create_expense_atomic`).
  * **Immutable Audit Log** + formula-injection-safe **CSV & JSON** ledger backups.

---

## Phase 2 Roadmap (Deferred)

* **Discord Bot Notifications & Targeted User DMs**: Stateless Discord REST API calls from the Vercel backend to post expense cards to your friends' private server channel and DM specific friends for new splits or payment nudges. The database schema (`discord_user_id_enc`, `discord_dm_enabled`) is already prepared.

---

## Local Development & Sandbox Mode

When `SUPABASE_URL` is unset, SplitSquad automatically boots in **Interactive HKD Sandbox Mode** with 6 pre-seeded Hong Kong friends so you can test every workflow immediately:

```bash
npm test      # Run all unit & HTTP API integration tests
npm start     # Start server on http://localhost:3000
```

See [DEPLOY.md](./DEPLOY.md) for the 5-minute production deployment guide to **Vercel + Supabase + Google OAuth**.
