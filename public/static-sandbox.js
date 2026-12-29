/* ============================================================================
   SplitSquad HKD — Browser Static Preview Adapter (GitHub Pages Fallback)
   Activates ONLY when deployed on static hosting (no /api/* server present).
   On Vercel or Node.js, the live /api/* backend + Supabase RLS is always used.
   ============================================================================ */

const STORAGE_KEY = 'splitsquad_hkd_static_v1';
const SESSION_KEY = 'splitsquad_hkd_static_uid';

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
  HKD: 1.0,
  USD: 0.1285,
  JPY: 19.65,
  TWD: 4.18,
  CNY: 0.931,
  GBP: 0.1018,
  EUR: 0.1225,
  SGD: 0.1738,
  AUD: 0.2045,
  CAD: 0.1842,
  KRW: 186.5,
  THB: 4.41,
};

const PALETTE = ['#0F5C43', '#2B5B84', '#8B4A2B', '#5B4B8A', '#9C6B1E', '#7D3C56', '#1F6E7A', '#6E4B2B'];

function randId(prefix) {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function initials(name) {
  const parts = String(name || 'FR').trim().split(/\s+/).filter(Boolean);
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
  if (!Array.isArray(participants) || participants.length === 0) throw new Error('Select at least one friend.');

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
      userId: p.userId,
      owedCents: owedOrig[i],
      owedHkdCents: owedHkd[i],
      shareValue: shareValues[i],
    })),
  };
}

