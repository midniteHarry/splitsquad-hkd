import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAccountBalances, computeSplits, computeUserGroupBalance, exportLedgerCsv } from '../lib/ledger.js';
import { FALLBACK_RATES_PER_HKD, getFxRateToHkd } from '../lib/fx.js';

test('Equal split allocates odd HK cents cleanly with exact sum', () => {
  const res = computeSplits({
    amountCents: 10000,
    fxRateToHkd: 1.0,
    splitType: 'equal',
    participants: [{ userId: 'u1' }, { userId: 'u2' }, { userId: 'u3' }],
  });

  assert.equal(res.amountHkdCents, 10000);
  assert.deepEqual(
    res.splits.map((s) => s.owedHkdCents),
    [3334, 3333, 3333]
  );
});

test('Multi-currency JPY expense locks HKD equivalent with zero rounding drift', () => {
  const rate = getFxRateToHkd('JPY', FALLBACK_RATES_PER_HKD);
  const res = computeSplits({
    amountCents: 1860000,
    fxRateToHkd: rate,
    splitType: 'shares',
    participants: [
      { userId: 'u1', shares: 1 },
      { userId: 'u2', shares: 1.5 },
      { userId: 'u3', shares: 1 },
    ],
  });

  assert.equal(res.splits.reduce((a, s) => a + s.owedCents, 0), 1860000);
  assert.equal(res.splits.reduce((a, s) => a + s.owedHkdCents, 0), res.amountHkdCents);
});

test('Exact and percent splits reject invalid totals', () => {
  assert.throws(
    () =>
      computeSplits({
        amountCents: 5000,
        splitType: 'exact',
        participants: [
          { userId: 'u1', amountCents: 2000 },
          { userId: 'u2', amountCents: 2999 },
        ],
      }),
    /Exact splits must equal/
  );
  assert.throws(
    () =>
      computeSplits({
        amountCents: 5000,
        splitType: 'percent',
        participants: [
          { userId: 'u1', percent: 60 },
          { userId: 'u2', percent: 39 },
        ],
      }),
    /Percentages must sum to 100%/
  );
});

test('computeAccountBalances tracks per-friend net balances and group/1-on-1 memory contexts', () => {
  const expenses = [
    {
      id: 'e1',
      groupId: 'grp_A',
      description: 'Dinner',
      currency: 'HKD',
      expenseDate: '2026-12-28',
      paidBy: 'tom',
      amountHkdCents: 30000,
      splits: [
        { id: 's1', userId: 'tom', owedCents: 15000, owedHkdCents: 15000, settledBySettlementId: null },
        { id: 's2', userId: 'me', owedCents: 15000, owedHkdCents: 15000, settledBySettlementId: null },
      ],
    },
    {
      id: 'e2',
      groupId: null, // 1-on-1
      description: 'Coffee',
      currency: 'HKD',
      expenseDate: '2026-12-29',
      paidBy: 'me',
      amountHkdCents: 10000,
      splits: [
        { id: 's3', userId: 'me', owedCents: 5000, owedHkdCents: 5000, settledBySettlementId: null },
        { id: 's4', userId: 'tom', owedCents: 5000, owedHkdCents: 5000, settledBySettlementId: null },
      ],
    },
  ];

  const bal = computeAccountBalances({ currentUserId: 'me', expenses });
  assert.equal(bal.myNetHkdCents, -10000); // owe 150, collect 50 => -100 HKD
  assert.equal(bal.byFriend.tom.iOweThemHkdCents, 15000);
  assert.equal(bal.byFriend.tom.theyOweMeHkdCents, 5000);
  assert.equal(bal.byFriend.tom.byContext.length, 2);

  const grpBal = computeUserGroupBalance('me', 'grp_A', expenses);
  assert.equal(grpBal.netHkdCents, -15000);
  assert.equal(grpBal.unsettledCount, 1);
});

test('CSV export neutralizes spreadsheet formula injection and prints Pending/Settled status', () => {
  const csv = exportLedgerCsv({
    expenses: [
      {
        expenseDate: '2026-12-29',
        groupId: null,
        description: '=HYPERLINK("http://evil")',
        category: '',
        paidBy: 'u1',
        currency: 'HKD',
        amountCents: 10000,
        fxRateToHkd: 1,
        amountHkdCents: 10000,
        splitType: 'equal',
        splits: [
          { userId: 'u1', owedHkdCents: 5000, settledBySettlementId: null },
          { userId: 'u2', owedHkdCents: 5000, settledBySettlementId: 'stl_1' },
        ],
        note: '+1+1',
      },
    ],
    settlements: [],
    usersById: { u1: { displayName: 'Harry' }, u2: { displayName: 'Chloe' } },
    groupsById: {},
  });

  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes("'+1+1"));
  assert.ok(csv.includes('[Settled]'));
});
