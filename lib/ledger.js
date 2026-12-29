import crypto from 'node:crypto';
import { convertToHkdCents } from './fx.js';

/**
 * Largest-remainder (Hamilton) integer allocator.
 * Guarantees returned integer cents sum EXACTLY to `totalCents`.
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

  const remainderCents = totalCents - exact.reduce((acc, item) => acc + item.floor, 0);
  const ranked = [...exact].sort((a, b) => {
    if (Math.abs(b.remainder - a.remainder) > 1e-12) return b.remainder - a.remainder;
    return a.idx - b.idx;
  });

  const result = new Array(weights.length).fill(0);
  for (const item of exact) result[item.idx] = item.floor;
  for (let i = 0; i < remainderCents; i += 1) result[ranked[i].idx] += 1;
  return result;
}

/**
 * Computes exact integer-cent splits in both original currency and locked HKD.
 * Supported splitType: 'equal' | 'exact' | 'percent' | 'shares'
 */
export function computeSplits({ amountCents, fxRateToHkd = 1.0, splitType = 'equal', participants }) {
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    throw new Error('Expense amount must be greater than zero.');
  }
  if (!Array.isArray(participants) || participants.length === 0) {
    throw new Error('Select at least one participant.');
  }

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
    owedOriginalList = allocateByWeights(amountCents, participants.map(() => 1));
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

  const owedHkdList = allocateByWeights(amountHkdCents, owedOriginalList);

  const splits = participants.map((p, idx) => ({
    id: p.id || `spl_${crypto.randomBytes(6).toString('hex')}`,
    userId: p.userId,
    owedCents: owedOriginalList[idx],
    owedHkdCents: owedHkdList[idx],
    shareValue: shareValues[idx],
    settledBySettlementId: null,
    settledAt: null,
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
 * Computes account-to-account open balances for `currentUserId` from unsettled splits.
 * Groups are preserved as memory/context tags on every pending split and context summary.
 *
 * Sign convention:
 *  - netHkdCents > 0  => friend owes currentUser (to collect)
 *  - netHkdCents < 0  => currentUser owes friend
 */
export function computeAccountBalances({ currentUserId, expenses }) {
  const byFriend = {};
  let totalSpendHkdCents = 0;

  const ensureFriend = (fid) => {
    if (!byFriend[fid]) {
      byFriend[fid] = {
        friendId: fid,
        netHkdCents: 0,
        theyOweMeHkdCents: 0,
        iOweThemHkdCents: 0,
        pendingIOweSplits: [],
        pendingTheyOweSplits: [],
        contextMap: {},
      };
    }
    return byFriend[fid];
  };

  const ensureContext = (friendBucket, groupId) => {
    const key = groupId || '__direct__';
    if (!friendBucket.contextMap[key]) {
      friendBucket.contextMap[key] = {
        groupId: groupId || null,
        netHkdCents: 0,
        theyOweMeHkdCents: 0,
        iOweThemHkdCents: 0,
        pendingCount: 0,
      };
    }
    return friendBucket.contextMap[key];
  };

  for (const exp of expenses) {
    if (exp.deletedAt) continue;
    totalSpendHkdCents += exp.amountHkdCents;

    for (const sp of exp.splits || []) {
      if (sp.userId === exp.paidBy) continue;
      if (sp.owedHkdCents <= 0) continue;
      if (sp.settledBySettlementId) continue;

      const splitSummary = {
        splitId: sp.id,
        expenseId: exp.id,
        description: exp.description,
        category: exp.category || '',
        expenseDate: exp.expenseDate,
        groupId: exp.groupId || null,
        currency: exp.currency,
        owedCents: sp.owedCents,
        owedHkdCents: sp.owedHkdCents,
        paidBy: exp.paidBy,
        debtorId: sp.userId,
      };

      if (exp.paidBy === currentUserId) {
        // Friend owes currentUser
        const fb = ensureFriend(sp.userId);
        fb.theyOweMeHkdCents += sp.owedHkdCents;
        fb.netHkdCents += sp.owedHkdCents;
        fb.pendingTheyOweSplits.push(splitSummary);
        const ctx = ensureContext(fb, exp.groupId);
        ctx.theyOweMeHkdCents += sp.owedHkdCents;
        ctx.netHkdCents += sp.owedHkdCents;
        ctx.pendingCount += 1;
      } else if (sp.userId === currentUserId) {
        // currentUser owes exp.paidBy
        const fb = ensureFriend(exp.paidBy);
        fb.iOweThemHkdCents += sp.owedHkdCents;
        fb.netHkdCents -= sp.owedHkdCents;
        fb.pendingIOweSplits.push(splitSummary);
        const ctx = ensureContext(fb, exp.groupId);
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

  return {
    myNetHkdCents,
    myToCollectHkdCents,
    myYouOweHkdCents,
    totalSpendHkdCents,
    byFriend,
  };
}

/**
 * Computes net unsettled balance for a specific user inside a specific group.
 * Used to verify HK$0.00 before allowing a user to leave a group.
 */
export function computeUserGroupBalance(userId, groupId, expenses) {
  let net = 0;
  let unsettledCount = 0;
  for (const exp of expenses) {
    if (exp.deletedAt || exp.groupId !== groupId) continue;
    for (const sp of exp.splits || []) {
      if (sp.userId === exp.paidBy || sp.owedHkdCents <= 0 || sp.settledBySettlementId) continue;
      if (exp.paidBy === userId) {
        net += sp.owedHkdCents;
        unsettledCount += 1;
      } else if (sp.userId === userId) {
        net -= sp.owedHkdCents;
        unsettledCount += 1;
      }
    }
  }
  return { netHkdCents: net, unsettledCount };
}

function csvCell(val) {
  let str = val === null || val === undefined ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function exportLedgerCsv({ expenses, settlements, usersById, groupsById }) {
  const header = [
    'Type',
    'Date',
    'Group / Context',
    'Description / Method',
    'Category',
    'Paid By / From',
    'Splits / To',
    'Currency',
    'Original Amount',
    'Locked FX -> HKD',
    'Amount (HKD)',
    'Mode / Split Type',
    'Note',
  ];

  const rows = [header.map(csvCell).join(',')];

  for (const exp of expenses) {
    if (exp.deletedAt) continue;
    const payer = usersById[exp.paidBy]?.displayName || exp.paidBy;
    const groupName = exp.groupId ? groupsById[exp.groupId]?.name || 'Group' : '1-on-1 Friend';
    const participantsSummary = (exp.splits || [])
      .map((s) => {
        const name = usersById[s.userId]?.displayName || s.userId;
        const status = s.userId === exp.paidBy ? 'Payer' : s.settledBySettlementId ? 'Settled' : 'Pending';
        return `${name}: HK$${(s.owedHkdCents / 100).toFixed(2)} [${status}]`;
      })
      .join(' | ');

    rows.push(
      [
        'EXPENSE',
        exp.expenseDate,
        groupName,
        exp.description,
        exp.category || '',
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
    const groupName = st.groupId ? groupsById[st.groupId]?.name || 'Group' : 'Account-to-Account';
    rows.push(
      [
        'SETTLEMENT',
        String(st.settledAt).slice(0, 10),
        groupName,
        st.paymentMethod,
        '',
        fromName,
        toName,
        st.currency,
        (st.amountCents / 100).toFixed(2),
        st.fxRateToHkd,
        (st.amountHkdCents / 100).toFixed(2),
        st.settlementMode || 'net',
        st.note || '',
      ]
        .map(csvCell)
        .join(',')
    );
  }

  return rows.join('\r\n');
}