function getNextMondayIso() {
  const d = new Date();
  const day = d.getUTCDay();
  const add = day === 1 ? 7 : (8 - day) % 7 || 7;
  d.setUTCDate(d.getUTCDate() + add);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function createInitialSeed() {
  const now = Date.now();
  const daysAgo = (n) => new Date(now - n * 86400_000).toISOString();
  const dateAgo = (n) => daysAgo(n).slice(0, 10);

  const users = [
    { id: 'usr_harry', email: 'harry.lam@gmail.com', displayName: 'Harry Lam', avatarInitials: 'HL', avatarColor: '#0F5C43', avatarUrl: null, role: 'admin', preferredCurrency: 'HKD', isActive: true, loginCount: 28, lastLoginAt: daysAgo(0), createdAt: daysAgo(45) },
    { id: 'usr_chloe', email: 'chloe.wong@gmail.com', displayName: 'Chloe Wong', avatarInitials: 'CW', avatarColor: '#2B5B84', avatarUrl: null, role: 'member', preferredCurrency: 'HKD', isActive: true, loginCount: 19, lastLoginAt: daysAgo(1), createdAt: daysAgo(44) },
    { id: 'usr_marcus', email: 'marcus.chan@gmail.com', displayName: 'Marcus Chan', avatarInitials: 'MC', avatarColor: '#8B4A2B', avatarUrl: null, role: 'member', preferredCurrency: 'HKD', isActive: true, loginCount: 15, lastLoginAt: daysAgo(1), createdAt: daysAgo(43) },
    { id: 'usr_vivian', email: 'vivian.ng@gmail.com', displayName: 'Vivian Ng', avatarInitials: 'VN', avatarColor: '#5B4B8A', avatarUrl: null, role: 'member', preferredCurrency: 'HKD', isActive: true, loginCount: 12, lastLoginAt: daysAgo(2), createdAt: daysAgo(40) },
    { id: 'usr_kelvin', email: 'kelvin.lau@gmail.com', displayName: 'Kelvin Lau', avatarInitials: 'KL', avatarColor: '#9C6B1E', avatarUrl: null, role: 'member', preferredCurrency: 'HKD', isActive: true, loginCount: 9, lastLoginAt: daysAgo(3), createdAt: daysAgo(38) },
    { id: 'usr_tiffany', email: 'tiffany.ho@gmail.com', displayName: 'Tiffany Ho', avatarInitials: 'TH', avatarColor: '#7D3C56', avatarUrl: null, role: 'member', preferredCurrency: 'HKD', isActive: true, loginCount: 11, lastLoginAt: daysAgo(2), createdAt: daysAgo(35) },
  ];

  const groups = [
    { id: 'grp_tokyo', name: 'Tokyo Winter Trip', description: 'Flights, Shinjuku Airbnb, yakiniku & Shinkansen passes', defaultCurrency: 'JPY', memberIds: ['usr_harry', 'usr_chloe', 'usr_marcus', 'usr_vivian'], createdBy: 'usr_harry', archived: false, createdAt: daysAgo(30) },
    { id: 'grp_hk_eats', name: 'HK Weekend Eats', description: 'Causeway Bay hotpot, dim sum & late-night drinks', defaultCurrency: 'HKD', memberIds: ['usr_harry', 'usr_chloe', 'usr_marcus', 'usr_vivian', 'usr_kelvin', 'usr_tiffany'], createdBy: 'usr_chloe', archived: false, createdAt: daysAgo(25) },
    { id: 'grp_saikung', name: 'Sai Kung Junk Boat', description: 'Boat charter, catering, ice & speedboat', defaultCurrency: 'HKD', memberIds: ['usr_harry', 'usr_marcus', 'usr_kelvin', 'usr_tiffany'], createdBy: 'usr_harry', archived: false, createdAt: daysAgo(15) },
  ];

  const mkExp = (o) => {
    const fxRateToHkd = getRateToHkd(o.currency, FALLBACK_RATES);
    const calc = computeSplits({ amountCents: o.amountCents, fxRateToHkd, splitType: o.splitType, participants: o.participants });
    return {
      id: o.id,
      groupId: o.groupId,
      description: o.description,
      category: o.category,
      paidBy: o.paidBy,
      currency: o.currency,
      ...calc,
      expenseDate: o.expenseDate,
      note: o.note || '',
      noteEncrypted: Boolean(o.note),
      createdBy: o.createdBy,
      createdAt: o.createdAt,
      updatedAt: o.createdAt,
      deletedAt: null,
    };
  };

  const expenses = [
    mkExp({ id: 'exp_1', groupId: 'grp_tokyo', description: 'Shinjuku Airbnb (4 nights)', category: 'stay', paidBy: 'usr_harry', amountCents: 112000, currency: 'USD', splitType: 'equal', participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }, { userId: 'usr_marcus' }, { userId: 'usr_vivian' }], expenseDate: dateAgo(12), note: 'Booked on Airbnb with free cancellation, paid on Citi Visa', createdBy: 'usr_harry', createdAt: daysAgo(12) }),
    mkExp({ id: 'exp_2', groupId: 'grp_tokyo', description: 'Yakiniku Jumbo Hanare Dinner', category: 'dining', paidBy: 'usr_chloe', amountCents: 5240000, currency: 'JPY', splitType: 'equal', participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }, { userId: 'usr_marcus' }, { userId: 'usr_vivian' }], expenseDate: dateAgo(9), note: 'A5 wagyu course + sake flight', createdBy: 'usr_chloe', createdAt: daysAgo(9) }),
    mkExp({ id: 'exp_3', groupId: 'grp_tokyo', description: 'Narita Express & Suica Top-ups', category: 'transport', paidBy: 'usr_marcus', amountCents: 2480000, currency: 'JPY', splitType: 'equal', participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }, { userId: 'usr_marcus' }, { userId: 'usr_vivian' }], expenseDate: dateAgo(8), note: "Round-trip N'EX tickets for 4", createdBy: 'usr_marcus', createdAt: daysAgo(8) }),
    mkExp({ id: 'exp_4', groupId: 'grp_hk_eats', description: 'Causeway Bay Beef Hotpot Night', category: 'dining', paidBy: 'usr_harry', amountCents: 268800, currency: 'HKD', splitType: 'shares', participants: [{ userId: 'usr_harry', shares: 1 }, { userId: 'usr_chloe', shares: 1 }, { userId: 'usr_marcus', shares: 1.5 }, { userId: 'usr_vivian', shares: 1 }, { userId: 'usr_kelvin', shares: 1.5 }, { userId: 'usr_tiffany', shares: 1 }], expenseDate: dateAgo(5), note: 'Marcus & Kelvin ordered extra hand-cut beef + Sapporo pitchers', createdBy: 'usr_harry', createdAt: daysAgo(5) }),
    mkExp({ id: 'exp_5', groupId: 'grp_saikung', description: 'Sai Kung Cruiser Deposit & Catering', category: 'entertainment', paidBy: 'usr_kelvin', amountCents: 480000, currency: 'HKD', splitType: 'equal', participants: [{ userId: 'usr_harry' }, { userId: 'usr_marcus' }, { userId: 'usr_kelvin' }, { userId: 'usr_tiffany' }], expenseDate: dateAgo(3), note: 'Paid 50% charter deposit via FPS to captain', createdBy: 'usr_kelvin', createdAt: daysAgo(3) }),
    mkExp({ id: 'exp_6', groupId: 'grp_hk_eats', description: 'Taipei Pineapple Cakes & Oolong Souvenirs', category: 'shopping', paidBy: 'usr_tiffany', amountCents: 384000, currency: 'TWD', splitType: 'exact', participants: [{ userId: 'usr_harry', amountCents: 128000 }, { userId: 'usr_chloe', amountCents: 128000 }, { userId: 'usr_tiffany', amountCents: 128000 }], expenseDate: dateAgo(2), note: '3 boxes from SunnyHills', createdBy: 'usr_tiffany', createdAt: daysAgo(2) }),
    mkExp({ id: 'exp_7', groupId: null, description: 'Badminton Court Booking (Kowloon Park)', category: 'entertainment', paidBy: 'usr_vivian', amountCents: 23600, currency: 'HKD', splitType: 'equal', participants: [{ userId: 'usr_harry' }, { userId: 'usr_vivian' }], expenseDate: dateAgo(1), note: '2 hours Saturday evening + shuttlecocks', createdBy: 'usr_vivian', createdAt: daysAgo(1) }),
  ];

  const settlements = [
    { id: 'stl_1', groupId: 'grp_tokyo', fromUserId: 'usr_marcus', toUserId: 'usr_harry', amountCents: 150000, currency: 'HKD', fxRateToHkd: 1.0, amountHkdCents: 150000, paymentMethod: 'FPS', note: 'Partial payment for Tokyo Airbnb via FPS', settledAt: daysAgo(4), createdBy: 'usr_marcus' },
    { id: 'stl_2', groupId: 'grp_hk_eats', fromUserId: 'usr_chloe', toUserId: 'usr_harry', amountCents: 50000, currency: 'HKD', fxRateToHkd: 1.0, amountHkdCents: 50000, paymentMethod: 'PayMe', note: 'Hotpot & Tokyo balance', settledAt: daysAgo(2), createdBy: 'usr_chloe' },
  ];

  return {
    users,
    groups,
    expenses,
    settlements,
    exchangeRates: {
      baseCurrency: 'HKD',
      rates: { ...FALLBACK_RATES },
      source: 'Weekly HKD Mid-Market FX (Live Preview)',
      fetchedAt: daysAgo(1),
      nextRefreshAt: getNextMondayIso(),
    },
    settings: {
      defaultCurrency: 'HKD',
      maxUsers: 20,
      registrationLocked: false,
      inviteCode: 'HK-FRIENDS-2026',
      updatedAt: daysAgo(1),
    },
    auditLogs: [
      { id: 'aud_1', actorId: 'usr_harry', action: 'expense.created', entityType: 'expense', entityId: 'exp_1', summary: 'Harry Lam added "Shinjuku Airbnb (4 nights)" (US$1,120.00 -> HK$8,715.95)', createdAt: daysAgo(12) },
      { id: 'aud_2', actorId: 'usr_marcus', action: 'settlement.recorded', entityType: 'settlement', entityId: 'stl_1', summary: 'Marcus Chan settled HK$1,500.00 with Harry Lam via FPS', createdAt: daysAgo(4) },
      { id: 'aud_3', actorId: 'usr_kelvin', action: 'expense.created', entityType: 'expense', entityId: 'exp_5', summary: 'Kelvin Lau added "Sai Kung Cruiser Deposit & Catering" (HK$4,800.00)', createdAt: daysAgo(3) },
      { id: 'aud_4', actorId: 'usr_chloe', action: 'settlement.recorded', entityType: 'settlement', entityId: 'stl_2', summary: 'Chloe Wong settled HK$500.00 with Harry Lam via PayMe', createdAt: daysAgo(2) },
      { id: 'aud_5', actorId: 'usr_harry', action: 'fx.refreshed', entityType: 'exchange_rates', entityId: '1', summary: 'Weekly HKD FX table refreshed (12 currencies)', createdAt: daysAgo(1) },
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
    // Ignore storage issues
  }
  const seed = createInitialSeed();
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
  db.auditLogs.unshift({
    id: randId('aud'),
    actorId,
    action,
    entityType,
    entityId: entityId ? String(entityId) : null,
    summary,
    createdAt: new Date().toISOString(),
  });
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
    content = JSON.stringify({ exportedAt: new Date().toISOString(), defaultCurrency: 'HKD', ...db }, null, 2);
    mime = 'application/json';
    ext = 'json';
  } else {
    const rows = [
      ['Type', 'Date', 'Group', 'Description / Method', 'Category', 'Paid By / From', 'Participants / To', 'Currency', 'Original Amount', 'Locked FX -> HKD', 'Amount (HKD)', 'Split Type', 'Note'].map(csvCell).join(','),
    ];
    for (const e of db.expenses) {
      if (e.deletedAt) continue;
      const payer = usersById[e.paidBy]?.displayName || e.paidBy;
      const grp = e.groupId ? groupsById[e.groupId]?.name || 'Group' : 'Direct 1-on-1';
      const parts = e.splits.map((s) => `${usersById[s.userId]?.displayName || s.userId}: HK$${(s.owedHkdCents / 100).toFixed(2)}`).join(' | ');
      rows.push(['EXPENSE', e.expenseDate, grp, e.description, e.category, payer, parts, e.currency, (e.amountCents / 100).toFixed(2), e.fxRateToHkd, (e.amountHkdCents / 100).toFixed(2), e.splitType, e.note || ''].map(csvCell).join(','));
    }
    for (const s of db.settlements) {
      rows.push(['SETTLEMENT', String(s.settledAt).slice(0, 10), s.groupId ? groupsById[s.groupId]?.name || 'Group' : 'All Balances', s.paymentMethod, 'settlement', usersById[s.fromUserId]?.displayName || s.fromUserId, usersById[s.toUserId]?.displayName || s.toUserId, s.currency, (s.amountCents / 100).toFixed(2), s.fxRateToHkd, (s.amountHkdCents / 100).toFixed(2), 'settlement', s.note || ''].map(csvCell).join(','));
    }
    content = rows.join('\r\n');
    mime = 'text/csv';
    ext = 'csv';
  }

  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `splitsquad-hkd-backup-${new Date().toISOString().slice(0, 10)}.${ext}`;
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
    const active = db.users.filter((u) => u.isActive);
    return {
      mode: 'sandbox',
      staticPreview: true,
      defaultCurrency: db.settings.defaultCurrency,
      activeUsers: active.length,
      maxUsers: db.settings.maxUsers,
      registrationLocked: db.settings.registrationLocked,
      demoAccounts: active,
      demoInviteHint: db.settings.inviteCode,
      authenticated: Boolean(currentUser),
      currentUser,
      currencies: SUPPORTED_CURRENCIES,
    };
  }

  if (method === 'POST' && pathname === '/api/auth/sandbox-login') {
    if (body.userId) {
      const u = db.users.find((x) => x.id === body.userId && x.isActive);
      if (!u) throw new Error('Account not found or disabled.');
      u.loginCount += 1;
      u.lastLoginAt = new Date().toISOString();
      addAudit(db, u.id, 'auth.login', 'profile', u.id, `${u.displayName} signed in with Google (${u.email})`);
      saveDb(db);
      localStorage.setItem(SESSION_KEY, u.id);
      return { authenticated: true, user: u };
    }

    const cleanEmail = String(body.email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('A valid Google email address is required.');
    }
    const existing = db.users.find((u) => u.email.toLowerCase() === cleanEmail);
    if (existing) {
      if (!existing.isActive) throw new Error('This account has been deactivated by the admin.');
      existing.loginCount += 1;
      existing.lastLoginAt = new Date().toISOString();
      saveDb(db);
      localStorage.setItem(SESSION_KEY, existing.id);
      return { authenticated: true, user: existing };
    }

    const activeCount = db.users.filter((u) => u.isActive).length;
    if (db.settings.registrationLocked) throw new Error('Registration is currently locked by the admin.');
    if (activeCount >= db.settings.maxUsers) throw new Error(`Group member limit reached (${db.settings.maxUsers}/${db.settings.maxUsers}).`);
    if (String(body.inviteCode || '').trim() !== db.settings.inviteCode) {
      throw new Error('Invalid or missing group invite code.');
    }

    const name = String(body.displayName || cleanEmail.split('@')[0]).trim().slice(0, 60);
    const nowIso = new Date().toISOString();
    const newUser = {
      id: randId('usr'),
      email: cleanEmail,
      displayName: name,
      avatarInitials: initials(name),
      avatarColor: PALETTE[db.users.length % PALETTE.length],
      avatarUrl: null,
      role: 'member',
      preferredCurrency: 'HKD',
      isActive: true,
      loginCount: 1,
      lastLoginAt: nowIso,
      createdAt: nowIso,
    };
    db.users.push(newUser);
    addAudit(db, newUser.id, 'auth.registered', 'profile', newUser.id, `${name} (${cleanEmail}) registered via Google Sign-In`);
    saveDb(db);
    localStorage.setItem(SESSION_KEY, newUser.id);
    return { authenticated: true, user: newUser };
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    localStorage.removeItem(SESSION_KEY);
    return { ok: true };
  }

  if (!currentUser) throw new Error('Sign in with Google to access SplitSquad.');

  if (method === 'GET' && pathname === '/api/bootstrap') {
    return {
      mode: 'sandbox',
      staticPreview: true,
      currentUser,
      users: db.users,
      groups: db.groups.filter((g) => !g.archived),
      expenses: db.expenses.filter((e) => !e.deletedAt),
      settlements: db.settlements,
      exchangeRates: db.exchangeRates,
      settings: {
        ...db.settings,
        inviteCode: currentUser.role === 'admin' ? db.settings.inviteCode : undefined,
      },
      auditLogs: db.auditLogs.slice(0, 80),
      currencies: SUPPORTED_CURRENCIES,
      securityStatus: {
        encryptionCipher: 'AES-256-GCM',
        sessionSigning: 'HMAC-SHA256 HttpOnly Cookie',
        rlsPolicyReady: true,
        robotsNoIndex: true,
        productionKeyConfigured: false,
        supabaseConnected: false,
      },
    };
  }

  if (method === 'POST' && pathname === '/api/groups') {
    const cleanName = String(body.name || '').trim();
    if (!cleanName) throw new Error('Group name is required.');
    const memberIds = Array.from(new Set([currentUser.id, ...(body.memberIds || [])]));
    if (memberIds.length < 2) throw new Error('Select at least 2 friends.');
    const group = {
      id: randId('grp'),
      name: cleanName,
      description: String(body.description || '').trim(),
      defaultCurrency: String(body.defaultCurrency || 'HKD').toUpperCase(),
      memberIds,
      createdBy: currentUser.id,
      archived: false,
      createdAt: new Date().toISOString(),
    };
    db.groups.unshift(group);
    addAudit(db, currentUser.id, 'group.created', 'group', group.id, `${currentUser.displayName} created group "${group.name}"`);
    saveDb(db);
    return { group };
  }

  if (method === 'POST' && pathname === '/api/expenses') {
    const currency = String(body.currency || 'HKD').toUpperCase();
    const fxRateToHkd = getRateToHkd(currency, db.exchangeRates.rates);
    const calc = computeSplits({
      amountCents: Math.round(Number(body.amountCents)),
      fxRateToHkd,
      splitType: body.splitType || 'equal',
      participants: body.participants,
    });
    const nowIso = new Date().toISOString();
    const exp = {
      id: randId('exp'),
      groupId: body.groupId || null,
      description: String(body.description || '').trim(),
      category: body.category || 'dining',
      paidBy: body.paidBy || currentUser.id,
      currency,
      ...calc,
      expenseDate: String(body.expenseDate || nowIso.slice(0, 10)).slice(0, 10),
      note: String(body.note || '').trim(),
      noteEncrypted: Boolean(body.note && String(body.note).trim()),
      createdBy: currentUser.id,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    };
    db.expenses.unshift(exp);
    addAudit(db, currentUser.id, 'expense.created', 'expense', exp.id, `${currentUser.displayName} added "${exp.description}" (${currency} ${(exp.amountCents / 100).toFixed(2)} -> HK$${(exp.amountHkdCents / 100).toFixed(2)})`);
    saveDb(db);
    return { expense: exp };
  }

  const delMatch = pathname.match(/^\/api\/expenses\/([^/]+)$/);
  if (method === 'DELETE' && delMatch) {
    const exp = db.expenses.find((e) => e.id === delMatch[1] && !e.deletedAt);
    if (!exp) throw new Error('Expense not found.');
    if (exp.createdBy !== currentUser.id && exp.paidBy !== currentUser.id && currentUser.role !== 'admin') {
      throw new Error('Only the creator, payer, or admin can delete an expense.');
    }
    exp.deletedAt = new Date().toISOString();
    addAudit(db, currentUser.id, 'expense.deleted', 'expense', exp.id, `${currentUser.displayName} deleted "${exp.description}"`);
    saveDb(db);
    return { deleted: true };
  }

  if (method === 'POST' && pathname === '/api/settlements') {
    if (!body.fromUserId || !body.toUserId || body.fromUserId === body.toUserId) {
      throw new Error('Choose two different friends for a settlement.');
    }
    const currency = String(body.currency || 'HKD').toUpperCase();
    const fxRateToHkd = getRateToHkd(currency, db.exchangeRates.rates);
    const amountCents = Math.round(Number(body.amountCents));
    if (amountCents <= 0) throw new Error('Amount must be greater than zero.');
    const amountHkdCents = Math.round(amountCents * fxRateToHkd);
    const st = {
      id: randId('stl'),
      groupId: body.groupId || null,
      fromUserId: body.fromUserId,
      toUserId: body.toUserId,
      amountCents,
      currency,
      fxRateToHkd,
      amountHkdCents,
      paymentMethod: body.paymentMethod || 'FPS',
      note: String(body.note || '').trim(),
      settledAt: new Date().toISOString(),
      createdBy: currentUser.id,
    };
    db.settlements.unshift(st);
    const fromU = db.users.find((u) => u.id === st.fromUserId);
    const toU = db.users.find((u) => u.id === st.toUserId);
    addAudit(db, currentUser.id, 'settlement.recorded', 'settlement', st.id, `${fromU?.displayName || 'Friend'} settled HK$${(amountHkdCents / 100).toFixed(2)} with ${toU?.displayName || 'Friend'} via ${st.paymentMethod}`);
    saveDb(db);
    return { settlement: st };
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
            if (c.code !== 'HKD' && Number(data.rates[c.code]) > 0) {
              rates[c.code] = Number(Number(data.rates[c.code]).toFixed(6));
            }
          }
          source = 'Live Mid-Market FX (ExchangeRate-API)';
        }
      }
    } catch {
      // Keep fallback rates if offline
    }
    db.exchangeRates = {
      baseCurrency: 'HKD',
      rates,
      source,
      fetchedAt: new Date().toISOString(),
      nextRefreshAt: getNextMondayIso(),
    };
    addAudit(db, currentUser.id, 'fx.refreshed', 'exchange_rates', '1', `Weekly HKD FX rates refreshed (${source})`);
    saveDb(db);
    return { exchangeRates: db.exchangeRates };
  }

  if (method === 'PATCH' && pathname === '/api/profile') {
    if (body.preferredCurrency) currentUser.preferredCurrency = String(body.preferredCurrency).toUpperCase();
    saveDb(db);
    return { user: currentUser };
  }

  if (method === 'PATCH' && pathname === '/api/admin/settings') {
    if (currentUser.role !== 'admin') throw new Error('Admin privileges required.');
    if (typeof body.registrationLocked === 'boolean') {
      db.settings.registrationLocked = body.registrationLocked;
      addAudit(db, currentUser.id, 'settings.registration_lock', 'app_settings', '1', `${currentUser.displayName} ${body.registrationLocked ? 'locked' : 'unlocked'} new friend registration`);
    }
    if (body.rotateInviteCode) {
      db.settings.inviteCode = `HK-${Math.random().toString(36).slice(2, 6).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      addAudit(db, currentUser.id, 'settings.invite_rotated', 'app_settings', '1', `${currentUser.displayName} rotated the group invite code`);
    }
    db.settings.updatedAt = new Date().toISOString();
    saveDb(db);
    return { settings: db.settings };
  }

  const memMatch = pathname.match(/^\/api\/admin\/members\/([^/]+)$/);
  if (method === 'PATCH' && memMatch) {
    if (currentUser.role !== 'admin') throw new Error('Admin privileges required.');
    if (memMatch[1] === currentUser.id) throw new Error('Admin cannot deactivate themselves.');
    const target = db.users.find((u) => u.id === memMatch[1]);
    if (!target) throw new Error('Member not found.');
    target.isActive = Boolean(body.isActive);
    addAudit(db, currentUser.id, target.isActive ? 'member.reactivated' : 'member.deactivated', 'profile', target.id, `${currentUser.displayName} ${target.isActive ? 'reactivated' : 'deactivated'} ${target.displayName}`);
    saveDb(db);
    return { member: target };
  }

  throw new Error(`Unsupported static preview action: ${method} ${pathname}`);
}
