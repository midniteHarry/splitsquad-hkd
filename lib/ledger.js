import { convertToHkdCents } from './fx.js';

/**
 * Largest-remainder (Hamilton) integer allocator.
 * Guarantees the returned integer array sums EXACTLY to `totalCents`.
 */
export function allocateByWeights(totalCents, weights) {
  if (!Number.isInteger(totalCents) || totalCents < 0) {
    throw new Error('totalCents must be a non-negative integer.');
  }
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new Error('At least one participant is required.');
  }
  const weightSum = weights.reduce((acc, w) => acc + Number(w), 0);
  if (!Number.isFinite(weightSum) || weightSum <= 0) {
    throw new Error('Participant weights must be positive.');
  }

  const exact = weights.map((w, idx) => {
    const raw = (totalCents * Number(w)) / weightSum;
    const floor = Math.floor(raw);
    return { idx, floor, remainder: raw - floor };
  });

  let remainderCents = totalCents - exact.reduce((acc, item) => acc + item.floor, 0);
  // Deterministic tie-breaker by index so splits are reproducible
  const ranked = [...exact].sort((a, b) => {
    if (Math.abs(b.remainder - a.remainder) > 1e-12) {
      return b.remainder - a.remainder;
    }
    return a.idx - b.idx;
  });

  const result = new Array(weights.length).fill(0);
  for (const item of exact) {
    result[item.idx] = item.floor;
  }
  for (let i = 0; i < remainderCents; i += 1) {
    result[ranked[i].idx] += 1;
  }
  return result;
}

/**
 * Computes exact integer-cent splits in both original currency and locked HKD.
 *
 * Supported splitType values:
 * - 'equal':   ignores shareValue, splits evenly with deterministic remainder penny allocation
 * - 'exact':   each participant specifies `amountCents` (integer cents in original currency)
 * - 'percent': each participant specifies `percent` (must sum to 100 within 0.01%)
 * - 'shares':  each participant specifies `shares` (positive numeric ratio, e.g. 2 vs 1)
 */
export function computeSplits({ amountCents, fxRateToHkd = 1.0, splitType = 'equal', participants }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('Expense amount must be greater than zero.');
  }
  if (!Array.isArray(participants) || participants.length === 0) {
    throw new Error('Select at least one friend to split with.');
  }

  // Deduplicate userIds
  const seen = new Set();
  for (const p of participants) {
    if (!p?.userId) throw new Error('Participant userId is required.');
    if (seen.has(p.userId)) throw new Error(`Duplicate participant: ${p.userId}`);
    seen.add(p.userId);
  }

  const amountHkdCents = convertToHkdCents(amountCents, fxRateToHkd);
  if (amountHkdCents <= 0) {
    throw new Error('Converted HKD amount must be greater than zero.');
  }

  let owedOriginalList;
  let shareValues;

  if (splitType === 'equal') {
    const weights = participants.map(() => 1);
    owedOriginalList = allocateByWeights(amountCents, weights);
    shareValues = participants.map(() => 1);
  } else if (splitType === 'exact') {
    owedOriginalList = participants.map((p) => {
      const val = Number(p.amountCents);
      if (!Number.isInteger(val) || val < 0) {
        throw new Error('Exact split amounts must be non-negative integer cents.');
      }
      return val;
    });
    const sum = owedOriginalList.reduce((a, b) => a + b, 0);
    if (sum !== amountCents) {
      const diff = (amountCents - sum) / 100;
      throw new Error(`Exact splits must equal total amount (off by ${diff.toFixed(2)}).`);
    }
    shareValues = owedOriginalList.map((v) => v / 100);
  } else if (splitType === 'percent') {
    const percents = participants.map((p) => {
      const pct = Number(p.percent);
      if (!Number.isFinite(pct) || pct < 0) {
        throw new Error('Percentages must be non-negative numbers.');
      }
      return pct;
    });
    const sumPct = percents.reduce((a, b) => a + b, 0);
    if (Math.abs(sumPct - 100) > 0.01) {
      throw new Error(`Percentages must sum to 100% (currently ${sumPct.toFixed(2)}%).`);
    }
    owedOriginalList = allocateByWeights(amountCents, percents);
    shareValues = percents;
  } else if (splitType === 'shares') {
    const shares = participants.map((p) => {
      const s = Number(p.shares);
      if (!Number.isFinite(s) || s < 0) {
        throw new Error('Shares must be non-negative numbers.');
      }
      return s;
    });
    const sumShares = shares.reduce((a, b) => a + b, 0);
    if (sumShares <= 0) {
      throw new Error('Total shares must be greater than zero.');
    }
    owedOriginalList = allocateByWeights(amountCents, shares);
    shareValues = shares;
  } else {
    throw new Error(`Unsupported splitType: ${splitType}`);
  }

  // Allocate HKD cents proportionally to owedOriginalList so sum(owedHkdCents) === amountHkdCents exactly!
  const owedHkdList = allocateByWeights(amountHkdCents, owedOriginalList);

  const splits = participants.map((p, idx) => ({
    userId: p.userId,
    owedCents: owedOriginalList[idx],
    owedHkdCents: owedHkdList[idx],
    shareValue: shareValues[idx],
  }));

  return {
    amountCents,
    amountHkdCents,
    fxRateToHkd,
    splitType,
    splits,
  };
}

