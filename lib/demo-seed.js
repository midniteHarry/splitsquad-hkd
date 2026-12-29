import { encryptField, hashPassword } from './crypto.js';
import { FALLBACK_RATES_PER_HKD, getFxRateToHkd, getNextMondayUtcIso } from './fx.js';
import { computeSplits } from './ledger.js';

export function createSandboxSeed() {
  const now = new Date();
  const daysAgo = (n) => new Date(now.getTime() - n * 86400_000).toISOString();
  const dateAgo = (n) => daysAgo(n).slice(0, 10);

  const demoPwHash = hashPassword('123');

  const users = [
    {
      id: 'usr_harry',
      username: 'harry',
      passwordHash: demoPwHash,
      googleSub: 'google-oauth2|100001',
      email: 'harry.lam@gmail.com',
      displayName: 'Harry Lam',
      needsDisplayNameConfirm: false,
      avatarInitials: 'HL',
      avatarColor: '#0F5C43',
      avatarUrl: null,
      role: 'admin',
      preferredCurrency: 'HKD',
      isActive: true,
      loginCount: 28,
      lastLoginAt: daysAgo(0),
      createdAt: daysAgo(45),
      discordUserIdEnc: null,
      discordDmEnabled: false,
    },
    {
      id: 'usr_chloe',
      username: 'chloe',
      passwordHash: demoPwHash,
      googleSub: 'google-oauth2|100002',
      email: 'chloe.wong@gmail.com',
      displayName: 'Chloe Wong',
      needsDisplayNameConfirm: false,
      avatarInitials: 'CW',
      avatarColor: '#2B5B84',
      avatarUrl: null,
      role: 'member',
      preferredCurrency: 'HKD',
      isActive: true,
      loginCount: 19,
      lastLoginAt: daysAgo(1),
      createdAt: daysAgo(44),
      discordUserIdEnc: null,
      discordDmEnabled: false,
    },
    {
      id: 'usr_marcus',
      username: 'marcus',
      passwordHash: demoPwHash,
      googleSub: 'google-oauth2|100003',
      email: 'marcus.chan@gmail.com',
      displayName: 'Marcus Chan',
      needsDisplayNameConfirm: false,
      avatarInitials: 'MC',
      avatarColor: '#8B4A2B',
      avatarUrl: null,
      role: 'member',
      preferredCurrency: 'HKD',
      isActive: true,
      loginCount: 15,
      lastLoginAt: daysAgo(1),
      createdAt: daysAgo(43),
      discordUserIdEnc: null,
      discordDmEnabled: false,
    },
    {
      id: 'usr_vivian',
      username: 'vivian',
      passwordHash: demoPwHash,
      googleSub: 'google-oauth2|100004',
      email: 'vivian.ng@gmail.com',
      displayName: 'Vivian Ng',
      needsDisplayNameConfirm: false,
      avatarInitials: 'VN',
      avatarColor: '#5B4B8A',
      avatarUrl: null,
      role: 'member',
      preferredCurrency: 'HKD',
      isActive: true,
      loginCount: 12,
      lastLoginAt: daysAgo(2),
      createdAt: daysAgo(40),
      discordUserIdEnc: null,
      discordDmEnabled: false,
    },
    {
      id: 'usr_kelvin',
      username: 'kelvin',
      passwordHash: demoPwHash,
      googleSub: 'google-oauth2|100005',
      email: 'kelvin.lau@gmail.com',
      displayName: 'Kelvin Lau',
      needsDisplayNameConfirm: false,
      avatarInitials: 'KL',
      avatarColor: '#9C6B1E',
      avatarUrl: null,
      role: 'member',
      preferredCurrency: 'HKD',
      isActive: true,
      loginCount: 9,
      lastLoginAt: daysAgo(3),
      createdAt: daysAgo(38),
      discordUserIdEnc: null,
      discordDmEnabled: false,
    },
    {
      id: 'usr_tiffany',
      username: 'tiffany',
      passwordHash: demoPwHash,
      googleSub: 'google-oauth2|100006',
      email: 'tiffany.ho@gmail.com',
      displayName: 'Tiffany Ho',
      needsDisplayNameConfirm: false,
      avatarInitials: 'TH',
      avatarColor: '#7D3C56',
      avatarUrl: null,
      role: 'member',
      preferredCurrency: 'HKD',
      isActive: true,
      loginCount: 11,
      lastLoginAt: daysAgo(2),
      createdAt: daysAgo(35),
      discordUserIdEnc: null,
      discordDmEnabled: false,
    },
  ];

  // Note Harry's per-group preferred names: "Harry", "LamLam", "H"!
  const groups = [
    {
      id: 'grp_tokyo',
      name: 'Tokyo Winter Trip',
      description: 'Flights, Shinjuku Airbnb, yakiniku & Shinkansen',
      defaultCurrency: 'JPY',
      joinCode: 'TOKYO-7K2M',
      members: [
        { userId: 'usr_harry', preferredName: 'Harry', joinedAt: daysAgo(30) },
        { userId: 'usr_chloe', preferredName: 'Chloe', joinedAt: daysAgo(30) },
        { userId: 'usr_marcus', preferredName: 'Mark', joinedAt: daysAgo(29) },
        { userId: 'usr_vivian', preferredName: 'Viv', joinedAt: daysAgo(29) },
      ],
      createdBy: 'usr_harry',
      archived: false,
      createdAt: daysAgo(30),
    },
    {
      id: 'grp_hk_eats',
      name: 'HK Weekend Eats',
      description: 'Causeway Bay hotpot, dim sum & late-night drinks',
      defaultCurrency: 'HKD',
      joinCode: 'HKEAT-4M9P',
      members: [
        { userId: 'usr_harry', preferredName: 'LamLam', joinedAt: daysAgo(25) },
        { userId: 'usr_chloe', preferredName: 'Chlo', joinedAt: daysAgo(25) },
        { userId: 'usr_marcus', preferredName: 'Marcus', joinedAt: daysAgo(24) },
        { userId: 'usr_vivian', preferredName: 'Vivian', joinedAt: daysAgo(24) },
        { userId: 'usr_kelvin', preferredName: 'Kel', joinedAt: daysAgo(24) },
        { userId: 'usr_tiffany', preferredName: 'Tiff', joinedAt: daysAgo(23) },
      ],
      createdBy: 'usr_chloe',
      archived: false,
      createdAt: daysAgo(25),
    },
    {
      id: 'grp_saikung',
      name: 'Sai Kung Junk Boat',
      description: 'Boat charter, catering, ice & speedboat',
      defaultCurrency: 'HKD',
      joinCode: 'JUNK-8R2Q',
      members: [
        { userId: 'usr_harry', preferredName: 'H', joinedAt: daysAgo(15) },
        { userId: 'usr_marcus', preferredName: 'Captain M', joinedAt: daysAgo(15) },
        { userId: 'usr_kelvin', preferredName: 'Kelvin', joinedAt: daysAgo(14) },
        { userId: 'usr_tiffany', preferredName: 'Tiffany', joinedAt: daysAgo(14) },
      ],
      createdBy: 'usr_harry',
      archived: false,
      createdAt: daysAgo(15),
    },
  ];

  const buildExp = ({ id, groupId, description, category = '', paidBy, amountCents, currency, splitType, participants, expenseDate, note, createdBy, createdAt }) => {
    const fxRateToHkd = getFxRateToHkd(currency, FALLBACK_RATES_PER_HKD);
    const calc = computeSplits({ amountCents, fxRateToHkd, splitType, participants });
    return {
      id,
      groupId,
      description,
      category,
      paidBy,
      amountCents: calc.amountCents,
      currency,
      fxRateToHkd: calc.fxRateToHkd,
      amountHkdCents: calc.amountHkdCents,
      splitType: calc.splitType,
      splits: calc.splits,
      expenseDate,
      noteEnc: note ? encryptField(note) : null,
      createdBy,
      createdAt,
      updatedAt: createdAt,
      deletedAt: null,
    };
  };

  const expenses = [
    buildExp({
      id: 'exp_1',
      groupId: 'grp_tokyo',
      description: 'Shinjuku Airbnb (4 nights)',
      category: 'stay',
      paidBy: 'usr_harry',
      amountCents: 112000, // US$1,120.00
      currency: 'USD',
      splitType: 'equal',
      participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }, { userId: 'usr_marcus' }, { userId: 'usr_vivian' }],
      expenseDate: dateAgo(12),
      note: 'Booked on Airbnb with free cancellation, paid on Citi Visa',
      createdBy: 'usr_harry',
      createdAt: daysAgo(12),
    }),
    buildExp({
      id: 'exp_2',
      groupId: 'grp_tokyo',
      description: 'Yakiniku Jumbo Hanare Dinner',
      category: 'dining',
      paidBy: 'usr_chloe',
      amountCents: 5240000, // ¥52,400 JPY
      currency: 'JPY',
      splitType: 'equal',
      participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }, { userId: 'usr_marcus' }, { userId: 'usr_vivian' }],
      expenseDate: dateAgo(9),
      note: 'A5 wagyu course + sake flight',
      createdBy: 'usr_chloe',
      createdAt: daysAgo(9),
    }),
    buildExp({
      id: 'exp_3',
      groupId: 'grp_tokyo',
      description: 'Narita Express & Suica Top-ups',
      category: 'transport',
      paidBy: 'usr_marcus',
      amountCents: 2480000, // ¥24,800 JPY
      currency: 'JPY',
      splitType: 'equal',
      participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }, { userId: 'usr_marcus' }, { userId: 'usr_vivian' }],
      expenseDate: dateAgo(8),
      note: "Round-trip N'EX tickets for 4",
      createdBy: 'usr_marcus',
      createdAt: daysAgo(8),
    }),
    buildExp({
      id: 'exp_4',
      groupId: 'grp_hk_eats',
      description: 'Causeway Bay Beef Hotpot Night',
      category: 'dining',
      paidBy: 'usr_harry',
      amountCents: 268800, // HK$2,688.00
      currency: 'HKD',
      splitType: 'shares',
      participants: [
        { userId: 'usr_harry', shares: 1 },
        { userId: 'usr_chloe', shares: 1 },
        { userId: 'usr_marcus', shares: 1.5 },
        { userId: 'usr_vivian', shares: 1 },
        { userId: 'usr_kelvin', shares: 1.5 },
        { userId: 'usr_tiffany', shares: 1 },
      ],
      expenseDate: dateAgo(5),
      note: 'Marcus & Kelvin ordered extra hand-cut beef + Sapporo pitchers',
      createdBy: 'usr_harry',
      createdAt: daysAgo(5),
    }),
    buildExp({
      id: 'exp_5',
      groupId: 'grp_saikung',
      description: 'Sai Kung Cruiser Deposit & Catering',
      category: '',
      paidBy: 'usr_kelvin',
      amountCents: 480000, // HK$4,800.00
      currency: 'HKD',
      splitType: 'equal',
      participants: [{ userId: 'usr_harry' }, { userId: 'usr_marcus' }, { userId: 'usr_kelvin' }, { userId: 'usr_tiffany' }],
      expenseDate: dateAgo(3),
      note: 'Paid 50% charter deposit via FPS to captain',
      createdBy: 'usr_kelvin',
      createdAt: daysAgo(3),
    }),
    buildExp({
      id: 'exp_6',
      groupId: 'grp_hk_eats',
      description: 'Taipei Pineapple Cakes & Oolong Souvenirs',
      category: '',
      paidBy: 'usr_tiffany',
      amountCents: 384000, // NT$3,840 TWD
      currency: 'TWD',
      splitType: 'exact',
      participants: [
        { userId: 'usr_harry', amountCents: 128000 },
        { userId: 'usr_chloe', amountCents: 128000 },
        { userId: 'usr_tiffany', amountCents: 128000 },
      ],
      expenseDate: dateAgo(2),
      note: '3 boxes from SunnyHills',
      createdBy: 'usr_tiffany',
      createdAt: daysAgo(2),
    }),
    buildExp({
      id: 'exp_7',
      groupId: null, // 1-on-1 Friend expense
      description: 'Badminton Court Booking (Kowloon Park)',
      category: '',
      paidBy: 'usr_vivian',
      amountCents: 23600, // HK$236.00
      currency: 'HKD',
      splitType: 'equal',
      participants: [{ userId: 'usr_harry' }, { userId: 'usr_vivian' }],
      expenseDate: dateAgo(1),
      note: '2 hours Saturday evening + shuttlecocks',
      createdBy: 'usr_vivian',
      createdAt: daysAgo(1),
    }),
  ];

  // Mark Marcus's split on exp_4 (Hotpot) as already settled via a Selected Transaction settlement!
  const marcusHotpotSplit = expenses[3].splits.find((s) => s.userId === 'usr_marcus');
  const stl1Id = 'stl_1';
  if (marcusHotpotSplit) {
    marcusHotpotSplit.settledBySettlementId = stl1Id;
    marcusHotpotSplit.settledAt = daysAgo(2);
  }

  const settlements = [
    {
      id: stl1Id,
      groupId: 'grp_hk_eats',
      fromUserId: 'usr_marcus',
      toUserId: 'usr_harry',
      amountCents: marcusHotpotSplit ? marcusHotpotSplit.owedHkdCents : 57600,
      currency: 'HKD',
      fxRateToHkd: 1.0,
      amountHkdCents: marcusHotpotSplit ? marcusHotpotSplit.owedHkdCents : 57600,
      settlementMode: 'selected',
      settledSplitIds: marcusHotpotSplit ? [marcusHotpotSplit.id] : [],
      paymentMethod: 'FPS',
      noteEnc: encryptField('Settled Hotpot night via FPS'),
      settledAt: daysAgo(2),
      createdBy: 'usr_marcus',
    },
  ];

  const exchangeRates = {
    baseCurrency: 'HKD',
    rates: { ...FALLBACK_RATES_PER_HKD },
    source: 'Weekly HKD Mid-Market FX (Scheduled Monday 00:00 UTC)',
    fetchedAt: daysAgo(1),
    nextRefreshAt: getNextMondayUtcIso(now),
  };

  const settings = {
    defaultCurrency: 'HKD',
    registrationLocked: false,
    updatedAt: daysAgo(1),
  };

  const auditLogs = [
    {
      id: 'aud_1',
      actorId: 'usr_harry',
      action: 'expense.created',
      entityType: 'expense',
      entityId: 'exp_1',
      summary: 'Harry Lam added "Shinjuku Airbnb (4 nights)" (US$1,120.00 -> HK$8,715.95)',
      createdAt: daysAgo(12),
    },
    {
      id: 'aud_2',
      actorId: 'usr_kelvin',
      action: 'expense.created',
      entityType: 'expense',
      entityId: 'exp_5',
      summary: 'Kelvin Lau added "Sai Kung Cruiser Deposit & Catering" (HK$4,800.00)',
      createdAt: daysAgo(3),
    },
    {
      id: 'aud_3',
      actorId: 'usr_marcus',
      action: 'settlement.selected',
      entityType: 'settlement',
      entityId: stl1Id,
      summary: 'Marcus Chan settled 1 selected transaction with Harry Lam via FPS',
      createdAt: daysAgo(2),
    },
    {
      id: 'aud_4',
      actorId: 'usr_harry',
      action: 'fx.refreshed',
      entityType: 'exchange_rates',
      entityId: '1',
      summary: 'Weekly HKD FX table refreshed (12 currencies)',
      createdAt: daysAgo(1),
    },
  ];

  return {
    users,
    groups,
    expenses,
    settlements,
    exchangeRates,
    settings,
    auditLogs,
  };
}
