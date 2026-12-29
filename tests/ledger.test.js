import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBalances, computeSplits, exportLedgerCsv, simplifyDebts } from '../lib/ledger.js';
import { FALLBACK_RATES_PER_HKD, getFxRateToHkd } from '../lib/fx.js';

test('Equal split allocates odd HK cents cleanly with exact sum', () => {
  const res = computeSplits({
    amountCents: 10000, // HK$100.00
    fxRateToHkd: 1.0,
    splitType: 'equal',
    participants: [{ userId: 'u1' }, { userId: 'u2' }, { userId: 'u3' }],
  });

  assert.equal(res.amountHkdCents, 10000);
  const sum = res.splits.reduce((acc, s) => acc + s.owedHkdCents, 0);
  assert.equal(sum, 10000);
  assert.deepEqual(
    res.splits.map((s) => s.owedHkdCents),
    [3334, 3333, 3333]
  );
});

test('Multi-currency JPY expense locks HKD equivalent with zero rounding drift', () => {
  const rate = getFxRateToHkd('JPY', FALLBACK_RATES_PER_HKD);
  const res = computeSplits({
    amountCents: 1860000, // ¥18,600 JPY
    fxRateToHkd: rate,
    splitType: 'shares',
    participants: [
      { userId: 'u1', shares: 1 },
      { userId: 'u2', shares: 1.5 },
      { userId: 'u3', shares: 1 },
    ],
  });

  const sumOrig = res.splits.reduce((acc, s) => acc + s.owedCents, 0);
  const sumHkd = res.splits.reduce((acc, s) => acc + s.owedHkdCents, 0);
  assert.equal(sumOrig, 1860000);
  assert.equal(sumHkd, res.amountHkdCents);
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

test('Debt simplification minimizes chained transfers while preserving exact net balances', () => {
  // Chain: A paid 300 for B, B paid 300 for C => A is +300, B is 0, C is -300 => only 1 transfer: C -> A (300)
  const users = [{ id: 'A' }, { id: 'B' }, { id: 'C' }];
  const expenses = [
    {
      id: 'e1',
      paidBy: 'A',
      amountHkdCents: 30000,
      splits: [{ userId: 'B', owedHkdCents: 30000 }],
    },
    {
      id: 'e2',
      paidBy: 'B',
      amountHkdCents: 30000,
      splits: [{ userId: 'C', owedHkdCents: 30000 }],
    },
  ];

  const bal = computeBalances({ users, expenses, settlements: [] });
  assert.equal(bal.netBalances.A, 30000);
  assert.equal(bal.netBalances.B, 0);
  assert.equal(bal.netBalances.C, -30000);
  assert.equal(bal.pairwiseTransfers.length, 2);
  assert.equal(bal.simplifiedTransfers.length, 1);
  assert.deepEqual(bal.simplifiedTransfers[0], {
    fromUserId: 'C',
    toUserId: 'A',
    amountHkdCents: 30000,
  });

  // Verify arbitrary multi-party net sum preservation
  const complex = simplifyDebts({ u1: 12500, u2: -4500, u3: -3000, u4: -5000 });
  const totalMoved = complex.reduce((acc, t) => acc + t.amountHkdCents, 0);
  assert.equal(totalMoved, 12500);
});

test('CSV export neutralizes spreadsheet formula injection', () => {
  const csv = exportLedgerCsv({
    expenses: [
      {
        expenseDate: '2026-12-29',
        groupId: null,
        description: '=HYPERLINK("http://evil")',
        category: 'dining',
        paidBy: 'u1',
        currency: 'HKD',
        amountCents: 10000,
        fxRateToHkd: 1,
        amountHkdCents: 10000,
        splitType: 'equal',
        splits: [{ userId: 'u1', owedHkdCents: 10000 }],
        note: '+1+1',
      },
    ],
    settlements: [],
    usersById: { u1: { displayName: 'Harry' } },
    groupsById: {},
  });

  assert.ok(csv.includes("'=HYPERLINK"), 'Leading = must be neutralized with single quote');
  assert.ok(csv.includes("'+1+1"), 'Leading + must be neutralized with single quote');
});