/**
 * Computes net HKD cent balances per user and exact pairwise HKD balances.
 * Convention:
 * - netBalances[userId] > 0  => others owe this user
 * - netBalances[userId] < 0  => this user owes others
 */
export function computeBalances({ users, expenses, settlements, groupId = null }) {
  const netBalances = {};
  for (const u of users) {
    netBalances[u.id] = 0;
  }

  // Pairwise map keyed by "sortedA::sortedB" where positive means A is owed by B
  const pairMap = new Map();
  const addPairDelta = (creditorId, debtorId, hkdCents) => {
    if (creditorId === debtorId || hkdCents === 0) return;
    if (creditorId < debtorId) {
      const key = `${creditorId}::${debtorId}`;
      pairMap.set(key, (pairMap.get(key) || 0) + hkdCents);
    } else {
      const key = `${debtorId}::${creditorId}`;
      pairMap.set(key, (pairMap.get(key) || 0) - hkdCents);
    }
  };

  let totalSpendHkdCents = 0;

  for (const exp of expenses) {
    if (exp.deletedAt) continue;
    if (groupId && exp.groupId !== groupId) continue;

    totalSpendHkdCents += exp.amountHkdCents;
    netBalances[exp.paidBy] = (netBalances[exp.paidBy] || 0) + exp.amountHkdCents;

    for (const split of exp.splits || []) {
      netBalances[split.userId] = (netBalances[split.userId] || 0) - split.owedHkdCents;
      addPairDelta(exp.paidBy, split.userId, split.owedHkdCents);
    }
  }

  for (const st of settlements) {
    if (groupId && st.groupId !== groupId) continue;
    // fromUserId paid toUserId, reducing fromUser's debt (increasing their net balance)
    netBalances[st.fromUserId] = (netBalances[st.fromUserId] || 0) + st.amountHkdCents;
    netBalances[st.toUserId] = (netBalances[st.toUserId] || 0) - st.amountHkdCents;
    addPairDelta(st.fromUserId, st.toUserId, st.amountHkdCents);
  }

  const pairwiseTransfers = [];
  for (const [key, delta] of pairMap.entries()) {
    if (delta === 0) continue;
    const [u1, u2] = key.split('::');
    if (delta > 0) {
      // u1 is owed by u2 -> u2 pays u1
      pairwiseTransfers.push({ fromUserId: u2, toUserId: u1, amountHkdCents: delta });
    } else {
      // u2 is owed by u1 -> u1 pays u2
      pairwiseTransfers.push({ fromUserId: u1, toUserId: u2, amountHkdCents: -delta });
    }
  }
  pairwiseTransfers.sort((a, b) => b.amountHkdCents - a.amountHkdCents);

  const simplifiedTransfers = simplifyDebts(netBalances);

  return {
    netBalances,
    pairwiseTransfers,
    simplifiedTransfers,
    totalSpendHkdCents,
  };
}

