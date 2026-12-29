import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createSandboxSeed } from './demo-seed.js';
import { decryptField, encryptField, generateInviteCode, hashSecret, timingSafeEqualStr } from './crypto.js';
import { fetchWeeklyFxRates, getFxRateToHkd } from './fx.js';
import { computeSplits } from './ledger.js';

export function isSupabaseConfigured() {
  return Boolean(
    process.env.SUPABASE_URL &&
    process.env.SUPABASE_ANON_KEY &&
    process.env.SUPABASE_SERVICE_ROLE_KEY
  );
}

const AVATAR_PALETTE = ['#0F5C43', '#2B5B84', '#8B4A2B', '#5B4B8A', '#9C6B1E', '#7D3C56', '#1F6E7A', '#6E4B2B'];

function computeInitials(name) {
  const parts = String(name || 'FR').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function sanitizeUserForClient(u) {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    avatarInitials: u.avatarInitials || computeInitials(u.displayName),
    avatarColor: u.avatarColor || AVATAR_PALETTE[Math.abs(hashToInt(u.id)) % AVATAR_PALETTE.length],
    avatarUrl: u.avatarUrl || null,
    role: u.role,
    preferredCurrency: u.preferredCurrency || 'HKD',
    isActive: u.isActive !== false,
    loginCount: u.loginCount ?? 1,
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
    discordLinked: Boolean(u.discordUserIdEnc),
    discordDmEnabled: Boolean(u.discordDmEnabled),
  };
}

function hashToInt(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return h;
}

function safeDecryptNote(noteEnc) {
  if (!noteEnc) return '';
  try {
    return decryptField(noteEnc);
  } catch {
    return '[Encrypted note unavailable]';
  }
}

function sanitizeExpenseForClient(e) {
  return {
    id: e.id,
    groupId: e.groupId || null,
    description: e.description,
    category: e.category || 'dining',
    paidBy: e.paidBy,
    amountCents: Number(e.amountCents),
    currency: e.currency || 'HKD',
    fxRateToHkd: Number(e.fxRateToHkd),
    amountHkdCents: Number(e.amountHkdCents),
    splitType: e.splitType || 'equal',
    splits: (e.splits || []).map((s) => ({
      userId: s.userId,
      owedCents: Number(s.owedCents),
      owedHkdCents: Number(s.owedHkdCents),
      shareValue: Number(s.shareValue ?? 1),
    })),
    expenseDate: e.expenseDate,
    note: safeDecryptNote(e.noteEnc),
    noteEncrypted: Boolean(e.noteEnc),
    createdBy: e.createdBy,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    deletedAt: e.deletedAt || null,
  };
}

function sanitizeSettlementForClient(s) {
  return {
    id: s.id,
    groupId: s.groupId || null,
    fromUserId: s.fromUserId,
    toUserId: s.toUserId,
    amountCents: Number(s.amountCents),
    currency: s.currency || 'HKD',
    fxRateToHkd: Number(s.fxRateToHkd),
    amountHkdCents: Number(s.amountHkdCents),
    paymentMethod: s.paymentMethod || 'FPS',
    note: safeDecryptNote(s.noteEnc),
    settledAt: s.settledAt,
    createdBy: s.createdBy,
  };
}

// ============================================================================
// Sandbox Store (Instant Local Prototype & Testable In-Memory/JSON Backend)
// ============================================================================
export class SandboxStore {
  constructor({ persistPath = null } = {}) {
    this.persistPath = persistPath;
    this.state = this._loadInitialState();
  }

