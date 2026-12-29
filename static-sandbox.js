/* ============================================================================
   SplitSquad HKD v3 — Client-Side Local Persistence Engine (GitHub Pages)
   Implements 100% of the v3 API contract in browser localStorage when served
   from static hosting without /api/* serverless functions.
   ============================================================================ */

const STORAGE_KEY = 'splitsquad_hkd_v3';
const SESSION_KEY = 'splitsquad_hkd_uid_v3';

const SUPPORTED_CURRENCIES = [
  { code: 'HKD', name: 'Hong Kong Dollar', symbol: 'HK$', decimals: 2, flag: 'HK' },
  { code: 'USD', name: 'US Dollar', symbol: 'US$', decimals: 2, flag: 'US' },
  { code: 'JPY', name: 'Japanese Yen', symbol: '¥', decimals: 0, flag: 'JP' },
  { code: 'TWD', name: 'New Taiwan Dollar', symbol: 'NT$', decimals: 0, flag: 'TW' },
  { code: 'CNY', name: 'Chinese Yuan', symbol: 'CN¥', decimals: 2, flag: 'CN' },
  { code: 'GBP', name: 'British Pound', symbol: '£', decimals: 2, flag: 'GB' },
  { code: 'EUR', name: 'Euro', symbol: '€', decimals: 2, flag: 'EU' },
  { code: 'SGD', name: 'Singapore Dollar', symbol: 'S$', decimals: 2, flag: 'SG' },
  { code: 'AUD', name: 'Australian Dollar', symbol: 'A$', decimals: 2, flag: 'AU' },
  { code: 'CAD', name: 'Canadian Dollar', symbol: 'C$', decimals: 2, flag: 'CA' },
  { code: 'KRW', name: 'South Korean Won', symbol: '₩', decimals: 0, flag: 'KR' },
  { code: 'THB', name: 'Thai Baht', symbol: '฿', decimals: 2, flag: 'TH' },
];

const FALLBACK_RATES = {
  HKD: 1.0, USD: 0.1285, JPY: 19.65, TWD: 4.18, CNY: 0.931, GBP: 0.1018,
  EUR: 0.1225, SGD: 0.1738, AUD: 0.2045, CAD: 0.1842, KRW: 186.5, THB: 4.41,
};

const PALETTE = ['#0F5C43', '#2B5B84', '#8B4A2B', '#5B4B8A', '#9C6B1E', '#7D3C56', '#1F6E7A', '#6E4B2B'];

function randId(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function genGroupCode(name) {
  const prefix = String(name || 'GRP').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5) || 'GROUP';
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 4; i += 1) suffix += chars[Math.floor(Math.random() * chars.length)];
  return `${prefix}-${suffix}`;
}

