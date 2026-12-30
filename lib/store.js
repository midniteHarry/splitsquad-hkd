import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createSandboxSeed } from './demo-seed.js';
import {
  decryptField,
  encryptField,
  generateGroupCode,
  hashPassword,
  verifyPassword,
} from './crypto.js';
import { fetchWeeklyFxRates, getFxRateToHkd, isFxRateStale } from './fx.js';
import { computeAccountBalances, computeSplits, computeUserGroupBalance } from './ledger.js';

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
  if (parts.length === 0) return 'FR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function hashToInt(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) | 0;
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

function sanitizeSelfUser(u) {
  return {
    id: u.id,
    username: u.username || null,
    email: u.email || null,
    displayName: u.displayName,
    needsDisplayNameConfirm: Boolean(u.needsDisplayNameConfirm),
    avatarInitials: u.avatarInitials || computeInitials(u.displayName),
    avatarColor: u.avatarColor || AVATAR_PALETTE[Math.abs(hashToInt(u.id)) % AVATAR_PALETTE.length],
    avatarUrl: u.avatarUrl || null,
    role: u.role,
    preferredCurrency: u.preferredCurrency || 'HKD',
    preferredTheme: ['system', 'light', 'dark'].includes(u.preferredTheme) ? u.preferredTheme : 'system',
    preferredLang: ['en', 'zh-HK'].includes(u.preferredLang) ? u.preferredLang : 'en',
    isActive: u.isActive !== false,
    loginCount: u.loginCount ?? 1,
    lastLoginAt: u.lastLoginAt,
    createdAt: u.createdAt,
    hasPassword: Boolean(u.passwordHash),
    hasGoogle: Boolean(u.googleSub || u.email),
  };
}

/**
 * Friend projection: exposes Master Display Name + shared groups/nicknames ONLY.
 * Never exposes login username or private credentials.
 */
function sanitizeFriendUser(u, sharedGroups = []) {
  return {
    id: u.id,
    displayName: u.displayName,
    avatarInitials: u.avatarInitials || computeInitials(u.displayName),
    avatarColor: u.avatarColor || AVATAR_PALETTE[Math.abs(hashToInt(u.id)) % AVATAR_PALETTE.length],
    avatarUrl: u.avatarUrl || null,
    isActive: u.isActive !== false,
    sharedGroups,
  };
}