  _loadInitialState() {
    if (this.persistPath && fs.existsSync(this.persistPath)) {
      try {
        const raw = fs.readFileSync(this.persistPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.users)) {
          return parsed;
        }
      } catch {
        // Fallback to clean seed if state file is corrupted
      }
    }
    return createSandboxSeed();
  }

  _save() {
    if (!this.persistPath) return;
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      fs.writeFileSync(this.persistPath, JSON.stringify(this.state, null, 2), 'utf8');
    } catch {
      // Ignore on read-only serverless filesystem
    }
  }

  _appendAudit(actorId, action, entityType, entityId, summary) {
    this.state.auditLogs.unshift({
      id: `aud_${crypto.randomBytes(6).toString('hex')}`,
      actorId,
      action,
      entityType,
      entityId: entityId ? String(entityId) : null,
      summary,
      createdAt: new Date().toISOString(),
    });
    if (this.state.auditLogs.length > 250) {
      this.state.auditLogs.length = 250;
    }
  }

  getMode() {
    return 'sandbox';
  }

  async getPublicStatus() {
    const activeCount = this.state.users.filter((u) => u.isActive !== false).length;
    return {
      mode: 'sandbox',
      defaultCurrency: this.state.settings.defaultCurrency,
      activeUsers: activeCount,
      maxUsers: this.state.settings.maxUsers,
      registrationLocked: this.state.settings.registrationLocked,
      demoAccounts: this.state.users
        .filter((u) => u.isActive !== false)
        .map((u) => ({
          id: u.id,
          email: u.email,
          displayName: u.displayName,
          role: u.role,
          avatarInitials: u.avatarInitials || computeInitials(u.displayName),
          avatarColor: u.avatarColor,
        })),
      demoInviteHint: this.state.settings.inviteCode,
    };
  }

  async getUserById(userId) {
    const u = this.state.users.find((x) => x.id === userId && x.isActive !== false);
    return u ? sanitizeUserForClient(u) : null;
  }

  async sandboxLoginExisting(userId) {
    const u = this.state.users.find((x) => x.id === userId && x.isActive !== false);
    if (!u) {
      const err = new Error('Account not found or deactivated.');
      err.status = 404;
      throw err;
    }
    u.loginCount = (u.loginCount || 0) + 1;
    u.lastLoginAt = new Date().toISOString();
    this._appendAudit(u.id, 'auth.login', 'profile', u.id, `${u.displayName} signed in with Google (${u.email})`);
    this._save();
    return sanitizeUserForClient(u);
  }

  async registerOrLoginGoogleUser({ email, displayName, googleSub, avatarUrl, inviteCode }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      const err = new Error('A valid Google email address is required.');
      err.status = 400;
      throw err;
    }

    const existing = this.state.users.find((u) => u.email.toLowerCase() === cleanEmail);
    if (existing) {
      if (existing.isActive === false) {
        const err = new Error('This account has been deactivated by the group admin.');
        err.status = 403;
        throw err;
      }
      existing.loginCount = (existing.loginCount || 0) + 1;
      existing.lastLoginAt = new Date().toISOString();
      if (avatarUrl) existing.avatarUrl = avatarUrl;
      this._appendAudit(existing.id, 'auth.login', 'profile', existing.id, `${existing.displayName} signed in with Google`);
      this._save();
      return sanitizeUserForClient(existing);
    }

    // New user registration checks: lock + invite code + 20-user cap
    const activeCount = this.state.users.filter((u) => u.isActive !== false).length;
    if (activeCount > 0) {
      if (this.state.settings.registrationLocked) {
        const err = new Error('Registration is currently locked by the admin.');
        err.status = 403;
        throw err;
      }
      if (activeCount >= this.state.settings.maxUsers) {
        const err = new Error(`Group member limit reached (${this.state.settings.maxUsers}/${this.state.settings.maxUsers}).`);
        err.status = 403;
        throw err;
      }
      const expectedCode = this.state.settings.inviteCode;
      if (expectedCode && !timingSafeEqualStr(String(inviteCode || '').trim(), expectedCode)) {
        const err = new Error('Invalid or missing group invite code. Ask a friend for the invite link.');
        err.status = 403;
        throw err;
      }
    }

    const cleanName = String(displayName || cleanEmail.split('@')[0]).trim().slice(0, 60);
    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const newUser = {
      id,
      googleSub: googleSub || `google-oauth2|${crypto.randomBytes(6).toString('hex')}`,
      email: cleanEmail,
      displayName: cleanName,
      avatarInitials: computeInitials(cleanName),
      avatarColor: AVATAR_PALETTE[this.state.users.length % AVATAR_PALETTE.length],
      avatarUrl: avatarUrl || null,
      role: activeCount === 0 ? 'admin' : 'member',
      preferredCurrency: 'HKD',
      isActive: true,
      loginCount: 1,
      lastLoginAt: nowIso,
      createdAt: nowIso,
      discordUserIdEnc: null,
      discordDmEnabled: false,
    };

    this.state.users.push(newUser);
    this._appendAudit(id, 'auth.registered', 'profile', id, `${cleanName} (${cleanEmail}) registered via Google Sign-In`);
    this._save();
    return sanitizeUserForClient(newUser);
  }

  async getBootstrap(currentUserId) {
    const me = this.state.users.find((u) => u.id === currentUserId && u.isActive !== false);
    if (!me) {
      const err = new Error('Unauthorized');
      err.status = 401;
      throw err;
    }

    return {
      mode: 'sandbox',
      currentUser: sanitizeUserForClient(me),
      users: this.state.users.map(sanitizeUserForClient),
      groups: this.state.groups.filter((g) => !g.archived),
      expenses: this.state.expenses.filter((e) => !e.deletedAt).map(sanitizeExpenseForClient),
      settlements: this.state.settlements.map(sanitizeSettlementForClient),
      exchangeRates: this.state.exchangeRates,
      settings: {
        defaultCurrency: this.state.settings.defaultCurrency,
        maxUsers: this.state.settings.maxUsers,
        registrationLocked: this.state.settings.registrationLocked,
        inviteCode: me.role === 'admin' ? this.state.settings.inviteCode : undefined,
        updatedAt: this.state.settings.updatedAt,
      },
      auditLogs: this.state.auditLogs.slice(0, 80),
      securityStatus: {
        encryptionCipher: 'AES-256-GCM',
        sessionSigning: 'HMAC-SHA256 HttpOnly Cookie',
        rlsPolicyReady: true,
        robotsNoIndex: true,
        productionKeyConfigured: Boolean(process.env.FIELD_ENCRYPTION_KEY),
        supabaseConnected: false,
      },
    };
  }

  async createGroup(actorId, { name, description, defaultCurrency, memberIds }) {
    const cleanName = String(name || '').trim();
    if (!cleanName || cleanName.length > 80) {
      const err = new Error('Group name must be between 1 and 80 characters.');
      err.status = 400;
      throw err;
    }
    const activeIds = new Set(this.state.users.filter((u) => u.isActive !== false).map((u) => u.id));
    const uniqueMembers = Array.from(new Set([actorId, ...(Array.isArray(memberIds) ? memberIds : [])])).filter((id) =>
      activeIds.has(id)
    );
    if (uniqueMembers.length < 2) {
      const err = new Error('Select at least 2 friends for a group.');
      err.status = 400;
      throw err;
    }

    const group = {
      id: `grp_${crypto.randomBytes(6).toString('hex')}`,
      name: cleanName,
      description: String(description || '').trim().slice(0, 160),
      defaultCurrency: String(defaultCurrency || 'HKD').toUpperCase(),
      memberIds: uniqueMembers,
      createdBy: actorId,
      archived: false,
      createdAt: new Date().toISOString(),
    };
    this.state.groups.unshift(group);
    const actor = this.state.users.find((u) => u.id === actorId);
    this._appendAudit(actorId, 'group.created', 'group', group.id, `${actor?.displayName || 'User'} created group "${group.name}"`);
    this._save();
    return group;
  }

  async createExpense(actorId, payload) {
    const cleanDesc = String(payload.description || '').trim();
    if (!cleanDesc || cleanDesc.length > 140) {
      const err = new Error('Description must be between 1 and 140 characters.');
      err.status = 400;
      throw err;
    }
    const currency = String(payload.currency || 'HKD').toUpperCase();
    const amountCents = Math.round(Number(payload.amountCents));
    const fxRateToHkd = getFxRateToHkd(currency, this.state.exchangeRates.rates);
    const calc = computeSplits({
      amountCents,
      fxRateToHkd,
      splitType: payload.splitType || 'equal',
      participants: payload.participants,
    });

    const paidBy = payload.paidBy || actorId;
    if (!this.state.users.some((u) => u.id === paidBy)) {
      const err = new Error('Invalid payer selected.');
      err.status = 400;
      throw err;
    }

    const nowIso = new Date().toISOString();
    const expense = {
      id: `exp_${crypto.randomBytes(6).toString('hex')}`,
      groupId: payload.groupId || null,
      description: cleanDesc,
      category: String(payload.category || 'dining'),
      paidBy,
      amountCents: calc.amountCents,
      currency,
      fxRateToHkd: calc.fxRateToHkd,
      amountHkdCents: calc.amountHkdCents,
      splitType: calc.splitType,
      splits: calc.splits,
      expenseDate: String(payload.expenseDate || nowIso.slice(0, 10)).slice(0, 10),
      noteEnc: payload.note ? encryptField(String(payload.note).trim().slice(0, 500)) : null,
      createdBy: actorId,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    };

    this.state.expenses.unshift(expense);
    const actor = this.state.users.find((u) => u.id === actorId);
    this._appendAudit(
      actorId,
      'expense.created',
      'expense',
      expense.id,
      `${actor?.displayName || 'User'} added "${expense.description}" (${currency} ${(expense.amountCents / 100).toFixed(2)} -> HK$${(expense.amountHkdCents / 100).toFixed(2)})`
    );
    this._save();
    return sanitizeExpenseForClient(expense);
  }

  async deleteExpense(actorId, expenseId) {
    const exp = this.state.expenses.find((e) => e.id === expenseId && !e.deletedAt);
    if (!exp) {
      const err = new Error('Expense not found.');
      err.status = 404;
      throw err;
    }
    const actor = this.state.users.find((u) => u.id === actorId);
    if (exp.createdBy !== actorId && exp.paidBy !== actorId && actor?.role !== 'admin') {
      const err = new Error('Only the creator, payer, or admin can delete an expense.');
      err.status = 403;
      throw err;
    }
    exp.deletedAt = new Date().toISOString();
    this._appendAudit(actorId, 'expense.deleted', 'expense', exp.id, `${actor?.displayName || 'User'} deleted "${exp.description}"`);
    this._save();
    return { deleted: true, id: expenseId };
  }

  async createSettlement(actorId, payload) {
    const fromUserId = payload.fromUserId;
    const toUserId = payload.toUserId;
    if (!fromUserId || !toUserId || fromUserId === toUserId) {
      const err = new Error('Choose two different friends for a settlement.');
      err.status = 400;
      throw err;
    }
    const amountCents = Math.round(Number(payload.amountCents));
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      const err = new Error('Settlement amount must be greater than zero.');
      err.status = 400;
      throw err;
    }
    const currency = String(payload.currency || 'HKD').toUpperCase();
    const fxRateToHkd = getFxRateToHkd(currency, this.state.exchangeRates.rates);
    const amountHkdCents = Math.round(amountCents * fxRateToHkd);

    const settlement = {
      id: `stl_${crypto.randomBytes(6).toString('hex')}`,
      groupId: payload.groupId || null,
      fromUserId,
      toUserId,
      amountCents,
      currency,
      fxRateToHkd,
      amountHkdCents,
      paymentMethod: String(payload.paymentMethod || 'FPS').slice(0, 32),
      noteEnc: payload.note ? encryptField(String(payload.note).trim().slice(0, 300)) : null,
      settledAt: new Date().toISOString(),
      createdBy: actorId,
    };

    this.state.settlements.unshift(settlement);
    const fromUser = this.state.users.find((u) => u.id === fromUserId);
    const toUser = this.state.users.find((u) => u.id === toUserId);
    this._appendAudit(
      actorId,
      'settlement.recorded',
      'settlement',
      settlement.id,
      `${fromUser?.displayName || fromUserId} settled HK$${(amountHkdCents / 100).toFixed(2)} with ${toUser?.displayName || toUserId} via ${settlement.paymentMethod}`
    );
    this._save();
    return sanitizeSettlementForClient(settlement);
  }

  async refreshFxRates(actorId = null) {
    const fresh = await fetchWeeklyFxRates();
    this.state.exchangeRates = {
      baseCurrency: fresh.baseCurrency,
      rates: fresh.rates,
      source: fresh.source,
      fetchedAt: fresh.fetchedAt,
      nextRefreshAt: fresh.nextRefreshAt,
    };
    this._appendAudit(
      actorId,
      'fx.refreshed',
      'exchange_rates',
      '1',
      `Weekly HKD FX rates refreshed (${fresh.source})`
    );
    this._save();
    return this.state.exchangeRates;
  }

  async updatePreferences(userId, { preferredCurrency, displayName }) {
    const u = this.state.users.find((x) => x.id === userId);
    if (!u) {
      const err = new Error('User not found.');
      err.status = 404;
      throw err;
    }
    if (preferredCurrency) {
      u.preferredCurrency = String(preferredCurrency).toUpperCase();
    }
    if (displayName && String(displayName).trim().length >= 1) {
      u.displayName = String(displayName).trim().slice(0, 60);
      u.avatarInitials = computeInitials(u.displayName);
    }
    this._save();
    return sanitizeUserForClient(u);
  }

  async updateAdminSettings(actorId, updates) {
    const actor = this.state.users.find((u) => u.id === actorId);
    if (!actor || actor.role !== 'admin') {
      const err = new Error('Admin privileges required.');
      err.status = 403;
      throw err;
    }
    if (typeof updates.registrationLocked === 'boolean') {
      this.state.settings.registrationLocked = updates.registrationLocked;
      this._appendAudit(
        actorId,
        'settings.registration_lock',
        'app_settings',
        '1',
        `${actor.displayName} ${updates.registrationLocked ? 'locked' : 'unlocked'} new friend registration`
      );
    }
    if (updates.rotateInviteCode) {
      this.state.settings.inviteCode = generateInviteCode();
      this._appendAudit(actorId, 'settings.invite_rotated', 'app_settings', '1', `${actor.displayName} rotated the group invite code`);
    }
    if (updates.maxUsers !== undefined) {
      const parsed = Number(updates.maxUsers);
      if (Number.isInteger(parsed) && parsed >= 2 && parsed <= 50) {
        this.state.settings.maxUsers = parsed;
      }
    }
    this.state.settings.updatedAt = new Date().toISOString();
    this._save();
    return { ...this.state.settings };
  }

  async toggleMemberActive(actorId, targetUserId, isActive) {
    const actor = this.state.users.find((u) => u.id === actorId);
    if (!actor || actor.role !== 'admin') {
      const err = new Error('Admin privileges required.');
      err.status = 403;
      throw err;
    }
    if (targetUserId === actorId) {
      const err = new Error('Admin cannot deactivate themselves.');
      err.status = 400;
      throw err;
    }
    const target = this.state.users.find((u) => u.id === targetUserId);
    if (!target) {
      const err = new Error('Member not found.');
      err.status = 404;
      throw err;
    }
    target.isActive = Boolean(isActive);
    this._appendAudit(
      actorId,
      target.isActive ? 'member.reactivated' : 'member.deactivated',
      'profile',
      target.id,
      `${actor.displayName} ${target.isActive ? 'reactivated' : 'deactivated'} ${target.displayName}`
    );
    this._save();
    return sanitizeUserForClient(target);
  }
}