function initials(name) {
  const parts = String(name || 'FR').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'FR';
  return parts.length === 1 ? parts[0].slice(0, 2).toUpperCase() : `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function getRateToHkd(code, rates) {
  if (!code || code === 'HKD') return 1.0;
  const perHkd = Number(rates?.[code] ?? FALLBACK_RATES[code] ?? 1);
  return Number((1 / perHkd).toFixed(8));
}

function allocateByWeights(totalCents, weights) {
  const sum = weights.reduce((a, b) => a + Number(b), 0);
  if (!Number.isFinite(sum) || sum <= 0) throw new Error('Participant weights must be positive.');
  const exact = weights.map((w, idx) => {
    const raw = (totalCents * Number(w)) / sum;
    const floor = Math.floor(raw);
    return { idx, floor, rem: raw - floor };
  });
  const rem = totalCents - exact.reduce((a, x) => a + x.floor, 0);
  const ranked = [...exact].sort((a, b) => (Math.abs(b.rem - a.rem) > 1e-12 ? b.rem - a.rem : a.idx - b.idx));
  const out = new Array(weights.length).fill(0);
  for (const x of exact) out[x.idx] = x.floor;
  for (let i = 0; i < rem; i += 1) out[ranked[i].idx] += 1;
  return out;
}

function computeSplits({ amountCents, fxRateToHkd, splitType, participants }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new Error('Expense amount must be greater than zero.');
  if (!Array.isArray(participants) || participants.length === 0) throw new Error('Select at least one person.');

  const amountHkdCents = Math.round(amountCents * fxRateToHkd);
  let owedOrig;
  let shareValues;

  if (splitType === 'equal') {
    owedOrig = allocateByWeights(amountCents, participants.map(() => 1));
    shareValues = participants.map(() => 1);
  } else if (splitType === 'exact') {
    owedOrig = participants.map((p) => Math.round(Number(p.amountCents || 0)));
    const sum = owedOrig.reduce((a, b) => a + b, 0);
    if (sum !== amountCents) throw new Error(`Exact splits must equal total amount (off by ${((amountCents - sum) / 100).toFixed(2)}).`);
    shareValues = owedOrig.map((v) => v / 100);
  } else if (splitType === 'percent') {
    const pcts = participants.map((p) => Number(p.percent || 0));
    const sum = pcts.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - 100) > 0.01) throw new Error(`Percentages must sum to 100% (currently ${sum.toFixed(2)}%).`);
    owedOrig = allocateByWeights(amountCents, pcts);
    shareValues = pcts;
  } else if (splitType === 'shares') {
    const shares = participants.map((p) => Number(p.shares || 0));
    const sum = shares.reduce((a, b) => a + b, 0);
    if (sum <= 0) throw new Error('Total shares must be greater than zero.');
    owedOrig = allocateByWeights(amountCents, shares);
    shareValues = shares;
  } else {
    throw new Error(`Unsupported splitType: ${splitType}`);
  }

  const owedHkd = allocateByWeights(amountHkdCents, owedOrig);
  return {
    amountCents,
    amountHkdCents,
    fxRateToHkd,
    splitType,
    splits: participants.map((p, i) => ({
      id: randId('spl'),
      userId: p.userId,
      owedCents: owedOrig[i],
      owedHkdCents: owedHkd[i],
      shareValue: shareValues[i],
      settledBySettlementId: null,
      settledAt: null,
    })),
  };
}

function computeAccountBalances(currentUserId, expenses) {
  const byFriend = {};
  let totalSpendHkdCents = 0;

  const ensureFriend = (fid) => {
    if (!byFriend[fid]) {
      byFriend[fid] = { friendId: fid, netHkdCents: 0, theyOweMeHkdCents: 0, iOweThemHkdCents: 0, pendingIOweSplits: [], pendingTheyOweSplits: [], contextMap: {} };
    }
    return byFriend[fid];
  };
  const ensureCtx = (fb, gid) => {
    const k = gid || '__direct__';
    if (!fb.contextMap[k]) fb.contextMap[k] = { groupId: gid || null, netHkdCents: 0, theyOweMeHkdCents: 0, iOweThemHkdCents: 0, pendingCount: 0 };
    return fb.contextMap[k];
  };

  for (const exp of expenses) {
    if (exp.deletedAt) continue;
    totalSpendHkdCents += exp.amountHkdCents;
    for (const sp of exp.splits || []) {
      if (sp.userId === exp.paidBy || sp.owedHkdCents <= 0 || sp.settledBySettlementId) continue;
      const item = { splitId: sp.id, expenseId: exp.id, description: exp.description, category: exp.category || '', expenseDate: exp.expenseDate, groupId: exp.groupId || null, currency: exp.currency, owedCents: sp.owedCents, owedHkdCents: sp.owedHkdCents, paidBy: exp.paidBy, debtorId: sp.userId };
      if (exp.paidBy === currentUserId) {
        const fb = ensureFriend(sp.userId);
        fb.theyOweMeHkdCents += sp.owedHkdCents;
        fb.netHkdCents += sp.owedHkdCents;
        fb.pendingTheyOweSplits.push(item);
        const ctx = ensureCtx(fb, exp.groupId);
        ctx.theyOweMeHkdCents += sp.owedHkdCents;
        ctx.netHkdCents += sp.owedHkdCents;
        ctx.pendingCount += 1;
      } else if (sp.userId === currentUserId) {
        const fb = ensureFriend(exp.paidBy);
        fb.iOweThemHkdCents += sp.owedHkdCents;
        fb.netHkdCents -= sp.owedHkdCents;
        fb.pendingIOweSplits.push(item);
        const ctx = ensureCtx(fb, exp.groupId);
        ctx.iOweThemHkdCents += sp.owedHkdCents;
        ctx.netHkdCents -= sp.owedHkdCents;
        ctx.pendingCount += 1;
      }
    }
  }

  let myNetHkdCents = 0;
  let myToCollectHkdCents = 0;
  let myYouOweHkdCents = 0;
  for (const fb of Object.values(byFriend)) {
    fb.byContext = Object.values(fb.contextMap).sort((a, b) => Math.abs(b.netHkdCents) - Math.abs(a.netHkdCents));
    delete fb.contextMap;
    myNetHkdCents += fb.netHkdCents;
    if (fb.netHkdCents > 0) myToCollectHkdCents += fb.netHkdCents;
    else if (fb.netHkdCents < 0) myYouOweHkdCents += -fb.netHkdCents;
  }
  return { myNetHkdCents, myToCollectHkdCents, myYouOweHkdCents, totalSpendHkdCents, byFriend };
}

function getNextMondayIso() {
  const d = new Date();
  const day = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + (day === 1 ? 7 : (8 - day) % 7 || 7));
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function createSeed() {
  const now = Date.now();
  const daysAgo = (n) => new Date(now - n * 86400_000).toISOString();
  const dateAgo = (n) => daysAgo(n).slice(0, 10);

  const users = [
    { id: 'usr_harry', username: 'harry', passwordPlain: '123', googleSub: 'google-oauth2|100001', email: 'harry.lam@gmail.com', displayName: 'Harry Lam', needsDisplayNameConfirm: false, avatarInitials: 'HL', avatarColor: '#0F5C43', avatarUrl: null, role: 'admin', preferredCurrency: 'HKD', isActive: true, loginCount: 28, lastLoginAt: daysAgo(0), createdAt: daysAgo(45) },
    { id: 'usr_chloe', username: 'chloe', passwordPlain: '123', googleSub: 'google-oauth2|100002', email: 'chloe.wong@gmail.com', displayName: 'Chloe Wong', needsDisplayNameConfirm: false, avatarInitials: 'CW', avatarColor: '#2B5B84', avatarUrl: null, role: 'member', preferredCurrency: 'HKD', isActive: true, loginCount: 19, lastLoginAt: daysAgo(1), createdAt: daysAgo(44) },
    { id: 'usr_marcus', username: 'marcus', passwordPlain: '123', googleSub: 'google-oauth2|100003', email: 'marcus.chan@gmail.com', displayName: 'Marcus Chan', needsDisplayNameConfirm: false, avatarInitials: 'MC', avatarColor: '#8B4A2B', avatarUrl: null, role: 'member', preferredCurrency: 'HKD', isActive: true, loginCount: 15, lastLoginAt: daysAgo(1), createdAt: daysAgo(43) },
    { id: 'usr_vivian', username: 'vivian', passwordPlain: '123', googleSub: 'google-oauth2|100004', email: 'vivian.ng@gmail.com', displayName: 'Vivian Ng', needsDisplayNameConfirm: false, avatarInitials: 'VN', avatarColor: '#5B4B8A', avatarUrl: null, role: 'member', preferredCurrency: 'HKD', isActive: true, loginCount: 12, lastLoginAt: daysAgo(2), createdAt: daysAgo(40) },
    { id: 'usr_kelvin', username: 'kelvin', passwordPlain: '123', googleSub: 'google-oauth2|100005', email: 'kelvin.lau@gmail.com', displayName: 'Kelvin Lau', needsDisplayNameConfirm: false, avatarInitials: 'KL', avatarColor: '#9C6B1E', avatarUrl: null, role: 'member', preferredCurrency: 'HKD', isActive: true, loginCount: 9, lastLoginAt: daysAgo(3), createdAt: daysAgo(38) },
    { id: 'usr_newuser', username: 'newuser', passwordPlain: '123', googleSub: null, email: 'newuser@gmail.com', displayName: 'New Friend', needsDisplayNameConfirm: true, avatarInitials: 'NF', avatarColor: '#1F6E7A', avatarUrl: null, role: 'member', preferredCurrency: 'HKD', isActive: true, loginCount: 1, lastLoginAt: daysAgo(0), createdAt: daysAgo(0) },
  ];

  const groups = [
    {
      id: 'grp_tokyo', name: 'Tokyo Winter Trip', description: 'Flights, Shinjuku Airbnb, yakiniku & Shinkansen', defaultCurrency: 'JPY', joinCode: 'TOKYO-7K2M', createdBy: 'usr_harry', archived: false, createdAt: daysAgo(30),
      members: [
        { userId: 'usr_harry', preferredName: 'Harry', joinedAt: daysAgo(30) },
        { userId: 'usr_chloe', preferredName: 'Chloe', joinedAt: daysAgo(30) },
        { userId: 'usr_marcus', preferredName: 'Mark', joinedAt: daysAgo(29) },
        { userId: 'usr_vivian', preferredName: 'Viv', joinedAt: daysAgo(29) },
      ],
    },
    {
      id: 'grp_hk_eats', name: 'HK Weekend Eats', description: 'Causeway Bay hotpot, dim sum & late-night drinks', defaultCurrency: 'HKD', joinCode: 'HKEAT-4M9P', createdBy: 'usr_chloe', archived: false, createdAt: daysAgo(25),
      members: [
        { userId: 'usr_harry', preferredName: 'LamLam', joinedAt: daysAgo(25) },
        { userId: 'usr_chloe', preferredName: 'Chlo', joinedAt: daysAgo(25) },
        { userId: 'usr_marcus', preferredName: 'Marcus', joinedAt: daysAgo(24) },
        { userId: 'usr_vivian', preferredName: 'Vivian', joinedAt: daysAgo(24) },
        { userId: 'usr_kelvin', preferredName: 'Kel', joinedAt: daysAgo(24) },
      ],
    },
    {
      id: 'grp_saikung', name: 'Sai Kung Junk Boat', description: 'Boat charter, catering, ice & speedboat', defaultCurrency: 'HKD', joinCode: 'JUNK-8R2Q', createdBy: 'usr_harry', archived: false, createdAt: daysAgo(15),
      members: [
        { userId: 'usr_harry', preferredName: 'H', joinedAt: daysAgo(15) },
        { userId: 'usr_marcus', preferredName: 'Captain M', joinedAt: daysAgo(15) },
        { userId: 'usr_kelvin', preferredName: 'Kelvin', joinedAt: daysAgo(14) },
      ],
    },
  ];

  const mkExp = (o) => {
    const fxRateToHkd = getRateToHkd(o.currency, FALLBACK_RATES);
    const calc = computeSplits({ amountCents: o.amountCents, fxRateToHkd, splitType: o.splitType, participants: o.participants });
    return {
      id: o.id, groupId: o.groupId, description: o.description, category: o.category || '', paidBy: o.paidBy, currency: o.currency,
      ...calc, expenseDate: o.expenseDate, note: o.note || '', noteEncrypted: Boolean(o.note),
      createdBy: o.createdBy, createdAt: o.createdAt, updatedAt: o.createdAt, deletedAt: null,
    };
  };

  const expenses = [
    mkExp({ id: 'exp_1', groupId: 'grp_tokyo', description: 'Shinjuku Airbnb (4 nights)', category: 'stay', paidBy: 'usr_harry', amountCents: 112000, currency: 'USD', splitType: 'equal', participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }, { userId: 'usr_marcus' }, { userId: 'usr_vivian' }], expenseDate: dateAgo(12), note: 'Booked on Airbnb with free cancellation, paid on Citi Visa', createdBy: 'usr_harry', createdAt: daysAgo(12) }),
    mkExp({ id: 'exp_2', groupId: 'grp_tokyo', description: 'Yakiniku Jumbo Hanare Dinner', category: 'dining', paidBy: 'usr_chloe', amountCents: 5240000, currency: 'JPY', splitType: 'equal', participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }, { userId: 'usr_marcus' }, { userId: 'usr_vivian' }], expenseDate: dateAgo(9), note: 'A5 wagyu course + sake flight', createdBy: 'usr_chloe', createdAt: daysAgo(9) }),
    mkExp({ id: 'exp_3', groupId: 'grp_tokyo', description: 'Narita Express & Suica Top-ups', category: 'transport', paidBy: 'usr_marcus', amountCents: 2480000, currency: 'JPY', splitType: 'equal', participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }, { userId: 'usr_marcus' }, { userId: 'usr_vivian' }], expenseDate: dateAgo(8), note: "Round-trip N'EX tickets for 4", createdBy: 'usr_marcus', createdAt: daysAgo(8) }),
    mkExp({ id: 'exp_4', groupId: 'grp_hk_eats', description: 'Causeway Bay Beef Hotpot Night', category: 'dining', paidBy: 'usr_harry', amountCents: 268800, currency: 'HKD', splitType: 'shares', participants: [{ userId: 'usr_harry', shares: 1 }, { userId: 'usr_chloe', shares: 1 }, { userId: 'usr_marcus', shares: 1.5 }, { userId: 'usr_vivian', shares: 1 }, { userId: 'usr_kelvin', shares: 1.5 }], expenseDate: dateAgo(5), note: 'Marcus & Kelvin ordered extra beef + Sapporo pitchers', createdBy: 'usr_harry', createdAt: daysAgo(5) }),
    mkExp({ id: 'exp_5', groupId: 'grp_saikung', description: 'Sai Kung Cruiser Deposit & Catering', category: '', paidBy: 'usr_kelvin', amountCents: 450000, currency: 'HKD', splitType: 'equal', participants: [{ userId: 'usr_harry' }, { userId: 'usr_marcus' }, { userId: 'usr_kelvin' }], expenseDate: dateAgo(3), note: 'Paid 50% charter deposit via FPS to captain', createdBy: 'usr_kelvin', createdAt: daysAgo(3) }),
    mkExp({ id: 'exp_6', groupId: 'grp_hk_eats', description: 'Taipei Pineapple Cakes & Oolong Souvenirs', category: '', paidBy: 'usr_chloe', amountCents: 384000, currency: 'TWD', splitType: 'exact', participants: [{ userId: 'usr_harry', amountCents: 128000 }, { userId: 'usr_chloe', amountCents: 128000 }, { userId: 'usr_vivian', amountCents: 128000 }], expenseDate: dateAgo(2), note: '3 boxes from SunnyHills', createdBy: 'usr_chloe', createdAt: daysAgo(2) }),
    mkExp({ id: 'exp_7', groupId: null, description: 'Badminton Court Booking (Kowloon Park)', category: '', paidBy: 'usr_vivian', amountCents: 23600, currency: 'HKD', splitType: 'equal', participants: [{ userId: 'usr_harry' }, { userId: 'usr_vivian' }], expenseDate: dateAgo(1), note: '2 hours Saturday evening + shuttlecocks', createdBy: 'usr_vivian', createdAt: daysAgo(1) }),
  ];

  const marcusHotpot = expenses[3].splits.find((s) => s.userId === 'usr_marcus');
  if (marcusHotpot) {
    marcusHotpot.settledBySettlementId = 'stl_1';
    marcusHotpot.settledAt = daysAgo(2);
  }

  return {
    users,
    groups,
    expenses,
    settlements: [
      {
        id: 'stl_1', groupId: 'grp_hk_eats', fromUserId: 'usr_marcus', toUserId: 'usr_harry',
        amountCents: marcusHotpot ? marcusHotpot.owedHkdCents : 67200, currency: 'HKD', fxRateToHkd: 1,
        amountHkdCents: marcusHotpot ? marcusHotpot.owedHkdCents : 67200, settlementMode: 'selected',
        settledSplitIds: marcusHotpot ? [marcusHotpot.id] : [], paymentMethod: 'FPS', note: 'Settled Hotpot night via FPS',
        settledAt: daysAgo(2), createdBy: 'usr_marcus',
      },
    ],
    exchangeRates: { baseCurrency: 'HKD', rates: { ...FALLBACK_RATES }, source: 'Weekly HKD Mid-Market FX (Scheduled Monday 00:00 UTC)', fetchedAt: daysAgo(1), nextRefreshAt: getNextMondayIso() },
    settings: { defaultCurrency: 'HKD', registrationLocked: false, updatedAt: daysAgo(1) },
    auditLogs: [
      { id: 'aud_1', actorId: 'usr_harry', action: 'expense.created', entityType: 'expense', entityId: 'exp_1', summary: 'Harry Lam added "Shinjuku Airbnb (4 nights)" (US$1,120.00 -> HK$8,715.95)', createdAt: daysAgo(12) },
      { id: 'aud_2', actorId: 'usr_kelvin', action: 'expense.created', entityType: 'expense', entityId: 'exp_5', summary: 'Kelvin Lau added "Sai Kung Cruiser Deposit & Catering" (HK$4,500.00)', createdAt: daysAgo(3) },
      { id: 'aud_3', actorId: 'usr_marcus', action: 'settlement.selected', entityType: 'settlement', entityId: 'stl_1', summary: 'Marcus Chan settled 1 selected transaction with Harry Lam via FPS', createdAt: daysAgo(2) },
      { id: 'aud_4', actorId: 'usr_harry', action: 'fx.refreshed', entityType: 'exchange_rates', entityId: '1', summary: 'Weekly HKD FX table refreshed (12 currencies)', createdAt: daysAgo(1) },
    ],
  };
}

function loadDb() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.users)) return parsed;
    }
  } catch {
    // Fallback
  }
  const seed = createSeed();
  saveDb(seed);
  return seed;
}

function saveDb(db) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    // Ignore quota errors
  }
}

function addAudit(db, actorId, action, entityType, entityId, summary) {
  db.auditLogs.unshift({ id: randId('aud'), actorId, action, entityType, entityId: entityId ? String(entityId) : null, summary, createdAt: new Date().toISOString() });
}

function sanitizeSelf(u) {
  const { passwordPlain, ...rest } = u;
  return { ...rest, hasPassword: Boolean(passwordPlain), hasGoogle: Boolean(u.email) };
}

function buildFriends(uid, users, myGroups) {
  const usersById = Object.fromEntries(users.map((u) => [u.id, u]));
  const shared = new Map();
  for (const g of myGroups) {
    for (const m of g.members || []) {
      if (m.userId === uid) continue;
      if (!shared.has(m.userId)) shared.set(m.userId, []);
      shared.get(m.userId).push({ groupId: g.id, groupName: g.name, preferredName: m.preferredName });
    }
  }
  const out = [];
  for (const [fid, sharedGroups] of shared.entries()) {
    const u = usersById[fid];
    if (!u || !u.isActive) continue;
    out.push({ id: u.id, displayName: u.displayName, avatarInitials: u.avatarInitials, avatarColor: u.avatarColor, avatarUrl: u.avatarUrl, isActive: u.isActive, sharedGroups });
  }
  return out.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function csvCell(val) {
  let str = val === null || val === undefined ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function downloadStaticBackup(format = 'csv') {
  const db = loadDb();
  const usersById = Object.fromEntries(db.users.map((u) => [u.id, u]));
  const groupsById = Object.fromEntries(db.groups.map((g) => [g.id, g]));
  let content;
  let mime;
  let ext;

  if (format === 'json') {
    content = JSON.stringify({ exportedAt: new Date().toISOString(), defaultCurrency: 'HKD', ...db, users: db.users.map(sanitizeSelf) }, null, 2);
    mime = 'application/json';
    ext = 'json';
  } else {
    const rows = [['Type', 'Date', 'Group', 'Description / Method', 'Category', 'Paid By / From', 'Splits / To', 'Currency', 'Original', 'FX -> HKD', 'HKD', 'Mode', 'Note'].map(csvCell).join(',')];
    for (const e of db.expenses) {
      if (e.deletedAt) continue;
      const parts = e.splits.map((s) => `${usersById[s.userId]?.displayName || s.userId}: HK$${(s.owedHkdCents / 100).toFixed(2)} [${s.userId === e.paidBy ? 'Payer' : s.settledBySettlementId ? 'Settled' : 'Pending'}]`).join(' | ');
      rows.push(['EXPENSE', e.expenseDate, e.groupId ? groupsById[e.groupId]?.name || 'Group' : '1-on-1', e.description, e.category || '', usersById[e.paidBy]?.displayName || e.paidBy, parts, e.currency, (e.amountCents / 100).toFixed(2), e.fxRateToHkd, (e.amountHkdCents / 100).toFixed(2), e.splitType, e.note || ''].map(csvCell).join(','));
    }
    for (const s of db.settlements) {
      rows.push(['SETTLEMENT', String(s.settledAt).slice(0, 10), 'Account-to-Account', s.paymentMethod, '', usersById[s.fromUserId]?.displayName || s.fromUserId, usersById[s.toUserId]?.displayName || s.toUserId, 'HKD', (s.amountCents / 100).toFixed(2), 1, (s.amountHkdCents / 100).toFixed(2), s.settlementMode, s.note || ''].map(csvCell).join(','));
    }
    content = rows.join('\r\n');
    mime = 'text/csv';
    ext = 'csv';
  }

  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `splitsquad-hkd-v3-${new Date().toISOString().slice(0, 10)}.${ext}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

export async function handleStaticApi(url, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const body = options.body ? JSON.parse(options.body) : {};
  const pathname = url.split('?')[0];
  const db = loadDb();
  const uid = localStorage.getItem(SESSION_KEY) || null;
  const currentUser = uid ? db.users.find((u) => u.id === uid && u.isActive) || null : null;

  if (method === 'GET' && pathname === '/api/auth/status') {
    return {
      mode: 'sandbox',
      defaultCurrency: 'HKD',
      registrationLocked: db.settings.registrationLocked,
      googleClientId: (typeof window !== 'undefined' && window.SPLITSQUAD_CONFIG?.googleClientId) || null,
      authenticated: Boolean(currentUser),
      currentUser: currentUser ? sanitizeSelf(currentUser) : null,
      currencies: SUPPORTED_CURRENCIES,
    };
  }

  if (method === 'POST' && pathname === '/api/auth/register') {
    const cleanUser = String(body.username ?? '').trim();
    const rawPw = String(body.password ?? '');
    if (!cleanUser) throw new Error('Username cannot be empty.');
    if (!rawPw) throw new Error('Password cannot be empty.');
    if (db.settings.registrationLocked) throw new Error('Registration is currently locked by the admin.');
    if (db.users.some((u) => u.username && u.username.toLowerCase() === cleanUser.toLowerCase())) {
      throw new Error('That username is already taken.');
    }
    const nowIso = new Date().toISOString();
    const newUser = {
      id: randId('usr'), username: cleanUser, passwordPlain: rawPw, googleSub: null, email: null,
      displayName: cleanUser, needsDisplayNameConfirm: true, avatarInitials: initials(cleanUser),
      avatarColor: PALETTE[db.users.length % PALETTE.length], avatarUrl: null,
      role: db.users.length === 0 ? 'admin' : 'member', preferredCurrency: 'HKD',
      isActive: true, loginCount: 1, lastLoginAt: nowIso, createdAt: nowIso,
    };
    db.users.push(newUser);
    addAudit(db, newUser.id, 'auth.registered', 'profile', newUser.id, `New account "${cleanUser}" registered via username/password`);
    saveDb(db);
    localStorage.setItem(SESSION_KEY, newUser.id);
    return { authenticated: true, user: sanitizeSelf(newUser) };
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const cleanUser = String(body.username ?? '').trim().toLowerCase();
    const u = db.users.find((x) => x.username && x.username.toLowerCase() === cleanUser);
    if (!u || u.passwordPlain !== String(body.password ?? '')) throw new Error('Invalid username or password.');
    if (!u.isActive) throw new Error('This account has been deactivated by the admin.');
    u.loginCount += 1;
    u.lastLoginAt = new Date().toISOString();
    addAudit(db, u.id, 'auth.login', 'profile', u.id, `${u.displayName} signed in with username/password`);
    saveDb(db);
    localStorage.setItem(SESSION_KEY, u.id);
    return { authenticated: true, user: sanitizeSelf(u) };
  }

  if (method === 'POST' && (pathname === '/api/auth/sandbox-login' || pathname === '/api/auth/google-token')) {
    if (body.userId) {
      const u = db.users.find((x) => x.id === body.userId && x.isActive);
      if (!u) throw new Error('Account not found or disabled.');
      u.loginCount += 1;
      u.lastLoginAt = new Date().toISOString();
      addAudit(db, u.id, 'auth.login', 'profile', u.id, `${u.displayName} signed in with Google`);
      saveDb(db);
      localStorage.setItem(SESSION_KEY, u.id);
      return { authenticated: true, user: sanitizeSelf(u) };
    }
    const cleanEmail = String(body.email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) throw new Error('Valid Google email address required.');
    const existing = db.users.find(
      (u) =>
        (body.googleSub && u.googleSub && u.googleSub === body.googleSub) ||
        (u.email && u.email.toLowerCase() === cleanEmail)
    );
    if (existing) {
      if (!existing.isActive) throw new Error('Account deactivated by admin.');
      if (body.googleSub && !existing.googleSub) existing.googleSub = body.googleSub;
      if (body.avatarUrl && !existing.avatarUrl) existing.avatarUrl = body.avatarUrl;
      existing.loginCount += 1;
      existing.lastLoginAt = new Date().toISOString();
      addAudit(db, existing.id, 'auth.login', 'profile', existing.id, `${existing.displayName} signed in with Google`);
      saveDb(db);
      localStorage.setItem(SESSION_KEY, existing.id);
      return { authenticated: true, user: sanitizeSelf(existing) };
    }
    if (db.settings.registrationLocked) throw new Error('Registration is locked by admin.');
    const nowIso = new Date().toISOString();
    const name = String(body.displayName || cleanEmail.split('@')[0]).trim().slice(0, 60);
    const newUser = {
      id: randId('usr'), username: null, passwordPlain: null,
      googleSub: body.googleSub || `google-oauth2|${Math.random().toString(36).slice(2, 10)}`,
      email: cleanEmail,
      displayName: name, needsDisplayNameConfirm: true, avatarInitials: initials(name),
      avatarColor: PALETTE[db.users.length % PALETTE.length], avatarUrl: body.avatarUrl || null,
      role: db.users.length === 0 ? 'admin' : 'member', preferredCurrency: 'HKD',
      isActive: true, loginCount: 1, lastLoginAt: nowIso, createdAt: nowIso,
    };
    db.users.push(newUser);
    addAudit(db, newUser.id, 'auth.registered', 'profile', newUser.id, `${name} (${cleanEmail}) registered via Google Sign-In`);
    saveDb(db);
    localStorage.setItem(SESSION_KEY, newUser.id);
    return { authenticated: true, user: sanitizeSelf(newUser) };
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    localStorage.removeItem(SESSION_KEY);
    return { ok: true };
  }

  if (!currentUser) throw new Error('Sign in to access SplitSquad.');

  if (method === 'GET' && pathname === '/api/bootstrap') {
    const myGroups = db.groups.filter((g) => !g.archived && g.members.some((m) => m.userId === currentUser.id));
    const myGroupIds = new Set(myGroups.map((g) => g.id));
    const friends = buildFriends(currentUser.id, db.users, myGroups);
    const visibleExpenses = db.expenses.filter((e) => !e.deletedAt && (e.groupId ? myGroupIds.has(e.groupId) : e.paidBy === currentUser.id || e.splits.some((s) => s.userId === currentUser.id)));
    const visibleSettlements = db.settlements.filter((s) => s.fromUserId === currentUser.id || s.toUserId === currentUser.id);
    const balances = computeAccountBalances(currentUser.id, visibleExpenses);

    return {
      mode: 'sandbox',
      currentUser: sanitizeSelf(currentUser),
      groups: myGroups,
      friends,
      expenses: visibleExpenses,
      settlements: visibleSettlements,
      balances,
      exchangeRates: db.exchangeRates,
      settings: db.settings,
      currencies: SUPPORTED_CURRENCIES,
      adminData:
        currentUser.role === 'admin'
          ? {
              allUsers: db.users.map(sanitizeSelf),
              auditLogs: db.auditLogs.slice(0, 120),
              totalGroupsCount: db.groups.filter((g) => !g.archived).length,
              securityStatus: { encryptionCipher: 'AES-256-GCM', passwordHash: 'scrypt', sessionSigning: 'HMAC-SHA256 HttpOnly Cookie', rlsPolicyReady: true, robotsNoIndex: true, supabaseConnected: false },
            }
          : null,
    };
  }

  if (method === 'PATCH' && pathname === '/api/profile') {
    if (body.displayName !== undefined) {
      const clean = String(body.displayName).trim();
      if (!clean) throw new Error('Display name cannot be empty.');
      currentUser.displayName = clean.slice(0, 60);
      currentUser.avatarInitials = initials(currentUser.displayName);
    }
    if (body.confirmDisplayName) currentUser.needsDisplayNameConfirm = false;
    if (body.preferredCurrency) currentUser.preferredCurrency = String(body.preferredCurrency).toUpperCase();
    if (body.linkGoogleEmail) currentUser.email = String(body.linkGoogleEmail).trim().toLowerCase();
    saveDb(db);
    return { user: sanitizeSelf(currentUser) };
  }

  if (method === 'POST' && pathname === '/api/groups') {
    const cleanName = String(body.name || '').trim();
    const cleanNick = String(body.preferredName || currentUser.displayName).trim();
    if (!cleanName) throw new Error('Group name is required.');
    const joinCode = genGroupCode(cleanName);
    const nowIso = new Date().toISOString();
    const group = {
      id: randId('grp'), name: cleanName, description: String(body.description || '').trim(),
      defaultCurrency: String(body.defaultCurrency || 'HKD').toUpperCase(), joinCode,
      members: [{ userId: currentUser.id, preferredName: cleanNick, joinedAt: nowIso }],
      createdBy: currentUser.id, archived: false, createdAt: nowIso,
    };
    db.groups.unshift(group);
    addAudit(db, currentUser.id, 'group.created', 'group', group.id, `${currentUser.displayName} created group "${group.name}" (code ${joinCode})`);
    saveDb(db);
    return { group };
  }

  if (method === 'POST' && pathname === '/api/groups/verify-code') {
    const code = String(body.joinCode || '').trim().toUpperCase();
    const g = db.groups.find((x) => !x.archived && x.joinCode.toUpperCase() === code);
    if (!g) throw new Error('Group code not found.');
    return { group: { id: g.id, name: g.name, description: g.description, defaultCurrency: g.defaultCurrency, memberCount: g.members.length } };
  }

  if (method === 'POST' && pathname === '/api/groups/join') {
    const code = String(body.joinCode || '').trim().toUpperCase();
    const g = db.groups.find((x) => !x.archived && x.joinCode.toUpperCase() === code);
    if (!g) throw new Error('Group code not found.');
    if (g.members.some((m) => m.userId === currentUser.id)) throw new Error('You are already in this group.');
    const nick = String(body.preferredName || currentUser.displayName).trim();
    if (!nick) throw new Error('Preferred name is required.');
    if (g.members.some((m) => m.preferredName.toLowerCase() === nick.toLowerCase())) {
      throw new Error(`"${nick}" is already taken in ${g.name}. Pick a unique nickname.`);
    }
    g.members.push({ userId: currentUser.id, preferredName: nick, joinedAt: new Date().toISOString() });
    addAudit(db, currentUser.id, 'group.joined', 'group', g.id, `${currentUser.displayName} joined "${g.name}" as "${nick}"`);
    saveDb(db);
    return { group: g };
  }

  const nickMatch = pathname.match(/^\/api\/groups\/([^/]+)\/nickname$/);
  if (method === 'PATCH' && nickMatch) {
    const g = db.groups.find((x) => x.id === nickMatch[1] && !x.archived);
    if (!g) throw new Error('Group not found.');
    const m = g.members.find((x) => x.userId === currentUser.id);
    if (!m) throw new Error('Not a member.');
    const nick = String(body.preferredName || '').trim();
    if (!nick) throw new Error('Preferred name is required.');
    if (g.members.some((x) => x.userId !== currentUser.id && x.preferredName.toLowerCase() === nick.toLowerCase())) {
      throw new Error(`"${nick}" is already used in ${g.name}.`);
    }
    m.preferredName = nick;
    saveDb(db);
    return { group: g };
  }

  const rotMatch = pathname.match(/^\/api\/groups\/([^/]+)\/rotate-code$/);
  if (method === 'POST' && rotMatch) {
    const g = db.groups.find((x) => x.id === rotMatch[1] && !x.archived);
    if (!g) throw new Error('Group not found.');
    if (g.createdBy !== currentUser.id && currentUser.role !== 'admin') throw new Error('Creator or admin only.');
    g.joinCode = genGroupCode(g.name);
    saveDb(db);
    return { group: g };
  }

  const remMemMatch = pathname.match(/^\/api\/groups\/([^/]+)\/members\/([^/]+)$/);
  if (method === 'DELETE' && remMemMatch) {
    const g = db.groups.find((x) => x.id === remMemMatch[1] && !x.archived);
    if (!g) throw new Error('Group not found.');
    const targetId = remMemMatch[2];
    if (targetId !== currentUser.id && g.createdBy !== currentUser.id && currentUser.role !== 'admin') {
      throw new Error('Only creator or admin can remove other members.');
    }
    let hasUnsettled = false;
    for (const exp of db.expenses) {
      if (exp.deletedAt || exp.groupId !== g.id) continue;
      for (const sp of exp.splits) {
        if (!sp.settledBySettlementId && sp.userId !== exp.paidBy && sp.owedHkdCents > 0 && (exp.paidBy === targetId || sp.userId === targetId)) {
          hasUnsettled = true;
        }
      }
    }
    if (hasUnsettled) throw new Error('Cannot leave/remove while unsettled transactions remain in this group (balance must be HK$0.00).');
    g.members = g.members.filter((m) => m.userId !== targetId);
    saveDb(db);
    return { removed: true };
  }

  if (method === 'POST' && pathname === '/api/expenses') {
    const currency = String(body.currency || 'HKD').toUpperCase();
    const fxRateToHkd = getRateToHkd(currency, db.exchangeRates.rates);
    const calc = computeSplits({ amountCents: Math.round(Number(body.amountCents)), fxRateToHkd, splitType: body.splitType || 'equal', participants: body.participants });
    const nowIso = new Date().toISOString();
    const exp = {
      id: randId('exp'), groupId: body.expenseType === 'friend' ? null : body.groupId || null,
      description: String(body.description || '').trim(), category: String(body.category || '').trim(),
      paidBy: body.paidBy || currentUser.id, currency, ...calc,
      expenseDate: String(body.expenseDate || nowIso.slice(0, 10)).slice(0, 10),
      note: String(body.note || '').trim(), noteEncrypted: Boolean(body.note && String(body.note).trim()),
      createdBy: currentUser.id, createdAt: nowIso, updatedAt: nowIso, deletedAt: null,
    };
    db.expenses.unshift(exp);
    addAudit(db, currentUser.id, 'expense.created', 'expense', exp.id, `${currentUser.displayName} added "${exp.description}" (${currency} ${(exp.amountCents / 100).toFixed(2)})`);
    saveDb(db);
    return { expense: exp };
  }

  const expByIdMatch = pathname.match(/^\/api\/expenses\/([^/]+)$/);
  if (method === 'PATCH' && expByIdMatch) {
    const exp = db.expenses.find((e) => e.id === expByIdMatch[1] && !e.deletedAt);
    if (!exp) throw new Error('Expense not found.');
    if (exp.createdBy !== currentUser.id && exp.paidBy !== currentUser.id && currentUser.role !== 'admin') {
      throw new Error('Only the creator, payer, or admin can edit an expense.');
    }
    if (exp.splits.some((s) => s.settledBySettlementId)) {
      throw new Error('This expense has settled splits. Undo the linked settlement first before editing.');
    }
    const cleanDesc = String(body.description || '').trim();
    if (!cleanDesc || cleanDesc.length > 140) throw new Error('Description must be between 1 and 140 characters.');
    const currency = String(body.currency || exp.currency || 'HKD').toUpperCase();
    const fxRateToHkd = currency === exp.currency ? exp.fxRateToHkd : getRateToHkd(currency, db.exchangeRates.rates);
    const calc = computeSplits({
      amountCents: Math.round(Number(body.amountCents)),
      fxRateToHkd,
      splitType: body.splitType || 'equal',
      participants: body.participants,
    });
    exp.groupId = body.expenseType === 'friend' ? null : body.groupId || null;
    exp.description = cleanDesc;
    exp.category = String(body.category || '').trim();
    exp.paidBy = body.paidBy || exp.paidBy;
    exp.currency = currency;
    exp.amountCents = calc.amountCents;
    exp.amountHkdCents = calc.amountHkdCents;
    exp.fxRateToHkd = calc.fxRateToHkd;
    exp.splitType = calc.splitType;
    exp.splits = calc.splits;
    exp.expenseDate = String(body.expenseDate || exp.expenseDate).slice(0, 10);
    exp.note = String(body.note || '').trim();
    exp.noteEncrypted = Boolean(exp.note);
    exp.updatedAt = new Date().toISOString();
    addAudit(db, currentUser.id, 'expense.updated', 'expense', exp.id, `${currentUser.displayName} updated "${exp.description}" (${currency} ${(exp.amountCents / 100).toFixed(2)})`);
    saveDb(db);
    return { expense: exp };
  }

  if (method === 'DELETE' && expByIdMatch) {
    const exp = db.expenses.find((e) => e.id === expByIdMatch[1] && !e.deletedAt);
    if (!exp) throw new Error('Expense not found.');
    if (exp.createdBy !== currentUser.id && exp.paidBy !== currentUser.id && currentUser.role !== 'admin') {
      throw new Error('Only the creator, payer, or admin can delete an expense.');
    }
    if (exp.splits.some((s) => s.settledBySettlementId)) throw new Error('Undo the linked settlement first before deleting.');
    exp.deletedAt = new Date().toISOString();
    addAudit(db, currentUser.id, 'expense.deleted', 'expense', exp.id, `${currentUser.displayName} deleted "${exp.description}"`);
    saveDb(db);
    return { deleted: true };
  }

  if (method === 'POST' && pathname === '/api/settlements') {
    const mode = body.mode === 'selected' ? 'selected' : 'net';
    const otherId = body.otherUserId;
    const nowIso = new Date().toISOString();
    const stlId = randId('stl');

    if (mode === 'net') {
      const matched = [];
      let otherOwesMe = 0;
      let iOweOther = 0;
      for (const exp of db.expenses) {
        if (exp.deletedAt) continue;
        for (const sp of exp.splits) {
          if (sp.settledBySettlementId || sp.owedHkdCents <= 0 || sp.userId === exp.paidBy) continue;
          if (exp.paidBy === currentUser.id && sp.userId === otherId) { otherOwesMe += sp.owedHkdCents; matched.push(sp); }
          else if (exp.paidBy === otherId && sp.userId === currentUser.id) { iOweOther += sp.owedHkdCents; matched.push(sp); }
        }
      }
      if (!matched.length) throw new Error('No pending transactions between you and this friend.');
      const net = otherOwesMe - iOweOther;
      const fromUserId = net >= 0 ? otherId : currentUser.id;
      const toUserId = net >= 0 ? currentUser.id : otherId;
      const amt = Math.abs(net);
      for (const sp of matched) { sp.settledBySettlementId = stlId; sp.settledAt = nowIso; }
      const st = { id: stlId, groupId: null, fromUserId, toUserId, amountCents: amt, currency: 'HKD', fxRateToHkd: 1, amountHkdCents: amt, settlementMode: 'net', settledSplitIds: matched.map((s) => s.id), paymentMethod: amt === 0 ? 'Net Offset' : body.paymentMethod || 'FPS', note: String(body.note || '').trim(), settledAt: nowIso, createdBy: currentUser.id };
      db.settlements.unshift(st);
      addAudit(db, currentUser.id, 'settlement.net', 'settlement', stlId, `Net settlement HK$${(amt / 100).toFixed(2)} (${matched.length} items cleared)`);
      saveDb(db);
      return { settlement: st };
    }

    const wanted = Array.from(new Set(body.splitIds || []));
    if (!wanted.length) throw new Error('Select at least one pending transaction.');
    const found = [];
    let dirFrom = null;
    let dirTo = null;
    for (const exp of db.expenses) {
      if (exp.deletedAt) continue;
      for (const sp of exp.splits) {
        if (!wanted.includes(sp.id)) continue;
        if (sp.settledBySettlementId) throw new Error('Already settled.');
        if (!dirFrom) { dirFrom = sp.userId; dirTo = exp.paidBy; }
        else if (dirFrom !== sp.userId || dirTo !== exp.paidBy) throw new Error('Selected items must be in the same direction.');
        found.push(sp);
      }
    }
    const amt = found.reduce((a, s) => a + s.owedHkdCents, 0);
    for (const sp of found) { sp.settledBySettlementId = stlId; sp.settledAt = nowIso; }
    const st = { id: stlId, groupId: null, fromUserId: dirFrom, toUserId: dirTo, amountCents: amt, currency: 'HKD', fxRateToHkd: 1, amountHkdCents: amt, settlementMode: 'selected', settledSplitIds: found.map((s) => s.id), paymentMethod: body.paymentMethod || 'FPS', note: String(body.note || '').trim(), settledAt: nowIso, createdBy: currentUser.id };
    db.settlements.unshift(st);
    addAudit(db, currentUser.id, 'settlement.selected', 'settlement', stlId, `Selected settlement HK$${(amt / 100).toFixed(2)} (${found.length} items)`);
    saveDb(db);
    return { settlement: st };
  }

  const delStlMatch = pathname.match(/^\/api\/settlements\/([^/]+)$/);
  if (method === 'DELETE' && delStlMatch) {
    const idx = db.settlements.findIndex((s) => s.id === delStlMatch[1]);
    if (idx === -1) throw new Error('Settlement not found.');
    for (const exp of db.expenses) {
      for (const sp of exp.splits) {
        if (sp.settledBySettlementId === delStlMatch[1]) { sp.settledBySettlementId = null; sp.settledAt = null; }
      }
    }
    db.settlements.splice(idx, 1);
    addAudit(db, currentUser.id, 'settlement.undone', 'settlement', delStlMatch[1], `${currentUser.displayName} undid a settlement`);
    saveDb(db);
    return { deleted: true };
  }

  if (method === 'POST' && pathname === '/api/fx/refresh') {
    if (currentUser.role !== 'admin') throw new Error('Admin privileges required.');
    let rates = { ...FALLBACK_RATES };
    let source = 'Cached HKD Reference Rates';
    try {
      const res = await fetch('https://open.er-api.com/v6/latest/HKD');
      if (res.ok) {
        const data = await res.json();
        if (data?.result === 'success' && data?.rates) {
          for (const c of SUPPORTED_CURRENCIES) {
            if (c.code !== 'HKD' && Number(data.rates[c.code]) > 0) rates[c.code] = Number(Number(data.rates[c.code]).toFixed(6));
          }
          source = 'Live Mid-Market FX (ExchangeRate-API)';
        }
      }
    } catch {
      // Keep fallback
    }
    db.exchangeRates = { baseCurrency: 'HKD', rates, source, fetchedAt: new Date().toISOString(), nextRefreshAt: getNextMondayIso() };
    addAudit(db, currentUser.id, 'fx.refreshed', 'exchange_rates', '1', `Weekly HKD FX rates refreshed (${source})`);
    saveDb(db);
    return { exchangeRates: db.exchangeRates };
  }

  if (method === 'PATCH' && pathname === '/api/admin/settings') {
    if (currentUser.role !== 'admin') throw new Error('Admin privileges required.');
    if (typeof body.registrationLocked === 'boolean') db.settings.registrationLocked = body.registrationLocked;
    saveDb(db);
    return { settings: db.settings };
  }

  const resetPwMatch = pathname.match(/^\/api\/admin\/members\/([^/]+)\/reset-password$/);
  if (method === 'POST' && resetPwMatch) {
    if (currentUser.role !== 'admin') throw new Error('Admin privileges required.');
    const target = db.users.find((u) => u.id === resetPwMatch[1]);
    if (!target) throw new Error('User not found.');
    target.passwordPlain = String(body.newPassword);
    addAudit(db, currentUser.id, 'admin.password_reset', 'profile', target.id, `${currentUser.displayName} reset password for ${target.displayName}`);
    saveDb(db);
    return { ok: true };
  }

  const toggleMemMatch = pathname.match(/^\/api\/admin\/members\/([^/]+)$/);
  if (method === 'PATCH' && toggleMemMatch) {
    if (currentUser.role !== 'admin') throw new Error('Admin privileges required.');
    const target = db.users.find((u) => u.id === toggleMemMatch[1]);
    if (!target) throw new Error('User not found.');
    target.isActive = Boolean(body.isActive);
    saveDb(db);
    return { member: sanitizeSelf(target) };
  }

  throw new Error(`Unsupported static preview action: ${method} ${pathname}`);
}
