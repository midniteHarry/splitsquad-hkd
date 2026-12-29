# SplitSquad HKD (v2)

A private friends-only Splitwise web application anchored in **HKD** (`HK$`), built with zero third-party npm runtime dependencies for **Vercel Serverless + Supabase PostgreSQL RLS**, with an instant live static preview at **https://midniteharry.github.io/splitsquad-hkd/**.

---

## Key Features (v2)

* **Dual Authentication (Landing Page)**:
  * **Username & Password** with no length restriction (e.g. `a` / `123`), hashed server-side via `crypto.scrypt` + per-user random salt.
  * **Google 1-Click Sign-In** (Supabase OAuth in production; quick demo picker + fresh onboarding in sandbox).
  * Every user receives a permanent unique User ID and confirms their **Master Display Name** on first sign-in.
* **Multi-Group Isolation & Per-Group Preferred Names**:
  * New users start with a clean blank dashboard and an onboarding arrow pointing to **`+ New`** beside **Groups** (Create New Group with shareable **Group Code**, or Join Group by verifying a Group Code).
  * Set a unique (case-insensitive) **preferred nickname per group** (e.g. Master Name `Harry Lam` → `Harry` in *Tokyo Winter Trip*, `LamLam` in *HK Weekend Eats*, `H` in *Sai Kung Junk Boat*), live-updated across that group's expenses.
  * Any member can share the Group Code and edit their nickname; Creators/Admin can rotate codes and remove settled members; leaving requires `HK$0.00` unsettled balance in that group.
* **Auto-Friends & 1-on-1 Splits**:
  * Anyone sharing at least one group automatically appears under **`FRIENDS`** (above **`GROUPS`**) on the sidebar.
  * `+ Add Expense` includes a **`[ Group ]` / `[ Friend ]`** toggle:
    * **Group**: Strictly limited to members of that group using their per-group preferred names.
    * **Friend (1-on-1)**: Searchable & scrollable picker selecting one friend, showing their **Master Display Name** with grey hint text listing shared groups and group nicknames.
  * **Category is optional** (defaults to empty `None`). Supports **Equal**, **Exact**, **Percent (%)**, and **Shares** in 12 currencies with locked HKD FX snapshots.
* **Account-to-Account Dual Settlements & Undo**:
  * **Mode A — Net Balance Settlement**: Calculates the exact net difference between two accounts across all shared groups & 1-on-1, and automatically marks all pending items between them as **Settled**.
  * **Mode B — Selected Transaction Settlement**: Choose specific pending transactions to pay without touching unselected items or reverse debts.
  * Instant settle by either party with 1-click **Undo** logged to the Admin Audit Log.
* **Admin-Only Security Panel**:
  * First registered account automatically becomes **Admin**; the **Admin & Security** tab (including Activity Audit Log, Registration Lock toggle, **Admin Password Reset**, and CSV/JSON Backups) is hidden from all non-admin members.

---

## Local Commands & Deployment

```bash
npm test      # Run all 14 automated unit, security, UI & API tests
npm start     # Start local server on http://localhost:3000
```

See [DEPLOY.md](./DEPLOY.md) for the 5-minute production setup on **Vercel + Supabase + Google OAuth**.