// ============================================================================
// Live Supabase Store (PostgreSQL + Google OAuth + RLS via Standard Fetch)
// ============================================================================
export class SupabaseStore {
  constructor() {
    this.url = process.env.SUPABASE_URL.replace(/\/$/, '');
    this.anonKey = process.env.SUPABASE_ANON_KEY;
    this.serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  }

  getMode() {
    return 'supabase';
  }

  async _rest(endpoint, { method = 'GET', body, prefer, query = '' } = {}) {
    const url = `${this.url}/rest/v1/${endpoint}${query ? `?${query}` : ''}`;
    const headers = {
      apikey: this.serviceKey,
      Authorization: `Bearer ${this.serviceKey}`,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;

    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    if (!res.ok) {
      const msg = json?.message || json?.error_description || json?.error || `Supabase error (${res.status})`;
      const err = new Error(msg);
      err.status = res.status >= 400 && res.status < 500 ? res.status : 500;
      throw err;
    }
    return json;
  }

  getGoogleOAuthAuthorizeUrl(redirectTo) {
    const params = new URLSearchParams({
      provider: 'google',
      redirect_to: redirectTo,
    });
    return `${this.url}/auth/v1/authorize?${params.toString()}`;
  }

  async verifySupabaseAccessToken(accessToken) {
    const res = await fetch(`${this.url}/auth/v1/user`, {
      headers: {
        apikey: this.anonKey,
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!res.ok) {
      const err = new Error('Invalid Google / Supabase session token.');
      err.status = 401;
      throw err;
    }
    return res.json();
  }

  async _ensureSettings() {
    const rows = await this._rest('app_settings', { query: 'id=eq.1&select=*' });
    if (rows?.[0]) return rows[0];
    const inviteCode = process.env.INVITE_CODE || 'HK-FRIENDS-2026';
    const created = await this._rest('app_settings', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        id: 1,
        default_currency: 'HKD',
        max_users: Number(process.env.MAX_USERS || 20),
        registration_locked: false,
        invite_code_hash: hashSecret(inviteCode),
      },
    });
    return created[0];
  }

  async getPublicStatus() {
    const [settings, profiles] = await Promise.all([
      this._ensureSettings(),
      this._rest('profiles', { query: 'is_active=eq.true&select=id' }),
    ]);
    return {
      mode: 'supabase',
      defaultCurrency: settings.default_currency || 'HKD',
      activeUsers: profiles.length,
      maxUsers: settings.max_users || 20,
      registrationLocked: Boolean(settings.registration_locked),
      supabaseUrl: this.url,
      supabaseAnonKey: this.anonKey,
    };
  }

  async getUserById(userId) {
    const rows = await this._rest('profiles', { query: `id=eq.${encodeURIComponent(userId)}&is_active=eq.true&select=*` });
    if (!rows?.[0]) return null;
    return this._mapProfile(rows[0]);
  }

  _mapProfile(row) {
    return sanitizeUserForClient({
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      role: row.role,
      preferredCurrency: row.preferred_currency,
      isActive: row.is_active,
      loginCount: row.login_count,
      lastLoginAt: row.last_login_at,
      createdAt: row.created_at,
      discordUserIdEnc: row.discord_user_id_enc,
      discordDmEnabled: row.discord_dm_enabled,
    });
  }

  async registerOrLoginFromSupabaseUser(authUser, inviteCode) {
    const existingRows = await this._rest('profiles', { query: `id=eq.${encodeURIComponent(authUser.id)}&select=*` });
    const nowIso = new Date().toISOString();

    if (existingRows?.[0]) {
      const existing = existingRows[0];
      if (!existing.is_active) {
        const err = new Error('Your account has been deactivated by the admin.');
        err.status = 403;
        throw err;
      }
      const updated = await this._rest('profiles', {
        method: 'PATCH',
        query: `id=eq.${encodeURIComponent(existing.id)}`,
        prefer: 'return=representation',
        body: {
          login_count: (existing.login_count || 0) + 1,
          last_login_at: nowIso,
          avatar_url: authUser.user_metadata?.avatar_url || existing.avatar_url,
        },
      });
      await this._rest('audit_logs', {
        method: 'POST',
        body: {
          actor_id: existing.id,
          action: 'auth.login',
          entity_type: 'profile',
          entity_id: existing.id,
          summary: `${existing.display_name} signed in with Google`,
        },
      });
      return this._mapProfile(updated[0]);
    }

    // New user: check invite code unless first user (admin bootstrap)
    const [settings, activeProfiles] = await Promise.all([
      this._ensureSettings(),
      this._rest('profiles', { query: 'is_active=eq.true&select=id' }),
    ]);

    if (activeProfiles.length > 0) {
      const envCode = process.env.INVITE_CODE;
      const expectedHash = settings.invite_code_hash || (envCode ? hashSecret(envCode) : null);
      if (expectedHash && !timingSafeEqualStr(hashSecret(String(inviteCode || '').trim()), expectedHash)) {
        const err = new Error('Invalid or missing group invite code.');
        err.status = 403;
        throw err;
      }
    }

    const displayName =
      authUser.user_metadata?.full_name ||
      authUser.user_metadata?.name ||
      (authUser.email || 'Friend').split('@')[0];

    // PostgreSQL trigger atomically enforces registration_locked and max_users (20)
    const inserted = await this._rest('profiles', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        id: authUser.id,
        google_sub: authUser.user_metadata?.sub || authUser.id,
        email: authUser.email,
        display_name: displayName,
        avatar_url: authUser.user_metadata?.avatar_url || null,
        role: activeProfiles.length === 0 ? 'admin' : 'member',
        preferred_currency: 'HKD',
        is_active: true,
        login_count: 1,
        last_login_at: nowIso,
      },
    });