/**
 * Min-cash-flow greedy Debt Simplification algorithm.
 * Matches largest debtor with largest creditor until all balances are settled to 0.
 * Preserves exact sum of net balances down to the last HK cent.
 */
export function simplifyDebts(netBalances) {
  const creditors = [];
  const debtors = [];

  for (const [userId, cents] of Object.entries(netBalances)) {
    if (cents > 0) creditors.push({ userId, amount: cents });
    else if (cents < 0) debtors.push({ userId, amount: -cents });
  }

  const transfers = [];

  while (creditors.length > 0 && debtors.length > 0) {
    creditors.sort((a, b) => b.amount - a.amount || a.userId.localeCompare(b.userId));
    debtors.sort((a, b) => b.amount - a.amount || a.userId.localeCompare(b.userId));

    const cred = creditors[0];
    const debt = debtors[0];
    const settled = Math.min(cred.amount, debt.amount);

    if (settled > 0) {
      transfers.push({
        fromUserId: debt.userId,
        toUserId: cred.userId,
        amountHkdCents: settled,
      });
    }

    cred.amount -= settled;
    debt.amount -= settled;

    if (cred.amount === 0) creditors.shift();
    if (debt.amount === 0) debtors.shift();
  }

  return transfers;
}

/**
 * Escapes a CSV cell and neutralizes spreadsheet formula injection (=, +, -, @).
 */
function csvCell(val) {
  let str = val === null || val === undefined ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generates an RFC-4180 CSV ledger export for admin backups.
 */
export function exportLedgerCsv({ expenses, settlements, usersById, groupsById }) {
  const header = [
    'Type',
    'Date',
    'Group',
    'Description / Method',
    'Category',
    'Paid By / From',
    'Participants / To',
    'Currency',
    'Original Amount',
    'Locked FX -> HKD',
    'Amount (HKD)',
    'Split Type',
    'Note',
  ];

  const rows = [header.map(csvCell).join(',')];

  for (const exp of expenses) {
    if (exp.deletedAt) continue;
    const payer = usersById[exp.paidBy]?.displayName || exp.paidBy;
    const groupName = exp.groupId ? groupsById[exp.groupId]?.name || 'Group' : 'Direct 1-on-1';
    const participantsSummary = (exp.splits || [])
      .map((s) => `${usersById[s.userId]?.displayName || s.userId}: HK$${(s.owedHkdCents / 100).toFixed(2)}`)
      .join(' | ');

    rows.push(
      [
        'EXPENSE',
        exp.expenseDate,
        groupName,
        exp.description,
        exp.category,
        payer,
        participantsSummary,
        exp.currency,
        (exp.amountCents / 100).toFixed(2),
        exp.fxRateToHkd,
        (exp.amountHkdCents / 100).toFixed(2),
        exp.splitType,
        exp.note || '',
      ]
        .map(csvCell)
        .join(',')
    );
  }

  for (const st of settlements) {
    const fromName = usersById[st.fromUserId]?.displayName || st.fromUserId;
    const toName = usersById[st.toUserId]?.displayName || st.toUserId;
    const groupName = st.groupId ? groupsById[st.groupId]?.name || 'Group' : 'All Balances';
    rows.push(
      [
        'SETTLEMENT',
        String(st.settledAt).slice(0, 10),
        groupName,
        st.paymentMethod,
        'settlement',
        fromName,
        toName,
        st.currency,
        (st.amountCents / 100).toFixed(2),
        st.fxRateToHkd,
        (st.amountHkdCents / 100).toFixed(2),
        'settlement',
        st.note || '',
      ]
        .map(csvCell)
        .join(',')
    );
  }

  return rows.join('\r\n');
}