function sanitizeExpense(e) {
  return {
    id: e.id,
    groupId: e.groupId || null,
    description: e.description,
    category: e.category || '',
    paidBy: e.paidBy,
    amountCents: Number(e.amountCents),
    currency: e.currency || 'HKD',
    fxRateToHkd: Number(e.fxRateToHkd),
    amountHkdCents: Number(e.amountHkdCents),
    splitType: e.splitType || 'equal',
    splits: (e.splits || []).map((s) => ({
      id: s.id,
      userId: s.userId,
      owedCents: Number(s.owedCents),
      owedHkdCents: Number(s.owedHkdCents),
      shareValue: Number(s.shareValue ?? 1),
      settledBySettlementId: s.settledBySettlementId || null,
      settledAt: s.settledAt || null,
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

function sanitizeSettlement(s) {
  return {
    id: s.id,
    groupId: s.groupId || null,
    fromUserId: s.fromUserId,
    toUserId: s.toUserId,
    amountCents: Number(s.amountCents),
    currency: s.currency || 'HKD',
    fxRateToHkd: Number(s.fxRateToHkd),
    amountHkdCents: Number(s.amountHkdCents),
    settlementMode: s.settlementMode || 'net',
    settledSplitIds: Array.isArray(s.settledSplitIds) ? s.settledSplitIds : [],
    paymentMethod: s.paymentMethod || 'FPS',
    note: safeDecryptNote(s.noteEnc),
    settledAt: s.settledAt,
    createdBy: s.createdBy,
  };
}

function buildFriendsForUser(currentUserId, allUsers, myGroups) {
  const usersById = Object.fromEntries(allUsers.map((u) => [u.id, u]));
  const sharedByFriend = new Map();

  for (const g of myGroups) {
    for (const m of g.members || []) {
      if (m.userId === currentUserId) continue;
      if (!sharedByFriend.has(m.userId)) sharedByFriend.set(m.userId, []);
      sharedByFriend.get(m.userId).push({
        groupId: g.id,
        groupName: g.name,
        preferredName: m.preferredName,
      });
    }
  }

  const friends = [];
  for (const [friendId, sharedGroups] of sharedByFriend.entries()) {
    const u = usersById[friendId];
    if (!u || u.isActive === false) continue;
    friends.push(sanitizeFriendUser(u, sharedGroups));
  }
  friends.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return friends;
}

// ============================================================================
// Sandbox Store (Local Node.js Prototype & Automated Test Backend)
// ============================================================================
export class SandboxStore {
  constructor({ persistPath = null, seed = null } = {}) {
    this.persistPath = persistPath;
    this.state = seed || this._loadInitialState();
  }

  _loadInitialState() {
    if (this.persistPath && fs.existsSync(this.persistPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.persistPath, 'utf8'));
        if (parsed && Array.isArray(parsed.users) && parsed.groups?.[0]?.joinCode) {
          return parsed;
        }
      } catch {
        // Fall through to clean v2 seed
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
      // Ignore on read-only FS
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
    if (this.state.auditLogs.length > 300) this.state.auditLogs.length = 300;
  }

  getMode() {
    return 'sandbox';
  }

  async getPublicStatus() {
    return {
      mode: 'sandbox',
      defaultCurrency: this.state.settings.defaultCurrency,
      registrationLocked: this.state.settings.registrationLocked,
      googleClientId: process.env.GOOGLE_CLIENT_ID || null,
    };
  }

  async getUserById(userId) {
    const u = this.state.users.find((x) => x.id === userId && x.isActive !== false);
    return u ? sanitizeSelfUser(u) : null;
  }

  async registerUsernamePassword({ username, password }) {
    const cleanUser = String(username ?? '').trim();
    const rawPw = String(password ?? '');
    if (cleanUser.length === 0) {
      const err = new Error('Username cannot be empty.');
      err.status = 400;
      throw err;
    }
    if (rawPw.length === 0) {
      const err = new Error('Password cannot be empty.');
      err.status = 400;
      throw err;
    }
    if (this.state.users.length > 0 && this.state.settings.registrationLocked) {
      const err = new Error('Registration is currently locked by the admin.');
      err.status = 403;
      throw err;
    }
    const lower = cleanUser.toLowerCase();
    if (this.state.users.some((u) => u.username && u.username.toLowerCase() === lower)) {
      const err = new Error('That username is already taken.');
      err.status = 409;
      throw err;
    }

    const nowIso = new Date().toISOString();
    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const newUser = {
      id,
      username: cleanUser,
      passwordHash: hashPassword(rawPw),
      googleSub: null,
      email: null,
      displayName: cleanUser,
      needsDisplayNameConfirm: true,
      avatarInitials: computeInitials(cleanUser),
      avatarColor: AVATAR_PALETTE[this.state.users.length % AVATAR_PALETTE.length],
      avatarUrl: null,
      role: this.state.users.length === 0 ? 'admin' : 'member',
      preferredCurrency: 'HKD',
      isActive: true,
      loginCount: 1,
      lastLoginAt: nowIso,
      createdAt: nowIso,
      discordUserIdEnc: null,
      discordDmEnabled: false,
    };

    this.state.users.push(newUser);
    this._appendAudit(id, 'auth.registered', 'profile', id, `New account "${cleanUser}" registered via username/password`);
    this._save();
    return sanitizeSelfUser(newUser);
  }

  async loginUsernamePassword({ username, password }) {
    const cleanUser = String(username ?? '').trim().toLowerCase();
    const rawPw = String(password ?? '');
    const u = this.state.users.find((x) => x.username && x.username.toLowerCase() === cleanUser);
    if (!u || !u.passwordHash || !verifyPassword(rawPw, u.passwordHash)) {
      const err = new Error('Invalid username or password.');
      err.status = 401;
      throw err;
    }
    if (u.isActive === false) {
      const err = new Error('This account has been deactivated by the admin.');
      err.status = 403;
      throw err;
    }
    u.loginCount = (u.loginCount || 0) + 1;
    u.lastLoginAt = new Date().toISOString();
    this._appendAudit(u.id, 'auth.login', 'profile', u.id, `${u.displayName} signed in with username/password`);
    this._save();
    return sanitizeSelfUser(u);
  }

  async sandboxGoogleLogin({ userId, email, displayName, googleSub, avatarUrl }) {
    if (userId) {
      const u = this.state.users.find((x) => x.id === userId && x.isActive !== false);
      if (!u) {
        const err = new Error('Account not found or deactivated.');
        err.status = 404;
        throw err;
      }
      u.loginCount = (u.loginCount || 0) + 1;
      u.lastLoginAt = new Date().toISOString();
      this._appendAudit(u.id, 'auth.login', 'profile', u.id, `${u.displayName} signed in with Google`);
      this._save();
      return sanitizeSelfUser(u);
    }

    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      const err = new Error('A valid Google email address is required.');
      err.status = 400;
      throw err;
    }
    const existing = this.state.users.find(
      (u) =>
        (googleSub && u.googleSub && u.googleSub === googleSub) ||
        (u.email && u.email.toLowerCase() === cleanEmail)
    );
    if (existing) {
      if (existing.isActive === false) {
        const err = new Error('This account has been deactivated by the admin.');
        err.status = 403;
        throw err;
      }
      if (googleSub && !existing.googleSub) existing.googleSub = googleSub;
      if (avatarUrl && !existing.avatarUrl) existing.avatarUrl = avatarUrl;
      existing.loginCount = (existing.loginCount || 0) + 1;
      existing.lastLoginAt = new Date().toISOString();
      this._appendAudit(existing.id, 'auth.login', 'profile', existing.id, `${existing.displayName} signed in with Google`);
      this._save();
      return sanitizeSelfUser(existing);
    }

    if (this.state.users.length > 0 && this.state.settings.registrationLocked) {
      const err = new Error('Registration is currently locked by the admin.');
      err.status = 403;
      throw err;
    }

    const nowIso = new Date().toISOString();
    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const cleanName = String(displayName || cleanEmail.split('@')[0]).trim().slice(0, 60);
    const newUser = {
      id,
      username: null,
      passwordHash: null,
      googleSub: googleSub || `google-oauth2|${crypto.randomBytes(6).toString('hex')}`,
      email: cleanEmail,
      displayName: cleanName,
      needsDisplayNameConfirm: true,
      avatarInitials: computeInitials(cleanName),
      avatarColor: AVATAR_PALETTE[this.state.users.length % AVATAR_PALETTE.length],
      avatarUrl: avatarUrl || null,
      role: this.state.users.length === 0 ? 'admin' : 'member',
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
    return sanitizeSelfUser(newUser);
  }

  async updateProfile(userId, { displayName, preferredCurrency, preferredTheme, preferredLang, confirmDisplayName, linkGoogleEmail }) {
    const u = this.state.users.find((x) => x.id === userId);
    if (!u) {
      const err = new Error('User not found.');
      err.status = 404;
      throw err;
    }
    if (displayName !== undefined) {
      const clean = String(displayName).trim();
      if (!clean || clean.length > 60) {
        const err = new Error('Display name must be between 1 and 60 characters.');
        err.status = 400;
        throw err;
      }
      u.displayName = clean;
      u.avatarInitials = computeInitials(clean);
    }
    if (confirmDisplayName) {
      u.needsDisplayNameConfirm = false;
    }
    if (preferredCurrency) {
      u.preferredCurrency = String(preferredCurrency).toUpperCase();
    }
    if (preferredTheme !== undefined) {
      const cleanTheme = String(preferredTheme).toLowerCase();
      if (!['system', 'light', 'dark'].includes(cleanTheme)) {
        const err = new Error('Theme must be system, light, or dark.');
        err.status = 400;
        throw err;
      }
      u.preferredTheme = cleanTheme;
    }
    if (preferredLang !== undefined) {
      const cleanLang = String(preferredLang).trim();
      if (!['en', 'zh-HK'].includes(cleanLang)) {
        const err = new Error('Language must be en or zh-HK.');
        err.status = 400;
        throw err;
      }
      u.preferredLang = cleanLang;
    }
    if (linkGoogleEmail) {
      const cleanEmail = String(linkGoogleEmail).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        const err = new Error('Invalid Google email format.');
        err.status = 400;
        throw err;
      }
      if (this.state.users.some((x) => x.id !== userId && x.email && x.email.toLowerCase() === cleanEmail)) {
        const err = new Error('That Google email is already linked to another account.');
        err.status = 409;
        throw err;
      }
      u.email = cleanEmail;
      u.googleSub = u.googleSub || `google-oauth2|${crypto.randomBytes(6).toString('hex')}`;
      this._appendAudit(userId, 'auth.google_linked', 'profile', userId, `${u.displayName} linked Google email (${cleanEmail})`);
    }
    this._save();
    return sanitizeSelfUser(u);
  }

  async _ensureFreshFxRates() {
    if (!isFxRateStale(this.state.exchangeRates?.fetchedAt)) {
      return this.state.exchangeRates;
    }
    if (!this._fxRefreshPromise) {
      this._fxRefreshPromise = this.refreshFxRates(null)
        .catch(() => this.state.exchangeRates)
        .finally(() => {
          this._fxRefreshPromise = null;
        });
    }
    return this._fxRefreshPromise;
  }

  async getBootstrap(currentUserId) {
    const me = this.state.users.find((u) => u.id === currentUserId && u.isActive !== false);
    if (!me) {
      const err = new Error('Unauthorized');
      err.status = 401;
      throw err;
    }
    await this._ensureFreshFxRates();

    const myGroups = this.state.groups.filter(
      (g) => !g.archived && (g.members || []).some((m) => m.userId === currentUserId)
    );
    const myGroupIds = new Set(myGroups.map((g) => g.id));
    const friends = buildFriendsForUser(currentUserId, this.state.users, myGroups);

    const visibleExpenses = this.state.expenses
      .filter((e) => {
        if (e.deletedAt) return false;
        if (e.groupId) return myGroupIds.has(e.groupId);
        return e.paidBy === currentUserId || (e.splits || []).some((s) => s.userId === currentUserId);
      })
      .map(sanitizeExpense);

    const visibleSettlements = this.state.settlements
      .filter((s) => s.fromUserId === currentUserId || s.toUserId === currentUserId)
      .map(sanitizeSettlement);

    const balances = computeAccountBalances({ currentUserId, expenses: visibleExpenses });

    const adminData =
      me.role === 'admin'
        ? {
            allUsers: this.state.users.map(sanitizeSelfUser),
            auditLogs: this.state.auditLogs.slice(0, 120),
            totalGroupsCount: this.state.groups.filter((g) => !g.archived).length,
            securityStatus: {
              encryptionCipher: 'AES-256-GCM',
              passwordHash: 'scrypt (N=16384, random 16B salt)',
              sessionSigning: 'HMAC-SHA256 HttpOnly Cookie',
              rlsPolicyReady: true,
              robotsNoIndex: true,
              supabaseConnected: false,
            },
          }
        : null;

    return {
      mode: 'sandbox',
      currentUser: sanitizeSelfUser(me),
      groups: myGroups,
      friends,
      expenses: visibleExpenses,
      settlements: visibleSettlements,
      balances,
      exchangeRates: this.state.exchangeRates,
      settings: {
        defaultCurrency: this.state.settings.defaultCurrency,
        registrationLocked: this.state.settings.registrationLocked,
        updatedAt: this.state.settings.updatedAt,
      },
      adminData,
    };
  }

  async createGroup(actorId, { name, description, defaultCurrency, preferredName }) {
    const actor = this.state.users.find((u) => u.id === actorId && u.isActive !== false);
    if (!actor) throw Object.assign(new Error('Unauthorized'), { status: 401 });

    const cleanName = String(name || '').trim();
    if (!cleanName || cleanName.length > 80) {
      throw Object.assign(new Error('Group name must be between 1 and 80 characters.'), { status: 400 });
    }
    const cleanNick = String(preferredName || actor.displayName).trim();
    if (!cleanNick || cleanNick.length > 40) {
      throw Object.assign(new Error('Preferred name must be between 1 and 40 characters.'), { status: 400 });
    }

    let joinCode = generateGroupCode(cleanName);
    while (this.state.groups.some((g) => g.joinCode.toUpperCase() === joinCode.toUpperCase())) {
      joinCode = generateGroupCode(cleanName);
    }

    const nowIso = new Date().toISOString();
    const group = {
      id: `grp_${crypto.randomBytes(6).toString('hex')}`,
      name: cleanName,
      description: String(description || '').trim().slice(0, 160),
      defaultCurrency: String(defaultCurrency || 'HKD').toUpperCase(),
      joinCode,
      members: [{ userId: actorId, preferredName: cleanNick, joinedAt: nowIso }],
      createdBy: actorId,
      archived: false,
      createdAt: nowIso,
    };

    this.state.groups.unshift(group);
    this._appendAudit(actorId, 'group.created', 'group', group.id, `${actor.displayName} created group "${group.name}" (code ${joinCode})`);
    this._save();
    return group;
  }

  async verifyGroupCode(joinCode) {
    const clean = String(joinCode || '').trim().toUpperCase();
    const group = this.state.groups.find((g) => !g.archived && g.joinCode.toUpperCase() === clean);
    if (!group) {
      throw Object.assign(new Error('Group code not found. Double-check the code with your friend.'), { status: 404 });
    }
    return {
      id: group.id,
      name: group.name,
      description: group.description,
      defaultCurrency: group.defaultCurrency,
      memberCount: (group.members || []).length,
    };
  }

  async joinGroup(actorId, { joinCode, preferredName }) {
    const actor = this.state.users.find((u) => u.id === actorId && u.isActive !== false);
    if (!actor) throw Object.assign(new Error('Unauthorized'), { status: 401 });

    const clean = String(joinCode || '').trim().toUpperCase();
    const group = this.state.groups.find((g) => !g.archived && g.joinCode.toUpperCase() === clean);
    if (!group) {
      throw Object.assign(new Error('Group code not found.'), { status: 404 });
    }
    if (group.members.some((m) => m.userId === actorId)) {
      throw Object.assign(new Error('You are already a member of this group.'), { status: 409 });
    }

    const cleanNick = String(preferredName || actor.displayName).trim();
    if (!cleanNick || cleanNick.length > 40) {
      throw Object.assign(new Error('Preferred name must be between 1 and 40 characters.'), { status: 400 });
    }
    if (group.members.some((m) => m.preferredName.toLowerCase() === cleanNick.toLowerCase())) {
      throw Object.assign(new Error(`"${cleanNick}" is already taken in ${group.name}. Pick a unique nickname.`), { status: 409 });
    }

    group.members.push({ userId: actorId, preferredName: cleanNick, joinedAt: new Date().toISOString() });
    this._appendAudit(actorId, 'group.joined', 'group', group.id, `${actor.displayName} joined "${group.name}" as "${cleanNick}"`);
    this._save();
    return group;
  }

  async updateGroupNickname(actorId, groupId, preferredName) {
    const group = this.state.groups.find((g) => g.id === groupId && !g.archived);
    if (!group) throw Object.assign(new Error('Group not found.'), { status: 404 });
    const member = group.members.find((m) => m.userId === actorId);
    if (!member) throw Object.assign(new Error('You are not a member of this group.'), { status: 403 });

    const cleanNick = String(preferredName || '').trim();
    if (!cleanNick || cleanNick.length > 40) {
      throw Object.assign(new Error('Preferred name must be between 1 and 40 characters.'), { status: 400 });
    }
    if (group.members.some((m) => m.userId !== actorId && m.preferredName.toLowerCase() === cleanNick.toLowerCase())) {
      throw Object.assign(new Error(`"${cleanNick}" is already used by another member in ${group.name}.`), { status: 409 });
    }

    const oldNick = member.preferredName;
    member.preferredName = cleanNick;
    this._appendAudit(actorId, 'group.nickname_updated', 'group', group.id, `Changed nickname in "${group.name}" from "${oldNick}" to "${cleanNick}"`);
    this._save();
    return group;
  }

  async rotateGroupCode(actorId, groupId) {
    const actor = this.state.users.find((u) => u.id === actorId);
    const group = this.state.groups.find((g) => g.id === groupId && !g.archived);
    if (!group) throw Object.assign(new Error('Group not found.'), { status: 404 });
    if (group.createdBy !== actorId && actor?.role !== 'admin') {
      throw Object.assign(new Error('Only the group creator or admin can rotate the group code.'), { status: 403 });
    }
    let nextCode = generateGroupCode(group.name);
    while (this.state.groups.some((g) => g.joinCode.toUpperCase() === nextCode.toUpperCase())) {
      nextCode = generateGroupCode(group.name);
    }
    group.joinCode = nextCode;
    this._appendAudit(actorId, 'group.code_rotated', 'group', group.id, `${actor?.displayName || 'User'} rotated join code for "${group.name}"`);
    this._save();
    return group;
  }

  async removeGroupMember(actorId, groupId, targetUserId) {
    const actor = this.state.users.find((u) => u.id === actorId);
    const group = this.state.groups.find((g) => g.id === groupId && !g.archived);
    if (!group) throw Object.assign(new Error('Group not found.'), { status: 404 });

    const isSelf = actorId === targetUserId;
    if (!isSelf && group.createdBy !== actorId && actor?.role !== 'admin') {
      throw Object.assign(new Error('Only the group creator or admin can remove other members.'), { status: 403 });
    }
    if (!group.members.some((m) => m.userId === targetUserId)) {
      throw Object.assign(new Error('Member is not in this group.'), { status: 404 });
    }

    const bal = computeUserGroupBalance(targetUserId, groupId, this.state.expenses);
    if (bal.netHkdCents !== 0 || bal.unsettledCount > 0) {
      throw Object.assign(
        new Error('Cannot leave or remove member while unsettled transactions remain in this group (balance must be HK$0.00).'),
        { status: 400 }
      );
    }

    group.members = group.members.filter((m) => m.userId !== targetUserId);
    const target = this.state.users.find((u) => u.id === targetUserId);
    this._appendAudit(
      actorId,
      isSelf ? 'group.left' : 'group.member_removed',
      'group',
      group.id,
      isSelf ? `${actor?.displayName} left "${group.name}"` : `${actor?.displayName} removed ${target?.displayName} from "${group.name}"`
    );
    this._save();
    return { removed: true, groupId, userId: targetUserId };
  }

  async createExpense(actorId, payload) {
    const actor = this.state.users.find((u) => u.id === actorId && u.isActive !== false);
    if (!actor) throw Object.assign(new Error('Unauthorized'), { status: 401 });

    const cleanDesc = String(payload.description || '').trim();
    if (!cleanDesc || cleanDesc.length > 140) {
      throw Object.assign(new Error('Description must be between 1 and 140 characters.'), { status: 400 });
    }

    const mode = payload.expenseType === 'friend' || !payload.groupId ? 'friend' : 'group';
    const paidBy = payload.paidBy || actorId;
    let groupId = null;

    if (mode === 'group') {
      const group = this.state.groups.find((g) => g.id === payload.groupId && !g.archived);
      if (!group) throw Object.assign(new Error('Group not found.'), { status: 404 });
      const memberSet = new Set(group.members.map((m) => m.userId));
      if (!memberSet.has(actorId)) {
        throw Object.assign(new Error('You must belong to this group to add an expense.'), { status: 403 });
      }
      if (!memberSet.has(paidBy)) {
        throw Object.assign(new Error('Payer must be a member of this group.'), { status: 400 });
      }
      for (const p of payload.participants || []) {
        if (!memberSet.has(p.userId)) {
          throw Object.assign(new Error('All split participants must be members of the selected group.'), { status: 400 });
        }
      }
      groupId = group.id;
    } else {
      // 1-on-1 Friend expense: must share at least one group
      const myGroups = this.state.groups.filter((g) => !g.archived && g.members.some((m) => m.userId === actorId));
      const friendIds = new Set(buildFriendsForUser(actorId, this.state.users, myGroups).map((f) => f.id));
      const otherParticipants = (payload.participants || []).map((p) => p.userId).filter((uid) => uid !== actorId);
      const uniqueOthers = Array.from(new Set([...otherParticipants, ...(paidBy !== actorId ? [paidBy] : [])]));
      if (uniqueOthers.length !== 1 || !friendIds.has(uniqueOthers[0])) {
        throw Object.assign(new Error('Select exactly one connected friend for a 1-on-1 expense.'), { status: 400 });
      }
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

    const nowIso = new Date().toISOString();
    const expense = {
      id: `exp_${crypto.randomBytes(6).toString('hex')}`,
      groupId,
      description: cleanDesc,
      category: String(payload.category || '').trim(),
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
    this._appendAudit(
      actorId,
      'expense.created',
      'expense',
      expense.id,
      `${actor.displayName} added "${expense.description}" (${currency} ${(expense.amountCents / 100).toFixed(2)} -> HK$${(expense.amountHkdCents / 100).toFixed(2)})`
    );
    this._save();
    return sanitizeExpense(expense);
  }

  async updateExpense(actorId, expenseId, payload) {
    const actor = this.state.users.find((u) => u.id === actorId && u.isActive !== false);
    if (!actor) throw Object.assign(new Error('Unauthorized'), { status: 401 });

    const exp = this.state.expenses.find((e) => e.id === expenseId && !e.deletedAt);
    if (!exp) throw Object.assign(new Error('Expense not found.'), { status: 404 });
    if (exp.createdBy !== actorId && exp.paidBy !== actorId && actor.role !== 'admin') {
      throw Object.assign(new Error('Only the creator, payer, or admin can edit an expense.'), { status: 403 });
    }
    if ((exp.splits || []).some((s) => s.settledBySettlementId)) {
      throw Object.assign(new Error('This expense has settled splits. Undo the linked settlement first before editing.'), { status: 409 });
    }

    const cleanDesc = String(payload.description || '').trim();
    if (!cleanDesc || cleanDesc.length > 140) {
      throw Object.assign(new Error('Description must be between 1 and 140 characters.'), { status: 400 });
    }

    const mode = payload.expenseType === 'friend' || !payload.groupId ? 'friend' : 'group';
    const paidBy = payload.paidBy || exp.paidBy;
    let groupId = null;

    if (mode === 'group') {
      const group = this.state.groups.find((g) => g.id === payload.groupId && !g.archived);
      if (!group) throw Object.assign(new Error('Group not found.'), { status: 404 });
      const memberSet = new Set(group.members.map((m) => m.userId));
      if (!memberSet.has(actorId)) throw Object.assign(new Error('You must belong to this group.'), { status: 403 });
      if (!memberSet.has(paidBy)) throw Object.assign(new Error('Payer must be a member of this group.'), { status: 400 });
      for (const p of payload.participants || []) {
        if (!memberSet.has(p.userId)) throw Object.assign(new Error('All participants must be members of the selected group.'), { status: 400 });
      }
      groupId = group.id;
    } else {
      const myGroups = this.state.groups.filter((g) => !g.archived && g.members.some((m) => m.userId === actorId));
      const friendIds = new Set(buildFriendsForUser(actorId, this.state.users, myGroups).map((f) => f.id));
      const otherParticipants = (payload.participants || []).map((p) => p.userId).filter((uid) => uid !== actorId);
      const uniqueOthers = Array.from(new Set([...otherParticipants, ...(paidBy !== actorId ? [paidBy] : [])]));
      if (uniqueOthers.length !== 1 || !friendIds.has(uniqueOthers[0])) {
        throw Object.assign(new Error('Select exactly one connected friend for a 1-on-1 expense.'), { status: 400 });
      }
    }

    const currency = String(payload.currency || exp.currency || 'HKD').toUpperCase();
    const amountCents = Math.round(Number(payload.amountCents));
    const fxRateToHkd = currency === exp.currency ? exp.fxRateToHkd : getFxRateToHkd(currency, this.state.exchangeRates.rates);
    const calc = computeSplits({
      amountCents,
      fxRateToHkd,
      splitType: payload.splitType || 'equal',
      participants: payload.participants,
    });

    exp.groupId = groupId;
    exp.description = cleanDesc;
    exp.category = String(payload.category || '').trim();
    exp.paidBy = paidBy;
    exp.amountCents = calc.amountCents;
    exp.currency = currency;
    exp.fxRateToHkd = calc.fxRateToHkd;
    exp.amountHkdCents = calc.amountHkdCents;
    exp.splitType = calc.splitType;
    exp.splits = calc.splits;
    exp.expenseDate = String(payload.expenseDate || exp.expenseDate).slice(0, 10);
    exp.noteEnc = payload.note ? encryptField(String(payload.note).trim().slice(0, 500)) : null;
    exp.updatedAt = new Date().toISOString();

    this._appendAudit(
      actorId,
      'expense.updated',
      'expense',
      exp.id,
      `${actor.displayName} updated "${exp.description}" (${currency} ${(exp.amountCents / 100).toFixed(2)} -> HK$${(exp.amountHkdCents / 100).toFixed(2)})`
    );
    this._save();
    return sanitizeExpense(exp);
  }

  async deleteExpense(actorId, expenseId) {
    const exp = this.state.expenses.find((e) => e.id === expenseId && !e.deletedAt);
    if (!exp) throw Object.assign(new Error('Expense not found.'), { status: 404 });
    const actor = this.state.users.find((u) => u.id === actorId);
    if (exp.createdBy !== actorId && exp.paidBy !== actorId && actor?.role !== 'admin') {
      throw Object.assign(new Error('Only the creator, payer, or admin can delete an expense.'), { status: 403 });
    }
    if ((exp.splits || []).some((s) => s.settledBySettlementId)) {
      throw Object.assign(new Error('This expense has settled splits. Undo the linked settlement first before deleting.'), { status: 409 });
    }
    exp.deletedAt = new Date().toISOString();
    this._appendAudit(actorId, 'expense.deleted', 'expense', exp.id, `${actor?.displayName || 'User'} deleted "${exp.description}"`);
    this._save();
    return { deleted: true, id: expenseId };
  }

  /**
   * Dual-mode Account-to-Account Settlement:
   * - mode: 'net'      -> nets ALL pending splits between actor and otherUserId across all groups + 1-on-1, marks all settled.
   * - mode: 'selected' -> marks ONLY the selected splitIds (must all be same direction between actor and otherUserId) settled.
   */
  async createSettlement(actorId, payload) {
    const actor = this.state.users.find((u) => u.id === actorId && u.isActive !== false);
    if (!actor) throw Object.assign(new Error('Unauthorized'), { status: 401 });

    const mode = payload.mode === 'selected' ? 'selected' : 'net';
    const otherUserId = payload.otherUserId;
    if (!otherUserId || otherUserId === actorId) {
      throw Object.assign(new Error('Select a friend to settle with.'), { status: 400 });
    }
    const otherUser = this.state.users.find((u) => u.id === otherUserId);
    if (!otherUser) throw Object.assign(new Error('Friend not found.'), { status: 404 });

    const nowIso = new Date().toISOString();
    const stlId = `stl_${crypto.randomBytes(6).toString('hex')}`;
    const paymentMethod = String(payload.paymentMethod || 'FPS').slice(0, 32);
    const noteEnc = payload.note ? encryptField(String(payload.note).trim().slice(0, 300)) : null;

    if (mode === 'net') {
      // Collect every unsettled split between actorId and otherUserId across ALL groups & 1-on-1
      const matchingSplits = [];
      let otherOwesActor = 0;
      let actorOwesOther = 0;

      for (const exp of this.state.expenses) {
        if (exp.deletedAt) continue;
        for (const sp of exp.splits || []) {
          if (sp.settledBySettlementId || sp.owedHkdCents <= 0 || sp.userId === exp.paidBy) continue;
          if (exp.paidBy === actorId && sp.userId === otherUserId) {
            otherOwesActor += sp.owedHkdCents;
            matchingSplits.push(sp);
          } else if (exp.paidBy === otherUserId && sp.userId === actorId) {
            actorOwesOther += sp.owedHkdCents;
            matchingSplits.push(sp);
          }
        }
      }

      if (matchingSplits.length === 0) {
        throw Object.assign(new Error('There are no pending transactions between you and this friend.'), { status: 400 });
      }

      const net = otherOwesActor - actorOwesOther;
      const fromUserId = net >= 0 ? otherUserId : actorId;
      const toUserId = net >= 0 ? actorId : otherUserId;
      const amountHkdCents = Math.abs(net);

      for (const sp of matchingSplits) {
        sp.settledBySettlementId = stlId;
        sp.settledAt = nowIso;
      }

      const settlement = {
        id: stlId,
        groupId: null,
        fromUserId,
        toUserId,
        amountCents: amountHkdCents,
        currency: 'HKD',
        fxRateToHkd: 1.0,
        amountHkdCents,
        settlementMode: 'net',
        settledSplitIds: matchingSplits.map((s) => s.id),
        paymentMethod: amountHkdCents === 0 ? 'Net Offset' : paymentMethod,
        noteEnc,
        settledAt: nowIso,
        createdBy: actorId,
      };
      this.state.settlements.unshift(settlement);

      const fromU = this.state.users.find((u) => u.id === fromUserId);
      const toU = this.state.users.find((u) => u.id === toUserId);
      this._appendAudit(
        actorId,
        'settlement.net',
        'settlement',
        stlId,
        `${fromU?.displayName} net-settled HK$${(amountHkdCents / 100).toFixed(2)} with ${toU?.displayName} via ${settlement.paymentMethod} (${matchingSplits.length} items cleared)`
      );
      this._save();
      return sanitizeSettlement(settlement);
    }

    // Mode B: Selected Transaction Settlement
    const splitIds = Array.isArray(payload.splitIds) ? Array.from(new Set(payload.splitIds)) : [];
    if (splitIds.length === 0) {
      throw Object.assign(new Error('Select at least one pending transaction to settle.'), { status: 400 });
    }

    const found = [];
    let directionFrom = null;
    let directionTo = null;
    const contextGroups = new Set();

    for (const exp of this.state.expenses) {
      if (exp.deletedAt) continue;
      for (const sp of exp.splits || []) {
        if (!splitIds.includes(sp.id)) continue;
        if (sp.settledBySettlementId) {
          throw Object.assign(new Error('One of the selected transactions is already settled.'), { status: 409 });
        }
        const validPair =
          (exp.paidBy === actorId && sp.userId === otherUserId) ||
          (exp.paidBy === otherUserId && sp.userId === actorId);
        if (!validPair) {
          throw Object.assign(new Error('Selected split does not belong to this friend pair.'), { status: 403 });
        }
        if (!directionFrom) {
          directionFrom = sp.userId;
          directionTo = exp.paidBy;
        } else if (directionFrom !== sp.userId || directionTo !== exp.paidBy) {
          throw Object.assign(
            new Error('Selected transactions must all be in the same direction (use Net Settlement to offset mutual debts).'),
            { status: 400 }
          );
        }
        contextGroups.add(exp.groupId || null);
        found.push(sp);
      }
    }

    if (found.length !== splitIds.length) {
      throw Object.assign(new Error('Some selected transactions could not be found.'), { status: 404 });
    }

    const amountHkdCents = found.reduce((acc, s) => acc + s.owedHkdCents, 0);
    for (const sp of found) {
      sp.settledBySettlementId = stlId;
      sp.settledAt = nowIso;
    }

    const singleGroupId = contextGroups.size === 1 ? Array.from(contextGroups)[0] : null;
    const settlement = {
      id: stlId,
      groupId: singleGroupId,
      fromUserId: directionFrom,
      toUserId: directionTo,
      amountCents: amountHkdCents,
      currency: 'HKD',
      fxRateToHkd: 1.0,
      amountHkdCents,
      settlementMode: 'selected',
      settledSplitIds: found.map((s) => s.id),
      paymentMethod,
      noteEnc,
      settledAt: nowIso,
      createdBy: actorId,
    };
    this.state.settlements.unshift(settlement);

    const fromU = this.state.users.find((u) => u.id === directionFrom);
    const toU = this.state.users.find((u) => u.id === directionTo);
    this._appendAudit(
      actorId,
      'settlement.selected',
      'settlement',
      stlId,
      `${fromU?.displayName} settled ${found.length} selected transaction(s) (HK$${(amountHkdCents / 100).toFixed(2)}) with ${toU?.displayName} via ${paymentMethod}`
    );
    this._save();
    return sanitizeSettlement(settlement);
  }

  async deleteSettlement(actorId, settlementId) {
    const idx = this.state.settlements.findIndex((s) => s.id === settlementId);
    if (idx === -1) throw Object.assign(new Error('Settlement not found.'), { status: 404 });
    const stl = this.state.settlements[idx];
    const actor = this.state.users.find((u) => u.id === actorId);
    if (stl.fromUserId !== actorId && stl.toUserId !== actorId && actor?.role !== 'admin') {
      throw Object.assign(new Error('Only involved parties or the admin can undo a settlement.'), { status: 403 });
    }

    let restoredCount = 0;
    for (const exp of this.state.expenses) {
      for (const sp of exp.splits || []) {
        if (sp.settledBySettlementId === settlementId) {
          sp.settledBySettlementId = null;
          sp.settledAt = null;
          restoredCount += 1;
        }
      }
    }

    this.state.settlements.splice(idx, 1);
    this._appendAudit(
      actorId,
      'settlement.undone',
      'settlement',
      settlementId,
      `${actor?.displayName || 'User'} undid settlement of HK$${(stl.amountHkdCents / 100).toFixed(2)} (${restoredCount} split(s) reopened)`
    );
    this._save();
    return { deleted: true, id: settlementId, restoredCount };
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
    this._appendAudit(actorId, 'fx.refreshed', 'exchange_rates', '1', `Weekly HKD FX rates refreshed (${fresh.source})`);
    this._save();
    return this.state.exchangeRates;
  }

  async updateAdminSettings(actorId, updates) {
    const actor = this.state.users.find((u) => u.id === actorId);
    if (!actor || actor.role !== 'admin') throw Object.assign(new Error('Admin privileges required.'), { status: 403 });
    if (typeof updates.registrationLocked === 'boolean') {
      this.state.settings.registrationLocked = updates.registrationLocked;
      this._appendAudit(
        actorId,
        'settings.registration_lock',
        'app_settings',
        '1',
        `${actor.displayName} ${updates.registrationLocked ? 'locked' : 'unlocked'} new account sign-ups`
      );
    }
    this.state.settings.updatedAt = new Date().toISOString();
    this._save();
    return { ...this.state.settings };
  }

  async toggleMemberActive(actorId, targetUserId, isActive) {
    const actor = this.state.users.find((u) => u.id === actorId);
    if (!actor || actor.role !== 'admin') throw Object.assign(new Error('Admin privileges required.'), { status: 403 });
    if (targetUserId === actorId) throw Object.assign(new Error('Admin cannot deactivate themselves.'), { status: 400 });
    const target = this.state.users.find((u) => u.id === targetUserId);
    if (!target) throw Object.assign(new Error('User not found.'), { status: 404 });
    target.isActive = Boolean(isActive);
    this._appendAudit(
      actorId,
      target.isActive ? 'member.reactivated' : 'member.deactivated',
      'profile',
      target.id,
      `${actor.displayName} ${target.isActive ? 'reactivated' : 'deactivated'} ${target.displayName}`
    );
    this._save();
    return sanitizeSelfUser(target);
  }

  async adminResetPassword(actorId, targetUserId, newPassword) {
    const actor = this.state.users.find((u) => u.id === actorId);
    if (!actor || actor.role !== 'admin') throw Object.assign(new Error('Admin privileges required.'), { status: 403 });
    const target = this.state.users.find((u) => u.id === targetUserId);
    if (!target) throw Object.assign(new Error('User not found.'), { status: 404 });
    if (!newPassword || String(newPassword).length === 0) {
      throw Object.assign(new Error('New password cannot be empty.'), { status: 400 });
    }
    target.passwordHash = hashPassword(String(newPassword));
    this._appendAudit(actorId, 'admin.password_reset', 'profile', target.id, `${actor.displayName} reset password for ${target.displayName}`);
    this._save();
    return { ok: true, userId: target.id };
  }

  async getFullExportData(actorId) {
    const actor = this.state.users.find((u) => u.id === actorId);
    if (!actor || actor.role !== 'admin') throw Object.assign(new Error('Admin privileges required.'), { status: 403 });
    return {
      users: this.state.users.map(sanitizeSelfUser),
      groups: this.state.groups.filter((g) => !g.archived),
      expenses: this.state.expenses.filter((e) => !e.deletedAt).map(sanitizeExpense),
      settlements: this.state.settlements.map(sanitizeSettlement),
      exchangeRates: this.state.exchangeRates,
    };
  }
}

// ============================================================================
// Live Supabase Store (Production PostgreSQL + Google OAuth + scrypt Auth)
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
      signal: AbortSignal.timeout(12000),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    if (!res.ok) {
      const rawMsg = json?.message || json?.error_description || json?.error || `Supabase error (${res.status})`;
      if (String(rawMsg).includes('REGISTRATION_LOCKED')) {
        throw Object.assign(new Error('Registration is currently locked by the admin.'), { status: 403 });
      }
      if (String(rawMsg).includes('EXPENSE_HAS_SETTLED_SPLITS')) {
        throw Object.assign(new Error('This expense has settled splits. Undo the linked settlement first before editing.'), { status: 409 });
      }
      if (json?.code === '23505') {
        throw Object.assign(new Error('A conflicting duplicate record already exists.'), { status: 409 });
      }
      throw Object.assign(new Error(rawMsg), { status: res.status >= 400 && res.status < 500 ? res.status : 500 });
    }
    return json;
  }

  _mapProfile(row) {
    return sanitizeSelfUser({
      id: row.id,
      username: row.username,
      passwordHash: row.password_hash,
      googleSub: row.google_sub,
      email: row.email,
      displayName: row.display_name,
      needsDisplayNameConfirm: row.needs_display_name_confirm,
      avatarUrl: row.avatar_url,
      avatarColor: row.avatar_color,
      role: row.role,
      preferredCurrency: row.preferred_currency,
      preferredTheme: row.preferred_theme || 'system',
      preferredLang: row.preferred_lang || 'en',
      isActive: row.is_active,
      loginCount: row.login_count,
      lastLoginAt: row.last_login_at,
      createdAt: row.created_at,
    });
  }

  async _ensureSettings() {
    const rows = await this._rest('app_settings', { query: 'id=eq.1&select=*' });
    if (rows?.[0]) return rows[0];
    const created = await this._rest('app_settings', {
      method: 'POST',
      prefer: 'return=representation',
      body: { id: 1, default_currency: 'HKD', registration_locked: false },
    });
    return created[0];
  }

  async _audit(actorId, action, entityType, entityId, summary) {
    await this._rest('audit_logs', {
      method: 'POST',
      body: { actor_id: actorId, action, entity_type: entityType, entity_id: entityId ? String(entityId) : null, summary },
    });
  }

  async getPublicStatus() {
    const settings = await this._ensureSettings();
    return {
      mode: 'supabase',
      defaultCurrency: settings.default_currency || 'HKD',
      registrationLocked: Boolean(settings.registration_locked),
      supabaseUrl: this.url,
      supabaseAnonKey: this.anonKey,
      googleClientId: process.env.GOOGLE_CLIENT_ID || null,
    };
  }

  async getUserById(userId) {
    const rows = await this._rest('profiles', { query: `id=eq.${encodeURIComponent(userId)}&is_active=eq.true&select=*` });
    return rows?.[0] ? this._mapProfile(rows[0]) : null;
  }

  async verifySupabaseAccessToken(accessToken) {
    const res = await fetch(`${this.url}/auth/v1/user`, {
      headers: { apikey: this.anonKey, Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) throw Object.assign(new Error('Invalid Google / Supabase token.'), { status: 401 });
    return res.json();
  }

  async registerUsernamePassword({ username, password }) {
    const cleanUser = String(username ?? '').trim();
    const rawPw = String(password ?? '');
    if (!cleanUser) throw Object.assign(new Error('Username cannot be empty.'), { status: 400 });
    if (!rawPw) throw Object.assign(new Error('Password cannot be empty.'), { status: 400 });

    const existing = await this._rest('profiles', { query: `username=ilike.${encodeURIComponent(cleanUser)}&select=id` });
    if (existing?.length > 0) throw Object.assign(new Error('That username is already taken.'), { status: 409 });

    const color = AVATAR_PALETTE[Math.abs(hashToInt(cleanUser)) % AVATAR_PALETTE.length];
    const inserted = await this._rest('profiles', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        username: cleanUser,
        password_hash: hashPassword(rawPw),
        display_name: cleanUser,
        needs_display_name_confirm: true,
        avatar_color: color,
        preferred_currency: 'HKD',
      },
    });
    const row = inserted[0];
    await this._audit(row.id, 'auth.registered', 'profile', row.id, `New account "${cleanUser}" registered via username/password`);
    return this._mapProfile(row);
  }

  async loginUsernamePassword({ username, password }) {
    const cleanUser = String(username ?? '').trim();
    const rows = await this._rest('profiles', { query: `username=ilike.${encodeURIComponent(cleanUser)}&select=*` });
    const row = rows?.[0];
    if (!row || !row.password_hash || !verifyPassword(String(password ?? ''), row.password_hash)) {
      throw Object.assign(new Error('Invalid username or password.'), { status: 401 });
    }
    if (!row.is_active) throw Object.assign(new Error('This account has been deactivated by the admin.'), { status: 403 });

    const updated = await this._rest('profiles', {
      method: 'PATCH',
      query: `id=eq.${encodeURIComponent(row.id)}`,
      prefer: 'return=representation',
      body: { login_count: (row.login_count || 0) + 1, last_login_at: new Date().toISOString() },
    });
    await this._audit(row.id, 'auth.login', 'profile', row.id, `${row.display_name} signed in with username/password`);
    return this._mapProfile(updated[0]);
  }

  async registerOrLoginFromSupabaseUser(authUser) {
    const email = String(authUser.email || '').trim().toLowerCase();
    const googleSub = authUser.user_metadata?.sub || authUser.id || null;
    const filters = [];
    if (authUser.id) filters.push(`auth_user_id.eq.${encodeURIComponent(authUser.id)}`);
    if (googleSub) filters.push(`google_sub.eq.${encodeURIComponent(googleSub)}`);
    if (email) filters.push(`email.ilike.${encodeURIComponent(email)}`);
    const rows = await this._rest('profiles', {
      query: `or=(${filters.join(',')})&select=*`,
    });
    const nowIso = new Date().toISOString();

    if (rows?.[0]) {
      const existing = rows[0];
      if (!existing.is_active) throw Object.assign(new Error('This account has been deactivated by the admin.'), { status: 403 });
      const patchBody = {
        google_sub: googleSub || existing.google_sub,
        avatar_url: authUser.user_metadata?.avatar_url || existing.avatar_url,
        login_count: (existing.login_count || 0) + 1,
        last_login_at: nowIso,
      };
      if (authUser.id) patchBody.auth_user_id = authUser.id;
      const updated = await this._rest('profiles', {
        method: 'PATCH',
        query: `id=eq.${encodeURIComponent(existing.id)}`,
        prefer: 'return=representation',
        body: patchBody,
      });
      await this._audit(existing.id, 'auth.login', 'profile', existing.id, `${existing.display_name} signed in with Google`);
      return this._mapProfile(updated[0]);
    }

    const displayName =
      authUser.user_metadata?.full_name || authUser.user_metadata?.name || email.split('@')[0] || 'Friend';
    const color = AVATAR_PALETTE[Math.abs(hashToInt(email || googleSub || displayName)) % AVATAR_PALETTE.length];

    const insertBody = {
      google_sub: googleSub,
      email,
      display_name: displayName,
      needs_display_name_confirm: true,
      avatar_url: authUser.user_metadata?.avatar_url || null,
      avatar_color: color,
      preferred_currency: 'HKD',
    };
    if (authUser.id) insertBody.auth_user_id = authUser.id;

    const inserted = await this._rest('profiles', {
      method: 'POST',
      prefer: 'return=representation',
      body: insertBody,
    });
    const row = inserted[0];
    await this._audit(row.id, 'auth.registered', 'profile', row.id, `${displayName} (${email}) registered via Google Sign-In`);
    return this._mapProfile(row);
  }

  async updateProfile(userId, { displayName, preferredCurrency, preferredTheme, preferredLang, confirmDisplayName, linkGoogleEmail }) {
    const body = {};
    if (displayName !== undefined) {
      const clean = String(displayName).trim();
      if (!clean || clean.length > 60) throw Object.assign(new Error('Display name must be 1–60 characters.'), { status: 400 });
      body.display_name = clean;
    }
    if (confirmDisplayName) body.needs_display_name_confirm = false;
    if (preferredCurrency) body.preferred_currency = String(preferredCurrency).toUpperCase();
    if (preferredTheme !== undefined) {
      const cleanTheme = String(preferredTheme).toLowerCase();
      if (!['system', 'light', 'dark'].includes(cleanTheme)) {
        throw Object.assign(new Error('Theme must be system, light, or dark.'), { status: 400 });
      }
      body.preferred_theme = cleanTheme;
    }
    if (preferredLang !== undefined) {
      const cleanLang = String(preferredLang).trim();
      if (!['en', 'zh-HK'].includes(cleanLang)) {
        throw Object.assign(new Error('Language must be en or zh-HK.'), { status: 400 });
      }
      body.preferred_lang = cleanLang;
    }
    if (linkGoogleEmail) {
      const cleanEmail = String(linkGoogleEmail).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        throw Object.assign(new Error('Invalid Google email format.'), { status: 400 });
      }
      body.email = cleanEmail;
    }
    const updated = await this._rest('profiles', {
      method: 'PATCH',
      query: `id=eq.${encodeURIComponent(userId)}`,
      prefer: 'return=representation',
      body,
    });
    return this._mapProfile(updated[0]);
  }

  async _getExchangeRates() {
    const rows = await this._rest('exchange_rates', { query: 'id=eq.1&select=*' });
    const row = rows?.[0];
    const current = row
      ? {
          baseCurrency: row.base_currency,
          rates: row.rates_json,
          source: row.source,
          fetchedAt: row.fetched_at,
          nextRefreshAt: row.next_refresh_at,
        }
      : null;

    if (current && !isFxRateStale(current.fetchedAt)) {
      return current;
    }

    if (!this._fxRefreshPromise) {
      this._fxRefreshPromise = this.refreshFxRates(null)
        .catch(() => current)
        .finally(() => {
          this._fxRefreshPromise = null;
        });
    }
    const refreshed = await this._fxRefreshPromise;
    return refreshed || current;
  }

  async _loadNormalizedState() {
    const [profiles, groups, groupMembers, expenses, splits, settlements, exchangeRates, settings] = await Promise.all([
      this._rest('profiles', { query: 'select=*&order=created_at.asc' }),
      this._rest('groups', { query: 'archived=eq.false&select=*&order=created_at.desc' }),
      this._rest('group_members', { query: 'select=*' }),
      this._rest('expenses', { query: 'deleted_at=is.null&select=*&order=expense_date.desc,created_at.desc' }),
      this._rest('expense_splits', { query: 'select=*' }),
      this._rest('settlements', { query: 'select=*&order=settled_at.desc' }),
      this._getExchangeRates(),
      this._ensureSettings(),
    ]);

    const membersByGroup = new Map();
    for (const gm of groupMembers) {
      if (!membersByGroup.has(gm.group_id)) membersByGroup.set(gm.group_id, []);
      membersByGroup.get(gm.group_id).push({
        userId: gm.user_id,
        preferredName: gm.preferred_name,
        joinedAt: gm.joined_at,
      });
    }

    const splitsByExp = new Map();
    const splitIdsByStl = new Map();
    for (const sp of splits) {
      if (!splitsByExp.has(sp.expense_id)) splitsByExp.set(sp.expense_id, []);
      splitsByExp.get(sp.expense_id).push({
        id: sp.id,
        userId: sp.user_id,
        owedCents: Number(sp.owed_cents),
        owedHkdCents: Number(sp.owed_hkd_cents),
        shareValue: Number(sp.share_value),
        settledBySettlementId: sp.settled_by_settlement_id || null,
        settledAt: sp.settled_at || null,
      });
      if (sp.settled_by_settlement_id) {
        if (!splitIdsByStl.has(sp.settled_by_settlement_id)) splitIdsByStl.set(sp.settled_by_settlement_id, []);
        splitIdsByStl.get(sp.settled_by_settlement_id).push(sp.id);
      }
    }

    return {
      users: profiles.map((p) => this._mapProfile(p)),
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        description: g.description,
        defaultCurrency: g.default_currency,
        joinCode: g.join_code,
        members: membersByGroup.get(g.id) || [],
        createdBy: g.created_by,
        archived: g.archived,
        createdAt: g.created_at,
      })),
      expenses: expenses.map((e) =>
        sanitizeExpense({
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
        sanitizeSettlement({
          id: s.id,
          groupId: s.group_id,
          fromUserId: s.from_user_id,
          toUserId: s.to_user_id,
          amountCents: s.amount_cents,
          currency: s.currency,
          fxRateToHkd: s.fx_rate_to_hkd,
          amountHkdCents: s.amount_hkd_cents,
          settlementMode: s.settlement_mode,
          settledSplitIds: splitIdsByStl.get(s.id) || [],
          paymentMethod: s.payment_method,
          noteEnc: s.note_enc,
          settledAt: s.settled_at,
          createdBy: s.created_by,
        })
      ),
      exchangeRates,
      settings: {
        defaultCurrency: settings.default_currency,
        registrationLocked: settings.registration_locked,
        updatedAt: settings.updated_at,
      },
    };
  }

  async getBootstrap(currentUserId) {
    const snap = await this._loadNormalizedState();
    const me = snap.users.find((u) => u.id === currentUserId && u.isActive);
    if (!me) throw Object.assign(new Error('Unauthorized'), { status: 401 });

    const myGroups = snap.groups.filter((g) => g.members.some((m) => m.userId === currentUserId));
    const myGroupIds = new Set(myGroups.map((g) => g.id));
    const friends = buildFriendsForUser(currentUserId, snap.users, myGroups);

    const visibleExpenses = snap.expenses.filter((e) => {
      if (e.groupId) return myGroupIds.has(e.groupId);
      return e.paidBy === currentUserId || e.splits.some((s) => s.userId === currentUserId);
    });
    const visibleSettlements = snap.settlements.filter(
      (s) => s.fromUserId === currentUserId || s.toUserId === currentUserId
    );
    const balances = computeAccountBalances({ currentUserId, expenses: visibleExpenses });

    let adminData = null;
    if (me.role === 'admin') {
      const logs = await this._rest('audit_logs', { query: 'select=*&order=created_at.desc&limit=120' });
      adminData = {
        allUsers: snap.users,
        auditLogs: logs.map((a) => ({
          id: a.id,
          actorId: a.actor_id,
          action: a.action,
          entityType: a.entity_type,
          entityId: a.entity_id,
          summary: a.summary,
          createdAt: a.created_at,
        })),
        totalGroupsCount: snap.groups.length,
        securityStatus: {
          encryptionCipher: 'AES-256-GCM',
          passwordHash: 'scrypt (N=16384, random 16B salt)',
          sessionSigning: 'HMAC-SHA256 HttpOnly Cookie',
          rlsPolicyReady: true,
          robotsNoIndex: true,
          supabaseConnected: true,
        },
      };
    }

    return {
      mode: 'supabase',
      currentUser: me,
      groups: myGroups,
      friends,
      expenses: visibleExpenses,
      settlements: visibleSettlements,
      balances,
      exchangeRates: snap.exchangeRates,
      settings: snap.settings,
      adminData,
    };
  }

  async createGroup(actorId, { name, description, defaultCurrency, preferredName }) {
    const me = await this.getUserById(actorId);
    if (!me) throw Object.assign(new Error('Unauthorized'), { status: 401 });
    const cleanName = String(name || '').trim();
    const cleanNick = String(preferredName || me.displayName).trim();
    const joinCode = generateGroupCode(cleanName);

    const created = await this._rest('groups', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        name: cleanName,
        description: String(description || '').trim().slice(0, 160),
        default_currency: String(defaultCurrency || 'HKD').toUpperCase(),
        join_code: joinCode,
        created_by: actorId,
      },
    });
    const g = created[0];
    await this._rest('group_members', {
      method: 'POST',
      body: { group_id: g.id, user_id: actorId, preferred_name: cleanNick },
    });
    await this._audit(actorId, 'group.created', 'group', g.id, `${me.displayName} created group "${g.name}"`);
    return {
      id: g.id,
      name: g.name,
      description: g.description,
      defaultCurrency: g.default_currency,
      joinCode: g.join_code,
      members: [{ userId: actorId, preferredName: cleanNick, joinedAt: g.created_at }],
      createdBy: g.created_by,
      archived: false,
      createdAt: g.created_at,
    };
  }

  async verifyGroupCode(joinCode) {
    const clean = String(joinCode || '').trim().toUpperCase();
    const rows = await this._rest('groups', { query: `archived=eq.false&join_code=ilike.${encodeURIComponent(clean)}&select=*` });
    if (!rows?.[0]) throw Object.assign(new Error('Group code not found.'), { status: 404 });
    const members = await this._rest('group_members', { query: `group_id=eq.${encodeURIComponent(rows[0].id)}&select=user_id` });
    return {
      id: rows[0].id,
      name: rows[0].name,
      description: rows[0].description,
      defaultCurrency: rows[0].default_currency,
      memberCount: members.length,
    };
  }

  async joinGroup(actorId, { joinCode, preferredName }) {
    const me = await this.getUserById(actorId);
    if (!me) throw Object.assign(new Error('Unauthorized'), { status: 401 });
    const verified = await this.verifyGroupCode(joinCode);
    const cleanNick = String(preferredName || me.displayName).trim();
    if (!cleanNick || cleanNick.length > 40) {
      throw Object.assign(new Error('Preferred name must be between 1 and 40 characters.'), { status: 400 });
    }

    const existing = await this._rest('group_members', {
      query: `group_id=eq.${encodeURIComponent(verified.id)}&select=user_id,preferred_name`,
    });
    if ((existing || []).some((m) => m.user_id === actorId)) {
      throw Object.assign(new Error('You are already a member of this group.'), { status: 409 });
    }
    if ((existing || []).some((m) => m.preferred_name.toLowerCase() === cleanNick.toLowerCase())) {
      throw Object.assign(
        new Error(`The preferred name "${cleanNick}" is already taken in this group. Please choose another.`),
        { status: 409 }
      );
    }

    await this._rest('group_members', {
      method: 'POST',
      body: { group_id: verified.id, user_id: actorId, preferred_name: cleanNick },
    });
    await this._audit(actorId, 'group.joined', 'group', verified.id, `${me.displayName} joined "${verified.name}" as "${cleanNick}"`);
    return verified;
  }

  async updateGroupNickname(actorId, groupId, preferredName) {
    const cleanNick = String(preferredName || '').trim();
    if (!cleanNick || cleanNick.length > 40) throw Object.assign(new Error('Preferred name must be 1–40 chars.'), { status: 400 });
    const existing = await this._rest('group_members', {
      query: `group_id=eq.${encodeURIComponent(groupId)}&select=user_id,preferred_name`,
    });
    if (!(existing || []).some((m) => m.user_id === actorId)) {
      throw Object.assign(new Error('You are not a member of this group.'), { status: 403 });
    }
    if ((existing || []).some((m) => m.user_id !== actorId && m.preferred_name.toLowerCase() === cleanNick.toLowerCase())) {
      throw Object.assign(
        new Error(`The preferred name "${cleanNick}" is already taken in this group.`),
        { status: 409 }
      );
    }
    await this._rest('group_members', {
      method: 'PATCH',
      query: `group_id=eq.${encodeURIComponent(groupId)}&user_id=eq.${encodeURIComponent(actorId)}`,
      body: { preferred_name: cleanNick },
    });
    await this._audit(actorId, 'group.nickname_updated', 'group', groupId, `Changed group preferred name to "${cleanNick}"`);
    return { ok: true, groupId, preferredName: cleanNick };
  }

  async rotateGroupCode(actorId, groupId) {
    const [me, rows] = await Promise.all([
      this.getUserById(actorId),
      this._rest('groups', { query: `id=eq.${encodeURIComponent(groupId)}&select=*` }),
    ]);
    const g = rows?.[0];
    if (!g) throw Object.assign(new Error('Group not found.'), { status: 404 });
    if (g.created_by !== actorId && me?.role !== 'admin') {
      throw Object.assign(new Error('Only the group creator or admin can rotate the group code.'), { status: 403 });
    }
    const nextCode = generateGroupCode(g.name);
    await this._rest('groups', { method: 'PATCH', query: `id=eq.${encodeURIComponent(groupId)}`, body: { join_code: nextCode } });
    return { id: groupId, joinCode: nextCode };
  }

  async removeGroupMember(actorId, groupId, targetUserId) {
    const snap = await this._loadNormalizedState();
    const me = snap.users.find((u) => u.id === actorId);
    const group = snap.groups.find((g) => g.id === groupId);
    if (!group) throw Object.assign(new Error('Group not found.'), { status: 404 });
    if (actorId !== targetUserId && group.createdBy !== actorId && me?.role !== 'admin') {
      throw Object.assign(new Error('Only the group creator or admin can remove other members.'), { status: 403 });
    }
    const bal = computeUserGroupBalance(targetUserId, groupId, snap.expenses);
    if (bal.netHkdCents !== 0 || bal.unsettledCount > 0) {
      throw Object.assign(new Error('Unsettled transactions remain in this group (balance must be HK$0.00).'), { status: 400 });
    }
    await this._rest('group_members', {
      method: 'DELETE',
      query: `group_id=eq.${encodeURIComponent(groupId)}&user_id=eq.${encodeURIComponent(targetUserId)}`,
    });
    return { removed: true, groupId, userId: targetUserId };
  }

  async createExpense(actorId, payload) {
    const snap = await this._loadNormalizedState();
    const actor = snap.users.find((u) => u.id === actorId && u.isActive !== false);
    if (!actor) throw Object.assign(new Error('Unauthorized'), { status: 401 });

    const cleanDesc = String(payload.description || '').trim();
    if (!cleanDesc || cleanDesc.length > 140) {
      throw Object.assign(new Error('Description must be between 1 and 140 characters.'), { status: 400 });
    }

    const mode = payload.expenseType === 'friend' || !payload.groupId ? 'friend' : 'group';
    const paidBy = payload.paidBy || actorId;
    let groupId = null;

    if (mode === 'group') {
      const group = snap.groups.find((g) => g.id === payload.groupId && !g.archived);
      if (!group) throw Object.assign(new Error('Group not found.'), { status: 404 });
      const memberSet = new Set(group.members.map((m) => m.userId));
      if (!memberSet.has(actorId)) {
        throw Object.assign(new Error('You must belong to this group to add an expense.'), { status: 403 });
      }
      if (!memberSet.has(paidBy)) {
        throw Object.assign(new Error('Payer must be a member of this group.'), { status: 400 });
      }
      for (const p of payload.participants || []) {
        if (!memberSet.has(p.userId)) {
          throw Object.assign(new Error('All split participants must be members of the selected group.'), { status: 400 });
        }
      }
      groupId = group.id;
    } else {
      const myGroups = snap.groups.filter((g) => !g.archived && g.members.some((m) => m.userId === actorId));
      const friendIds = new Set(buildFriendsForUser(actorId, snap.users, myGroups).map((f) => f.id));
      const otherParticipants = (payload.participants || []).map((p) => p.userId).filter((uid) => uid !== actorId);
      const uniqueOthers = Array.from(new Set([...otherParticipants, ...(paidBy !== actorId ? [paidBy] : [])]));
      if (uniqueOthers.length !== 1 || !friendIds.has(uniqueOthers[0])) {
        throw Object.assign(new Error('Select exactly one connected friend for a 1-on-1 expense.'), { status: 400 });
      }
    }

    const currency = String(payload.currency || 'HKD').toUpperCase();
    const fxRateToHkd = getFxRateToHkd(currency, snap.exchangeRates.rates);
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
        p_group_id: groupId,
        p_description: cleanDesc,
        p_category: String(payload.category || '').trim(),
        p_paid_by: paidBy,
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

  async updateExpense(actorId, expenseId, payload) {
    const snap = await this._loadNormalizedState();
    const actor = snap.users.find((u) => u.id === actorId && u.isActive !== false);
    if (!actor) throw Object.assign(new Error('Unauthorized'), { status: 401 });
    const exp = snap.expenses.find((e) => e.id === expenseId);
    if (!exp) throw Object.assign(new Error('Expense not found.'), { status: 404 });
    if (exp.createdBy !== actorId && exp.paidBy !== actorId && actor.role !== 'admin') {
      throw Object.assign(new Error('Only creator, payer, or admin can edit.'), { status: 403 });
    }
    if (exp.splits.some((s) => s.settledBySettlementId)) {
      throw Object.assign(new Error('This expense has settled splits. Undo the linked settlement first before editing.'), { status: 409 });
    }

    const cleanDesc = String(payload.description || '').trim();
    if (!cleanDesc || cleanDesc.length > 140) {
      throw Object.assign(new Error('Description must be between 1 and 140 characters.'), { status: 400 });
    }

    const mode = payload.expenseType === 'friend' || !payload.groupId ? 'friend' : 'group';
    const paidBy = payload.paidBy || exp.paidBy;
    let groupId = null;

    if (mode === 'group') {
      const group = snap.groups.find((g) => g.id === payload.groupId && !g.archived);
      if (!group) throw Object.assign(new Error('Group not found.'), { status: 404 });
      const memberSet = new Set(group.members.map((m) => m.userId));
      if (!memberSet.has(actorId)) throw Object.assign(new Error('You must belong to this group.'), { status: 403 });
      if (!memberSet.has(paidBy)) throw Object.assign(new Error('Payer must be a member of this group.'), { status: 400 });
      for (const p of payload.participants || []) {
        if (!memberSet.has(p.userId)) throw Object.assign(new Error('All participants must be members of the selected group.'), { status: 400 });
      }
      groupId = group.id;
    } else {
      const myGroups = snap.groups.filter((g) => !g.archived && g.members.some((m) => m.userId === actorId));
      const friendIds = new Set(buildFriendsForUser(actorId, snap.users, myGroups).map((f) => f.id));
      const otherParticipants = (payload.participants || []).map((p) => p.userId).filter((uid) => uid !== actorId);
      const uniqueOthers = Array.from(new Set([...otherParticipants, ...(paidBy !== actorId ? [paidBy] : [])]));
      if (uniqueOthers.length !== 1 || !friendIds.has(uniqueOthers[0])) {
        throw Object.assign(new Error('Select exactly one connected friend for a 1-on-1 expense.'), { status: 400 });
      }
    }

    const currency = String(payload.currency || exp.currency || 'HKD').toUpperCase();
    const fxRateToHkd = currency === exp.currency ? exp.fxRateToHkd : getFxRateToHkd(currency, snap.exchangeRates.rates);
    const calc = computeSplits({
      amountCents: Math.round(Number(payload.amountCents)),
      fxRateToHkd,
      splitType: payload.splitType || 'equal',
      participants: payload.participants,
    });
    const noteEnc = payload.note ? encryptField(String(payload.note).trim().slice(0, 500)) : null;

    await this._rest('rpc/update_expense_atomic', {
      method: 'POST',
      body: {
        p_expense_id: expenseId,
        p_group_id: groupId,
        p_description: cleanDesc,
        p_category: String(payload.category || '').trim(),
        p_paid_by: paidBy,
        p_amount_cents: calc.amountCents,
        p_currency: currency,
        p_fx_rate_to_hkd: calc.fxRateToHkd,
        p_amount_hkd_cents: calc.amountHkdCents,
        p_split_type: calc.splitType,
        p_expense_date: String(payload.expenseDate || exp.expenseDate).slice(0, 10),
        p_note_enc: noteEnc,
        p_actor_id: actorId,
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
    const snap = await this._loadNormalizedState();
    const actor = snap.users.find((u) => u.id === actorId);
    const exp = snap.expenses.find((e) => e.id === expenseId);
    if (!exp) throw Object.assign(new Error('Expense not found.'), { status: 404 });
    if (exp.createdBy !== actorId && exp.paidBy !== actorId && actor?.role !== 'admin') {
      throw Object.assign(new Error('Only creator, payer, or admin can delete.'), { status: 403 });
    }
    if (exp.splits.some((s) => s.settledBySettlementId)) {
      throw Object.assign(new Error('Undo the linked settlement before deleting this expense.'), { status: 409 });
    }
    await this._rest('expenses', {
      method: 'PATCH',
      query: `id=eq.${encodeURIComponent(expenseId)}`,
      body: { deleted_at: new Date().toISOString() },
    });
    await this._audit(actorId, 'expense.deleted', 'expense', expenseId, `${actor?.displayName} deleted "${exp.description}"`);
    return { deleted: true, id: expenseId };
  }

  async createSettlement(actorId, payload) {
    const snap = await this._loadNormalizedState();
    const actor = snap.users.find((u) => u.id === actorId && u.isActive !== false);
    if (!actor) throw Object.assign(new Error('Unauthorized'), { status: 401 });

    const mode = payload.mode === 'selected' ? 'selected' : 'net';
    const otherUserId = payload.otherUserId;
    if (!otherUserId || otherUserId === actorId) {
      throw Object.assign(new Error('Select a friend to settle with.'), { status: 400 });
    }

    const nowIso = new Date().toISOString();
    const paymentMethod = String(payload.paymentMethod || 'FPS').slice(0, 32);
    const noteEnc = payload.note ? encryptField(String(payload.note).trim().slice(0, 300)) : null;

    let splitIdsToMark = [];
    let fromUserId;
    let toUserId;
    let amountHkdCents = 0;
    let groupId = null;

    if (mode === 'net') {
      let otherOwesActor = 0;
      let actorOwesOther = 0;
      for (const exp of snap.expenses) {
        for (const sp of exp.splits) {
          if (sp.settledBySettlementId || sp.owedHkdCents <= 0 || sp.userId === exp.paidBy) continue;
          if (exp.paidBy === actorId && sp.userId === otherUserId) {
            otherOwesActor += sp.owedHkdCents;
            splitIdsToMark.push(sp.id);
          } else if (exp.paidBy === otherUserId && sp.userId === actorId) {
            actorOwesOther += sp.owedHkdCents;
            splitIdsToMark.push(sp.id);
          }
        }
      }
      if (splitIdsToMark.length === 0) throw Object.assign(new Error('No pending transactions between you and this friend.'), { status: 400 });
      const net = otherOwesActor - actorOwesOther;
      fromUserId = net >= 0 ? otherUserId : actorId;
      toUserId = net >= 0 ? actorId : otherUserId;
      amountHkdCents = Math.abs(net);
    } else {
      const wanted = Array.isArray(payload.splitIds) ? Array.from(new Set(payload.splitIds)) : [];
      if (wanted.length === 0) throw Object.assign(new Error('Select at least one transaction.'), { status: 400 });
      const ctxGroups = new Set();
      for (const exp of snap.expenses) {
        for (const sp of exp.splits) {
          if (!wanted.includes(sp.id)) continue;
          if (sp.settledBySettlementId) throw Object.assign(new Error('Selected split is already settled.'), { status: 409 });
          const validPair =
            (exp.paidBy === actorId && sp.userId === otherUserId) ||
            (exp.paidBy === otherUserId && sp.userId === actorId);
          if (!validPair) {
            throw Object.assign(new Error('Selected split does not belong to this friend pair.'), { status: 403 });
          }
          if (!fromUserId) {
            fromUserId = sp.userId;
            toUserId = exp.paidBy;
          } else if (fromUserId !== sp.userId || toUserId !== exp.paidBy) {
            throw Object.assign(new Error('Selected transactions must all be in the same direction.'), { status: 400 });
          }
          amountHkdCents += sp.owedHkdCents;
          splitIdsToMark.push(sp.id);
          ctxGroups.add(exp.groupId || null);
        }
      }
      if (splitIdsToMark.length !== wanted.length) throw Object.assign(new Error('Some splits were not found.'), { status: 404 });
      groupId = ctxGroups.size === 1 ? Array.from(ctxGroups)[0] : null;
    }

    const created = await this._rest('settlements', {
      method: 'POST',
      prefer: 'return=representation',
      body: {
        group_id: groupId,
        from_user_id: fromUserId,
        to_user_id: toUserId,
        amount_cents: amountHkdCents,
        currency: 'HKD',
        fx_rate_to_hkd: 1.0,
        amount_hkd_cents: amountHkdCents,
        settlement_mode: mode,
        payment_method: amountHkdCents === 0 ? 'Net Offset' : paymentMethod,
        note_enc: noteEnc,
        settled_at: nowIso,
        created_by: actorId,
      },
    });
    const st = created[0];
    const inList = splitIdsToMark.map((id) => encodeURIComponent(id)).join(',');
    const updatedSplits = await this._rest('expense_splits', {
      method: 'PATCH',
      query: `id=in.(${inList})&settled_by_settlement_id=is.null`,
      prefer: 'return=representation',
      body: { settled_by_settlement_id: st.id, settled_at: nowIso },
    });

    if (!Array.isArray(updatedSplits) || updatedSplits.length !== splitIdsToMark.length) {
      // Optimistic concurrency guard: rollback any splits marked by this race-losing request & delete settlement
      await this._rest('expense_splits', {
        method: 'PATCH',
        query: `settled_by_settlement_id=eq.${encodeURIComponent(st.id)}`,
        body: { settled_by_settlement_id: null, settled_at: null },
      }).catch(() => {});
      await this._rest('settlements', {
        method: 'DELETE',
        query: `id=eq.${encodeURIComponent(st.id)}`,
      }).catch(() => {});
      throw Object.assign(
        new Error('One or more selected transactions were already settled by another request. Please refresh.'),
        { status: 409 }
      );
    }

    await this._audit(actorId, `settlement.${mode}`, 'settlement', st.id, `Recorded ${mode} settlement of HK$${(amountHkdCents / 100).toFixed(2)}`);
    return { id: st.id, amountHkdCents, settlementMode: mode, settledSplitIds: splitIdsToMark };
  }

  async deleteSettlement(actorId, settlementId) {
    const [me, rows] = await Promise.all([
      this.getUserById(actorId),
      this._rest('settlements', { query: `id=eq.${encodeURIComponent(settlementId)}&select=*` }),
    ]);
    const st = rows?.[0];
    if (!st) throw Object.assign(new Error('Settlement not found.'), { status: 404 });
    if (st.from_user_id !== actorId && st.to_user_id !== actorId && me?.role !== 'admin') {
      throw Object.assign(new Error('Only involved parties or admin can undo a settlement.'), { status: 403 });
    }
    await this._rest('expense_splits', {
      method: 'PATCH',
      query: `settled_by_settlement_id=eq.${encodeURIComponent(settlementId)}`,
      body: { settled_by_settlement_id: null, settled_at: null },
    });
    await this._rest('settlements', { method: 'DELETE', query: `id=eq.${encodeURIComponent(settlementId)}` });
    await this._audit(actorId, 'settlement.undone', 'settlement', settlementId, `${me?.displayName} undid settlement`);
    return { deleted: true, id: settlementId };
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
    await this._audit(actorId, 'fx.refreshed', 'exchange_rates', '1', `Weekly HKD FX rates refreshed (${fresh.source})`);
    return {
      baseCurrency: fresh.baseCurrency,
      rates: fresh.rates,
      source: fresh.source,
      fetchedAt: fresh.fetchedAt,
      nextRefreshAt: fresh.nextRefreshAt,
    };
  }

  async updateAdminSettings(actorId, updates) {
    const me = await this.getUserById(actorId);
    if (!me || me.role !== 'admin') throw Object.assign(new Error('Admin privileges required.'), { status: 403 });
    const body = { updated_at: new Date().toISOString() };
    if (typeof updates.registrationLocked === 'boolean') body.registration_locked = updates.registrationLocked;
    const updated = await this._rest('app_settings', { method: 'PATCH', query: 'id=eq.1', prefer: 'return=representation', body });
    return { defaultCurrency: updated[0].default_currency, registrationLocked: updated[0].registration_locked, updatedAt: updated[0].updated_at };
  }

  async toggleMemberActive(actorId, targetUserId, isActive) {
    const me = await this.getUserById(actorId);
    if (!me || me.role !== 'admin') throw Object.assign(new Error('Admin privileges required.'), { status: 403 });
    if (targetUserId === actorId) throw Object.assign(new Error('Admin cannot deactivate themselves.'), { status: 400 });
    const updated = await this._rest('profiles', {
      method: 'PATCH',
      query: `id=eq.${encodeURIComponent(targetUserId)}`,
      prefer: 'return=representation',
      body: { is_active: Boolean(isActive) },
    });
    return this._mapProfile(updated[0]);
  }

  async adminResetPassword(actorId, targetUserId, newPassword) {
    const me = await this.getUserById(actorId);
    if (!me || me.role !== 'admin') throw Object.assign(new Error('Admin privileges required.'), { status: 403 });
    if (!newPassword) throw Object.assign(new Error('New password cannot be empty.'), { status: 400 });
    await this._rest('profiles', {
      method: 'PATCH',
      query: `id=eq.${encodeURIComponent(targetUserId)}`,
      body: { password_hash: hashPassword(String(newPassword)) },
    });
    await this._audit(actorId, 'admin.password_reset', 'profile', targetUserId, `${me.displayName} reset a member password`);
    return { ok: true, userId: targetUserId };
  }

  async getFullExportData(actorId) {
    const me = await this.getUserById(actorId);
    if (!me || me.role !== 'admin') throw Object.assign(new Error('Admin privileges required.'), { status: 403 });
    return this._loadNormalizedState();
  }
}

let cachedStore = null;

export function getStore() {
  if (cachedStore) return cachedStore;
  if (isSupabaseConfigured()) {
    cachedStore = new SupabaseStore();
  } else {
    const persistPath = process.env.VERCEL ? null : path.resolve(process.cwd(), 'data', 'sandbox-state-v3.json');
    cachedStore = new SandboxStore({ persistPath });
  }
  return cachedStore;
}