    await this._rest('audit_logs', {
      method: 'POST',
      body: {
        actor_id: authUser.id,
        action: 'auth.registered',
        entity_type: 'profile',
        entity_id: authUser.id,
        summary: `${displayName} (${authUser.email}) registered via Google Sign-In`,
      },
    });

    return this._mapProfile(inserted[0]);
  }

  async _getExchangeRates() {
    const rows = await this._rest('exchange_rates', { query: 'id=eq.1&select=*' });
    if (rows?.[0]) {
      return {
        baseCurrency: rows[0].base_currency,
        rates: rows[0].rates_json,
        source: rows[0].source,
        fetchedAt: rows[0].fetched_at,
        nextRefreshAt: rows[0].next_refresh_at,
      };
    }
    return this.refreshFxRates(null);
  }

  async getBootstrap(currentUserId) {
    const [profiles, groups, groupMembers, expenses, splits, settlements, exchangeRates, settings, auditLogs] =
      await Promise.all([
        this._rest('profiles', { query: 'select=*&order=created_at.asc' }),
        this._rest('groups', { query: 'archived=eq.false&select=*&order=created_at.desc' }),
        this._rest('group_members', { query: 'select=*' }),
        this._rest('expenses', { query: 'deleted_at=is.null&select=*&order=expense_date.desc,created_at.desc' }),
        this._rest('expense_splits', { query: 'select=*' }),
        this._rest('settlements', { query: 'select=*&order=settled_at.desc' }),
        this._getExchangeRates(),
        this._ensureSettings(),
        this._rest('audit_logs', { query: 'select=*&order=created_at.desc&limit=80' }),
      ]);

    const meRow = profiles.find((p) => p.id === currentUserId && p.is_active);
    if (!meRow) {
      const err = new Error('Unauthorized');
      err.status = 401;
      throw err;
    }

    const membersByGroup = new Map();
    for (const gm of groupMembers) {
      if (!membersByGroup.has(gm.group_id)) membersByGroup.set(gm.group_id, []);
      membersByGroup.get(gm.group_id).push(gm.user_id);
    }

    const splitsByExp = new Map();
    for (const sp of splits) {
      if (!splitsByExp.has(sp.expense_id)) splitsByExp.set(sp.expense_id, []);
      splitsByExp.get(sp.expense_id).push({
        userId: sp.user_id,
        owedCents: Number(sp.owed_cents),
        owedHkdCents: Number(sp.owed_hkd_cents),
        shareValue: Number(sp.share_value),
      });
    }

    return {
      mode: 'supabase',
      currentUser: this._mapProfile(meRow),
      users: profiles.map((p) => this._mapProfile(p)),
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        description: g.description,
        defaultCurrency: g.default_currency,
        memberIds: membersByGroup.get(g.id) || [],
        createdBy: g.created_by,
        archived: g.archived,
        createdAt: g.created_at,
      })),
      expenses: expenses.map((e) =>
        sanitizeExpenseForClient({
          id: e.id,
          groupId: e.group_id,
          description: e.description,
          category: e.category,
          paidBy: e.paid_by,
          amountCents: e.amount_cents,
          currency: e.currency,
          fxRateToHkd: e.fx_rate_to_hkd,
          amountHkdCents: e.amount_hkd_cents,
          splitType: e.split_type,
          splits: splitsByExp.get(e.id) || [],
          expenseDate: e.expense_date,
          noteEnc: e.note_enc,
          createdBy: e.created_by,
          createdAt: e.created_at,
          updatedAt: e.updated_at,
          deletedAt: e.deleted_at,
        })
      ),
      settlements: settlements.map((s) =>
        sanitizeSettlementForClient({
          id: s.id,
          groupId: s.group_id,
          fromUserId: s.from_user_id,
          toUserId: s.to_user_id,
          amountCents: s.amount_cents,
          currency: s.currency,
          fxRateToHkd: s.fx_rate_to_hkd,
          amountHkdCents: s.amount_hkd_cents,
          paymentMethod: s.payment_method,
          noteEnc: s.note_enc,
          settledAt: s.settled_at,
          createdBy: s.created_by,
        })
      ),
      exchangeRates,
      settings: {
        defaultCurrency: settings.default_currency,
        maxUsers: settings.max_users,
        registrationLocked: settings.registration_locked,
        inviteCode: meRow.role === 'admin' ? process.env.INVITE_CODE || '(Rotated in DB)' : undefined,
        updatedAt: settings.updated_at,
      },
      auditLogs: auditLogs.map((a) => ({
        id: a.id,
        actorId: a.actor_id,
        action: a.action,
        entityType: a.entity_type,
        entityId: a.entity_id,
        summary: a.summary,
        createdAt: a.created_at,
      })),
      securityStatus: {
        encryptionCipher: 'AES-256-GCM',
        sessionSigning: 'HMAC-SHA256 HttpOnly Cookie',
        rlsPolicyReady: true,
        robotsNoIndex: true,
        productionKeyConfigured: Boolean(process.env.FIELD_ENCRYPTION_KEY),
        supabaseConnected: true,
      },
    };
  }

  async createGroup(actorId, { name, description, defaultCurrency, memberIds }) {
    const cleanName = String(name || '').trim();
    if (!cleanName || cleanName.length > 80) {
      const err = new Error('Group name must be between 1 and 80 characters.');
      err.status = 400;
      throw err;
    }
    const created = await this._rest('groups', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        name: cleanName,
        description: String(description || '').trim().slice(0, 160),
        default_currency: String(defaultCurrency || 'HKD').toUpperCase(),
        created_by: actorId,
      },
    });
    const g = created[0];
    const uniqueMembers = Array.from(new Set([actorId, ...(Array.isArray(memberIds) ? memberIds : [])]));
    await this._rest('group_members', {
      method: 'POST',
      body: uniqueMembers.map((uid) => ({ group_id: g.id, user_id: uid })),
    });
    await this._rest('audit_logs', {
      method: 'POST',
      body: {
        actor_id: actorId,
        action: 'group.created',
        entity_type: 'group',
        entity_id: g.id,
        summary: `Created group "${g.name}"`,
      },
    });
    return {
      id: g.id,
      name: g.name,
      description: g.description,
      defaultCurrency: g.default_currency,
      memberIds: uniqueMembers,
      createdBy: g.created_by,
      archived: false,
      createdAt: g.created_at,
    };
  }

  async createExpense(actorId, payload) {
    const fx = await this._getExchangeRates();
    const currency = String(payload.currency || 'HKD').toUpperCase();
    const fxRateToHkd = getFxRateToHkd(currency, fx.rates);
    const calc = computeSplits({
      amountCents: Math.round(Number(payload.amountCents)),
      fxRateToHkd,
      splitType: payload.splitType || 'equal',
      participants: payload.participants,
    });

    const noteEnc = payload.note ? encryptField(String(payload.note).trim().slice(0, 500)) : null;

    const expenseId = await this._rest('rpc/create_expense_atomic', {
      method: 'POST',
      body: {
        p_group_id: payload.groupId || null,
        p_description: String(payload.description || '').trim().slice(0, 140),
        p_category: String(payload.category || 'dining'),
        p_paid_by: payload.paidBy || actorId,
        p_amount_cents: calc.amountCents,
        p_currency: currency,
        p_fx_rate_to_hkd: calc.fxRateToHkd,
        p_amount_hkd_cents: calc.amountHkdCents,
        p_split_type: calc.splitType,
        p_expense_date: String(payload.expenseDate || new Date().toISOString().slice(0, 10)).slice(0, 10),
        p_note_enc: noteEnc,
        p_created_by: actorId,
        p_splits: calc.splits.map((s) => ({
          user_id: s.userId,
          owed_cents: s.owedCents,
          owed_hkd_cents: s.owedHkdCents,
          share_value: s.shareValue,
        })),
      },
    });
    return { id: expenseId, ...calc };
  }

  async deleteExpense(actorId, expenseId) {
    const [actorRows, expRows] = await Promise.all([
      this._rest('profiles', { query: `id=eq.${encodeURIComponent(actorId)}&select=id,role,display_name` }),
      this._rest('expenses', { query: `id=eq.${encodeURIComponent(expenseId)}&deleted_at=is.null&select=*` }),
    ]);
    const actor = actorRows?.[0];
    const exp = expRows?.[0];
    if (!exp) {
      const err = new Error('Expense not found.');
      err.status = 404;
      throw err;
    }
    if (exp.created_by !== actorId && exp.paid_by !== actorId && actor?.role !== 'admin') {
      const err = new Error('Only the creator, payer, or admin can delete an expense.');
      err.status = 403;
      throw err;
    }
    await this._rest('expenses', {
      method: 'PATCH',
      query: `id=eq.${encodeURIComponent(expenseId)}`,
      body: { deleted_at: new Date().toISOString() },
    });
    await this._rest('audit_logs', {
      method: 'POST',
      body: {
        actor_id: actorId,
        action: 'expense.deleted',
        entity_type: 'expense',
        entity_id: expenseId,
        summary: `${actor?.display_name || 'User'} deleted "${exp.description}"`,
      },
    });
    return { deleted: true, id: expenseId };
  }

  async createSettlement(actorId, payload) {
    const fx = await this._getExchangeRates();
    const currency = String(payload.currency || 'HKD').toUpperCase();
    const fxRateToHkd = getFxRateToHkd(currency, fx.rates);
    const amountCents = Math.round(Number(payload.amountCents));
    const amountHkdCents = Math.round(amountCents * fxRateToHkd);

    const created = await this._rest('settlements', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        group_id: payload.groupId || null,
        from_user_id: payload.fromUserId,
        to_user_id: payload.toUserId,
        amount_cents: amountCents,
        currency,
        fx_rate_to_hkd: fxRateToHkd,
        amount_hkd_cents: amountHkdCents,
        payment_method: String(payload.paymentMethod || 'FPS').slice(0, 32),
        note_enc: payload.note ? encryptField(String(payload.note).trim().slice(0, 300)) : null,
        created_by: actorId,
      },
    });
    const st = created[0];
    await this._rest('audit_logs', {
      method: 'POST',
      body: {
        actor_id: actorId,
        action: 'settlement.recorded',
        entity_type: 'settlement',
        entity_id: st.id,
        summary: `Recorded settlement of HK$${(amountHkdCents / 100).toFixed(2)} via ${st.payment_method}`,
      },
    });
    return sanitizeSettlementForClient({
      id: st.id,
      groupId: st.group_id,
      fromUserId: st.from_user_id,
      toUserId: st.to_user_id,
      amountCents: st.amount_cents,
      currency: st.currency,
      fxRateToHkd: st.fx_rate_to_hkd,
      amountHkdCents: st.amount_hkd_cents,
      paymentMethod: st.payment_method,
      noteEnc: st.note_enc,
      settledAt: st.settled_at,
      createdBy: st.created_by,
    });
  }

  async refreshFxRates(actorId = null) {
    const fresh = await fetchWeeklyFxRates();
    await this._rest('exchange_rates', {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=representation',
      body: {
        id: 1,
        base_currency: fresh.baseCurrency,
        rates_json: fresh.rates,
        source: fresh.source,
        fetched_at: fresh.fetchedAt,
        next_refresh_at: fresh.nextRefreshAt,
      },
    });
    await this._rest('audit_logs', {
      method: 'POST',
      body: {
        actor_id: actorId,
        action: 'fx.refreshed',
        entity_type: 'exchange_rates',
        entity_id: '1',
        summary: `Weekly HKD FX rates refreshed (${fresh.source})`,
      },
    });
    return {
      baseCurrency: fresh.baseCurrency,
      rates: fresh.rates,
      source: fresh.source,
      fetchedAt: fresh.fetchedAt,
      nextRefreshAt: fresh.nextRefreshAt,
    };
  }

  async updatePreferences(userId, { preferredCurrency, displayName }) {
    const body = {};
    if (preferredCurrency) body.preferred_currency = String(preferredCurrency).toUpperCase();
    if (displayName && String(displayName).trim()) body.display_name = String(displayName).trim().slice(0, 60);
    const updated = await this._rest('profiles', {
      method: 'PATCH',
      query: `id=eq.${encodeURIComponent(userId)}`,
      prefer: 'return=representation',
      body,
    });
    return this._mapProfile(updated[0]);
  }

  async updateAdminSettings(actorId, updates) {
    const actor = await this.getUserById(actorId);
    if (!actor || actor.role !== 'admin') {
      const err = new Error('Admin privileges required.');
      err.status = 403;
      throw err;
    }
    const body = { updated_at: new Date().toISOString() };
    let newPlainCode = null;
    if (typeof updates.registrationLocked === 'boolean') {
      body.registration_locked = updates.registrationLocked;
    }
    if (updates.rotateInviteCode) {
      newPlainCode = generateInviteCode();
      body.invite_code_hash = hashSecret(newPlainCode);
    }
    if (updates.maxUsers !== undefined) {
      const parsed = Number(updates.maxUsers);
      if (Number.isInteger(parsed) && parsed >= 2 && parsed <= 50) body.max_users = parsed;
    }
    const updated = await this._rest('app_settings', {
      method: 'PATCH',
      query: 'id=eq.1',
      prefer: 'return=representation',
      body,
    });
    return {
      defaultCurrency: updated[0].default_currency,
      maxUsers: updated[0].max_users,
      registrationLocked: updated[0].registration_locked,
      inviteCode: newPlainCode || undefined,
      updatedAt: updated[0].updated_at,
    };
  }

  async toggleMemberActive(actorId, targetUserId, isActive) {
    const actor = await this.getUserById(actorId);
    if (!actor || actor.role !== 'admin') {
      const err = new Error('Admin privileges required.');
      err.status = 403;
      throw err;
    }
    if (targetUserId === actorId) {
      const err = new Error('Admin cannot deactivate themselves.');
      err.status = 400;
      throw err;
    }
    const updated = await this._rest('profiles', {
      method: 'PATCH',
      query: `id=eq.${encodeURIComponent(targetUserId)}`,
      prefer: 'return=representation',
      body: { is_active: Boolean(isActive) },
    });
    return this._mapProfile(updated[0]);
  }
}

let cachedStore = null;

export function getStore() {
  if (cachedStore) return cachedStore;
  if (isSupabaseConfigured()) {
    cachedStore = new SupabaseStore();
  } else {
    const persistPath = process.env.VERCEL ? null : path.resolve(process.cwd(), 'data', 'sandbox-state.json');
    cachedStore = new SandboxStore({ persistPath });
  }
  return cachedStore;
}
