import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../server.js';
import { SandboxStore } from '../lib/store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

async function startTestServer({ simulateLatencyMs = 0 } = {}) {
  const store = new SandboxStore({ persistPath: null });
  const server = createAppServer({ storeOverride: store, simulateLatencyMs });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    store,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function reqJson(baseUrl, reqPath, { method = 'GET', cookie = '', body, rawBody } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined || rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  const rawCookie = res.headers.get('set-cookie') || '';
  return { status: res.status, json, cookie: rawCookie.split(';')[0], rawCookie };
}

test('Daily Scenario 1: Login -> Logout -> Login again, account switching, and malformed cookie safety', async () => {
  const srv = await startTestServer();
  try {
    // Malformed percent-encoded cookie must NEVER crash with 500
    const badCookieStatus = await reqJson(srv.baseUrl, '/api/auth/status', {
      cookie: 'splitsquad_session=%E0%A4%A',
    });
    assert.equal(badCookieStatus.status, 200);
    assert.equal(badCookieStatus.json.authenticated, false);

    // Tampered cookie returns 401 on protected endpoint
    const tamperedBoot = await reqJson(srv.baseUrl, '/api/bootstrap', {
      cookie: 'splitsquad_session=fake.payload.sig',
    });
    assert.equal(tamperedBoot.status, 401);

    // Wrong password rejected cleanly
    const wrongPw = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'harry', password: 'wrong' },
    });
    assert.equal(wrongPw.status, 401);

    // Login #1 as Harry (Admin)
    const login1 = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'harry', password: '123' },
    });
    assert.equal(login1.status, 200);
    const count1 = login1.json.user.loginCount;
    const harryCookie1 = login1.cookie;

    const boot1 = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: harryCookie1 });
    assert.equal(boot1.status, 200);
    assert.equal(boot1.json.currentUser.role, 'admin');
    assert.ok(boot1.json.adminData, 'Admin receives adminData');

    // Logout clears cookie
    const logout = await reqJson(srv.baseUrl, '/api/auth/logout', {
      method: 'POST',
      cookie: harryCookie1,
    });
    assert.equal(logout.status, 200);
    assert.ok(logout.rawCookie.includes('Max-Age=0'), 'Logout clears session cookie with Max-Age=0');

    // Login #2 as Harry again (verifying login -> logout -> login works smoothly)
    const login2 = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'harry', password: '123' },
    });
    assert.equal(login2.status, 200);
    assert.equal(login2.json.user.loginCount, count1 + 1);

    // Switch account to Chloe (non-admin) -> zero adminData leakage
    const chloeLogin = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'chloe', password: '123' },
    });
    assert.equal(chloeLogin.status, 200);
    const chloeBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: chloeLogin.cookie });
    assert.equal(chloeBoot.status, 200);
    assert.equal(chloeBoot.json.currentUser.username, 'chloe');
    assert.equal(chloeBoot.json.currentUser.role, 'member');
    assert.equal(chloeBoot.json.adminData, null);
  } finally {
    await srv.close();
  }
});

test('Daily Scenario 2: Slow network (120ms latency) & concurrent double-submit protection', async () => {
  const srv = await startTestServer({ simulateLatencyMs: 120 });
  try {
    // Concurrent duplicate registration -> exactly 1 succeeds (201), 1 conflicts (409)
    const [regA, regB] = await Promise.all([
      reqJson(srv.baseUrl, '/api/auth/register', { method: 'POST', body: { username: 'race_user', password: '123' } }),
      reqJson(srv.baseUrl, '/api/auth/register', { method: 'POST', body: { username: 'race_user', password: '123' } }),
    ]);
    const regStatuses = [regA.status, regB.status].sort((a, b) => a - b);
    assert.deepEqual(regStatuses, [201, 409]);

    // Register two distinct users and have both race to join Tokyo with the SAME nickname
    const u1 = await reqJson(srv.baseUrl, '/api/auth/register', { method: 'POST', body: { username: 'racer1', password: '1' } });
    const u2 = await reqJson(srv.baseUrl, '/api/auth/register', { method: 'POST', body: { username: 'racer2', password: '1' } });
    assert.equal(u1.status, 201);
    assert.equal(u2.status, 201);

    const [joinA, joinB] = await Promise.all([
      reqJson(srv.baseUrl, '/api/groups/join', {
        method: 'POST',
        cookie: u1.cookie,
        body: { joinCode: 'TOKYO-7K2M', preferredName: 'SameNick' },
      }),
      reqJson(srv.baseUrl, '/api/groups/join', {
        method: 'POST',
        cookie: u2.cookie,
        body: { joinCode: 'TOKYO-7K2M', preferredName: 'samenick' },
      }),
    ]);
    const joinStatuses = [joinA.status, joinB.status].sort((a, b) => a - b);
    assert.deepEqual(joinStatuses, [200, 409], 'Concurrent duplicate nickname join must allow only one');

    // Concurrent Mode B double-submit on the exact same split
    const harry = await reqJson(srv.baseUrl, '/api/auth/login', { method: 'POST', body: { username: 'harry', password: '123' } });
    const boot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: harry.cookie });
    const chloe = boot.json.friends.find((f) => f.displayName.includes('Chloe'));
    assert.ok(chloe, 'Expected Chloe in Harry friends list');
    const chloeBal = boot.json.balances.byFriend[chloe.id];
    const targetSplit = chloeBal.pendingTheyOweSplits[0];
    assert.ok(targetSplit, 'Expected a pending split from Chloe');

    const [stl1, stl2] = await Promise.all([
      reqJson(srv.baseUrl, '/api/settlements', {
        method: 'POST',
        cookie: harry.cookie,
        body: { mode: 'selected', otherUserId: chloe.id, splitIds: [targetSplit.splitId], paymentMethod: 'FPS' },
      }),
      reqJson(srv.baseUrl, '/api/settlements', {
        method: 'POST',
        cookie: harry.cookie,
        body: { mode: 'selected', otherUserId: chloe.id, splitIds: [targetSplit.splitId], paymentMethod: 'FPS' },
      }),
    ]);
    const stlStatuses = [stl1.status, stl2.status].sort((a, b) => a - b);
    assert.deepEqual(stlStatuses, [201, 409], 'Concurrent double-submit Mode B settlement must reject duplicate with 409');

    // Concurrent Mode A Net double-submit on remaining splits with Chloe
    const [net1, net2] = await Promise.all([
      reqJson(srv.baseUrl, '/api/settlements', {
        method: 'POST',
        cookie: harry.cookie,
        body: { mode: 'net', otherUserId: chloe.id, paymentMethod: 'PayMe' },
      }),
      reqJson(srv.baseUrl, '/api/settlements', {
        method: 'POST',
        cookie: harry.cookie,
        body: { mode: 'net', otherUserId: chloe.id, paymentMethod: 'PayMe' },
      }),
    ]);
    const netStatuses = [net1.status, net2.status].sort((a, b) => a - b);
    assert.deepEqual(netStatuses, [201, 400], 'Concurrent double-submit Mode A Net settlement must allow only one');
  } finally {
    await srv.close();
  }
});

test('Daily Scenario 3: All 4 split types x 4 currencies + Edit Expense lifecycle & settled guard', async () => {
  const srv = await startTestServer();
  try {
    const harry = await reqJson(srv.baseUrl, '/api/auth/login', { method: 'POST', body: { username: 'harry', password: '123' } });
    const boot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: harry.cookie });
    const tokyo = boot.json.groups.find((g) => g.name.includes('Tokyo'));
    const members = tokyo.members.map((m) => m.userId).slice(0, 3);
    assert.equal(members.length, 3);

    // 1. Equal split in HKD with odd cents (10000 / 3)
    const expEqual = await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: harry.cookie,
      body: {
        expenseType: 'group',
        groupId: tokyo.id,
        description: 'Airport Taxi',
        amountCents: 10000,
        currency: 'HKD',
        paidBy: members[0],
        splitType: 'equal',
        participants: members.map((userId) => ({ userId })),
      },
    });
    assert.equal(expEqual.status, 201);
    assert.equal(expEqual.json.expense.splits.reduce((a, s) => a + s.owedHkdCents, 0), 10000);

    // 2. Exact split in JPY
    const expExact = await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: harry.cookie,
      body: {
        expenseType: 'group',
        groupId: tokyo.id,
        description: 'Shibuya Izakaya',
        amountCents: 1000000, // ¥10,000.00
        currency: 'JPY',
        paidBy: members[0],
        splitType: 'exact',
        participants: [
          { userId: members[0], amountCents: 400000 },
          { userId: members[1], amountCents: 350000 },
          { userId: members[2], amountCents: 250000 },
        ],
      },
    });
    assert.equal(expExact.status, 201);
    assert.equal(expExact.json.expense.splits.reduce((a, s) => a + s.owedCents, 0), 1000000);
    assert.equal(
      expExact.json.expense.splits.reduce((a, s) => a + s.owedHkdCents, 0),
      expExact.json.expense.amountHkdCents
    );

    // 3. Percent split in USD
    const expPct = await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: harry.cookie,
      body: {
        expenseType: 'group',
        groupId: tokyo.id,
        description: 'eSIM Data Pack',
        amountCents: 4500, // US$45.00
        currency: 'USD',
        paidBy: members[0],
        splitType: 'percent',
        participants: [
          { userId: members[0], percent: 50 },
          { userId: members[1], percent: 30 },
          { userId: members[2], percent: 20 },
        ],
      },
    });
    assert.equal(expPct.status, 201);
    assert.equal(
      expPct.json.expense.splits.reduce((a, s) => a + s.owedHkdCents, 0),
      expPct.json.expense.amountHkdCents
    );

    // 4. Shares split in TWD
    const expShares = await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: harry.cookie,
      body: {
        expenseType: 'group',
        groupId: tokyo.id,
        description: 'Bubble Tea Run',
        amountCents: 60000, // NT$600
        currency: 'TWD',
        paidBy: members[0],
        splitType: 'shares',
        participants: [
          { userId: members[0], shares: 2 },
          { userId: members[1], shares: 1 },
        ],
        note: 'Extra boba for Harry',
      },
    });
    assert.equal(expShares.status, 201);
    assert.equal(expShares.json.expense.note, 'Extra boba for Harry');

    // Edit expense: switch currency to HKD, splitType to exact, update encrypted note
    const edited = await reqJson(srv.baseUrl, `/api/expenses/${expShares.json.expense.id}`, {
      method: 'PATCH',
      cookie: harry.cookie,
      body: {
        expenseType: 'group',
        groupId: tokyo.id,
        description: 'Bubble Tea Run (Edited)',
        amountCents: 15000,
        currency: 'HKD',
        paidBy: members[0],
        splitType: 'exact',
        participants: [
          { userId: members[0], amountCents: 10000 },
          { userId: members[1], amountCents: 5000 },
        ],
        note: 'Updated receipt note',
      },
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.expense.amountHkdCents, 15000);
    assert.equal(edited.json.expense.note, 'Updated receipt note');

    // Settle member[1]'s split -> edit & delete must now return 409 Conflict
    const splitToSettle = edited.json.expense.splits.find((s) => s.userId === members[1]);
    const stl = await reqJson(srv.baseUrl, '/api/settlements', {
      method: 'POST',
      cookie: harry.cookie,
      body: { mode: 'selected', otherUserId: members[1], splitIds: [splitToSettle.id], paymentMethod: 'FPS' },
    });
    assert.equal(stl.status, 201);

    const blockedEdit = await reqJson(srv.baseUrl, `/api/expenses/${expShares.json.expense.id}`, {
      method: 'PATCH',
      cookie: harry.cookie,
      body: {
        expenseType: 'group',
        groupId: tokyo.id,
        description: 'Should Fail',
        amountCents: 15000,
        currency: 'HKD',
        paidBy: members[0],
        splitType: 'equal',
        participants: [{ userId: members[0] }, { userId: members[1] }],
      },
    });
    assert.equal(blockedEdit.status, 409);

    const blockedDelete = await reqJson(srv.baseUrl, `/api/expenses/${expShares.json.expense.id}`, {
      method: 'DELETE',
      cookie: harry.cookie,
    });
    assert.equal(blockedDelete.status, 409);

    // Undo settlement -> delete now succeeds
    const undo = await reqJson(srv.baseUrl, `/api/settlements/${stl.json.settlement.id}`, {
      method: 'DELETE',
      cookie: harry.cookie,
    });
    assert.equal(undo.status, 200);

    const okDelete = await reqJson(srv.baseUrl, `/api/expenses/${expShares.json.expense.id}`, {
      method: 'DELETE',
      cookie: harry.cookie,
    });
    assert.equal(okDelete.status, 200);
  } finally {
    await srv.close();
  }
});

test('Daily Scenario 4: Cross-group mutual debt, Mode B selective clear, and HK$0.00 Net Offset settlement', async () => {
  const srv = await startTestServer();
  try {
    // Register two brand-new isolated users A & B
    const a = await reqJson(srv.baseUrl, '/api/auth/register', { method: 'POST', body: { username: 'mutualA', password: '1' } });
    const b = await reqJson(srv.baseUrl, '/api/auth/register', { method: 'POST', body: { username: 'mutualB', password: '1' } });
    const aId = a.json.user.id;
    const bId = b.json.user.id;

    const g1 = await reqJson(srv.baseUrl, '/api/groups', {
      method: 'POST',
      cookie: a.cookie,
      body: { name: 'Group One', defaultCurrency: 'HKD', preferredName: 'A1' },
    });
    const g2 = await reqJson(srv.baseUrl, '/api/groups', {
      method: 'POST',
      cookie: b.cookie,
      body: { name: 'Group Two', defaultCurrency: 'HKD', preferredName: 'B2' },
    });

    await reqJson(srv.baseUrl, '/api/groups/join', {
      method: 'POST',
      cookie: b.cookie,
      body: { joinCode: g1.json.group.joinCode, preferredName: 'B1' },
    });
    await reqJson(srv.baseUrl, '/api/groups/join', {
      method: 'POST',
      cookie: a.cookie,
      body: { joinCode: g2.json.group.joinCode, preferredName: 'A2' },
    });

    // Group 1: A pays HK$300 equally -> B owes A HK$150
    await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: a.cookie,
      body: {
        expenseType: 'group',
        groupId: g1.json.group.id,
        description: 'G1 Dinner',
        amountCents: 30000,
        currency: 'HKD',
        paidBy: aId,
        splitType: 'equal',
        participants: [{ userId: aId }, { userId: bId }],
      },
    });
    // Group 2: B pays HK$300 equally -> A owes B HK$150
    await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: b.cookie,
      body: {
        expenseType: 'group',
        groupId: g2.json.group.id,
        description: 'G2 Concert',
        amountCents: 30000,
        currency: 'HKD',
        paidBy: bId,
        splitType: 'equal',
        participants: [{ userId: aId }, { userId: bId }],
      },
    });
    // 1-on-1: A pays HK$120 equally -> B owes A HK$60
    const directExp = await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: a.cookie,
      body: {
        expenseType: 'friend',
        groupId: null,
        description: '1-on-1 Coffee',
        amountCents: 12000,
        currency: 'HKD',
        paidBy: aId,
        splitType: 'equal',
        participants: [{ userId: aId }, { userId: bId }],
      },
    });
    assert.equal(directExp.status, 201);

    const bootBefore = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: a.cookie });
    const fbBefore = bootBefore.json.balances.byFriend[bId];
    assert.equal(fbBefore.netHkdCents, 6000, 'Net balance should be +HK$60.00');
    assert.equal(fbBefore.byContext.length, 3, 'Should track Group 1, Group 2, and 1-on-1 separately');

    // Mode B: settle ONLY the 1-on-1 HK$60 split
    const directSplitId = directExp.json.expense.splits.find((s) => s.userId === bId).id;
    const stlB = await reqJson(srv.baseUrl, '/api/settlements', {
      method: 'POST',
      cookie: a.cookie,
      body: { mode: 'selected', otherUserId: bId, splitIds: [directSplitId], paymentMethod: 'FPS' },
    });
    assert.equal(stlB.status, 201);

    const bootMid = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: a.cookie });
    const fbMid = bootMid.json.balances.byFriend[bId];
    assert.equal(fbMid.netHkdCents, 0, 'Remaining G1 (+150) & G2 (-150) should net to HK$0.00');
    assert.equal(fbMid.pendingIOweSplits.length, 1);
    assert.equal(fbMid.pendingTheyOweSplits.length, 1);

    // Mode A Net: clear both offsetting splits with HK$0.00 Net Offset
    const stlOffset = await reqJson(srv.baseUrl, '/api/settlements', {
      method: 'POST',
      cookie: a.cookie,
      body: { mode: 'net', otherUserId: bId, paymentMethod: 'FPS' },
    });
    assert.equal(stlOffset.status, 201);
    assert.equal(stlOffset.json.settlement.amountHkdCents, 0);
    assert.equal(stlOffset.json.settlement.paymentMethod, 'Net Offset');

    const bootAfter = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: a.cookie });
    const fbAfter = bootAfter.json.balances.byFriend[bId];
    assert.equal(fbAfter?.pendingIOweSplits?.length || 0, 0);
    assert.equal(fbAfter?.pendingTheyOweSplits?.length || 0, 0);
    assert.equal(fbAfter?.netHkdCents || 0, 0);
  } finally {
    await srv.close();
  }
});

test('Daily Scenario 5: Group code rotation invalidates old code & leave-group requires HK$0.00 balance', async () => {
  const srv = await startTestServer();
  try {
    const owner = await reqJson(srv.baseUrl, '/api/auth/register', { method: 'POST', body: { username: 'owner1', password: '1' } });
    const guest = await reqJson(srv.baseUrl, '/api/auth/register', { method: 'POST', body: { username: 'guest1', password: '1' } });

    const grp = await reqJson(srv.baseUrl, '/api/groups', {
      method: 'POST',
      cookie: owner.cookie,
      body: { name: 'Sai Kung Boat', defaultCurrency: 'HKD', preferredName: 'Skipper' },
    });
    const oldCode = grp.json.group.joinCode;

    // Rotate code
    const rotated = await reqJson(srv.baseUrl, `/api/groups/${grp.json.group.id}/rotate-code`, {
      method: 'POST',
      cookie: owner.cookie,
    });
    assert.equal(rotated.status, 200);
    const newCode = rotated.json.group.joinCode;
    assert.notEqual(newCode, oldCode);

    // Old code must return 404
    const verifyOld = await reqJson(srv.baseUrl, '/api/groups/verify-code', {
      method: 'POST',
      cookie: guest.cookie,
      body: { joinCode: oldCode },
    });
    assert.equal(verifyOld.status, 404);

    // New code joins cleanly
    const joinNew = await reqJson(srv.baseUrl, '/api/groups/join', {
      method: 'POST',
      cookie: guest.cookie,
      body: { joinCode: newCode, preferredName: 'GuestOne' },
    });
    assert.equal(joinNew.status, 200);

    // Add unsettled expense -> guest cannot leave yet
    await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: owner.cookie,
      body: {
        expenseType: 'group',
        groupId: grp.json.group.id,
        description: 'Boat Deposit',
        amountCents: 20000,
        currency: 'HKD',
        paidBy: owner.json.user.id,
        splitType: 'equal',
        participants: [{ userId: owner.json.user.id }, { userId: guest.json.user.id }],
      },
    });

    const leaveBlocked = await reqJson(srv.baseUrl, `/api/groups/${grp.json.group.id}/members/${guest.json.user.id}`, {
      method: 'DELETE',
      cookie: guest.cookie,
    });
    assert.equal(leaveBlocked.status, 400);

    // Settle up -> now guest leaves cleanly
    const settled = await reqJson(srv.baseUrl, '/api/settlements', {
      method: 'POST',
      cookie: guest.cookie,
      body: { mode: 'net', otherUserId: owner.json.user.id, paymentMethod: 'FPS' },
    });
    assert.equal(settled.status, 201);

    const leaveOk = await reqJson(srv.baseUrl, `/api/groups/${grp.json.group.id}/members/${guest.json.user.id}`, {
      method: 'DELETE',
      cookie: guest.cookie,
    });
    assert.equal(leaveOk.status, 200);

    const guestBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: guest.cookie });
    assert.equal(guestBoot.json.groups.length, 0);
  } finally {
    await srv.close();
  }
});

test('Daily Scenario 6: Admin registration lock, member deactivation revokes active cookie, and password reset', async () => {
  const srv = await startTestServer();
  try {
    const admin = await reqJson(srv.baseUrl, '/api/auth/login', { method: 'POST', body: { username: 'harry', password: '123' } });
    const member = await reqJson(srv.baseUrl, '/api/auth/login', { method: 'POST', body: { username: 'chloe', password: '123' } });

    // Non-admin blocked from admin controls
    const nonAdminLock = await reqJson(srv.baseUrl, '/api/admin/settings', {
      method: 'PATCH',
      cookie: member.cookie,
      body: { registrationLocked: true },
    });
    assert.equal(nonAdminLock.status, 403);

    // Admin locks registration
    const lockRes = await reqJson(srv.baseUrl, '/api/admin/settings', {
      method: 'PATCH',
      cookie: admin.cookie,
      body: { registrationLocked: true },
    });
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.json.settings.registrationLocked, true);

    // New registration blocked (403) while existing user still signs in (200)
    const blockedReg = await reqJson(srv.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'intruder', password: '123' },
    });
    assert.equal(blockedReg.status, 403);

    const existingStillLogsIn = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'chloe', password: '123' },
    });
    assert.equal(existingStillLogsIn.status, 200);

    // Admin deactivates Chloe -> her active cookie is immediately rejected!
    const disableRes = await reqJson(srv.baseUrl, `/api/admin/members/${member.json.user.id}`, {
      method: 'PATCH',
      cookie: admin.cookie,
      body: { isActive: false },
    });
    assert.equal(disableRes.status, 200);

    const disabledBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: member.cookie });
    assert.equal(disabledBoot.status, 401);

    // Reactivate & reset Chloe's password to single-char "9"
    await reqJson(srv.baseUrl, `/api/admin/members/${member.json.user.id}`, {
      method: 'PATCH',
      cookie: admin.cookie,
      body: { isActive: true },
    });
    const resetRes = await reqJson(srv.baseUrl, `/api/admin/members/${member.json.user.id}/reset-password`, {
      method: 'POST',
      cookie: admin.cookie,
      body: { newPassword: '9' },
    });
    assert.equal(resetRes.status, 200);

    const oldPwFail = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'chloe', password: '123' },
    });
    assert.equal(oldPwFail.status, 401);

    const newPwOk = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'chloe', password: '9' },
    });
    assert.equal(newPwOk.status, 200);
  } finally {
    await srv.close();
  }
});

test('Daily Scenario 7: Vercel /api/index?__path=... rewrite parity & malformed input guards', async () => {
  const srv = await startTestServer();
  try {
    // Vercel rewrite format: /api/index?__path=health and /api/index?__path=auth/status
    const health = await reqJson(srv.baseUrl, '/api/index?__path=health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);

    const status = await reqJson(srv.baseUrl, '/api/index?__path=auth/status');
    assert.equal(status.status, 200);
    assert.equal(status.json.authenticated, false);
    assert.equal(status.json.demoAccounts, undefined);

    // Invalid JSON returns clean 400 (never 500)
    const badJson = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      rawBody: '{not valid json',
    });
    assert.equal(badJson.status, 400);

    // Missing Google token returns clean 400
    const missingGoogle = await reqJson(srv.baseUrl, '/api/auth/google-token', {
      method: 'POST',
      body: {},
    });
    assert.equal(missingGoogle.status, 400);

    // Unknown API endpoint fails closed with 401 when unauthenticated, and 404 when authenticated
    const unknownUnauth = await reqJson(srv.baseUrl, '/api/does-not-exist');
    assert.equal(unknownUnauth.status, 401);

    const harry = await reqJson(srv.baseUrl, '/api/auth/login', { method: 'POST', body: { username: 'harry', password: '123' } });
    const unknownAuth = await reqJson(srv.baseUrl, '/api/does-not-exist', { cookie: harry.cookie });
    assert.equal(unknownAuth.status, 404);
  } finally {
    await srv.close();
  }
});

test('Daily Scenario 8: Frontend slow-network resilience, canonical redirect_uri & BFCache guards', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');

  assert.ok(html.includes('id="boot-loader"'), 'index.html must render boot loader splash');
  assert.ok(html.includes('id="btn-boot-retry"'), 'index.html must provide connection retry button');
  assert.ok(html.includes('id="offline-banner"'), 'index.html must provide offline banner');
  assert.ok(!html.includes('accounts.google.com/gsi/client'), 'index.html must not load broken GSI popup script');

  assert.ok(js.includes('function getCanonicalRedirectUri()'), 'app.js must canonicalize OAuth redirect_uri');
  assert.ok(js.includes('function withButtonLock('), 'app.js must lock mutating buttons against slow-network double-clicks');
  assert.ok(js.includes('function resetClientSession()'), 'app.js must reset all client state on logout');
  assert.ok(js.includes('new AbortController()'), 'app.js must enforce fetch timeout via AbortController');
  assert.ok(js.includes("addEventListener('pageshow'"), 'app.js must reset Google button on BFCache Back navigation');
  assert.ok(js.includes("addEventListener('offline'"), 'app.js must handle offline network state');
  assert.ok(js.includes("addEventListener('online'"), 'app.js must recover when back online');
  assert.ok(!js.includes('initTokenClient'), 'app.js must never call deprecated GSI initTokenClient');
});

test('Daily Scenario 9: Account-saved theme (system/light/dark), 30-min server-side FX auto-refresh TTL, minimal login & signed currency UI', async () => {
  const srv = await startTestServer();
  try {
    const harry = await reqJson(srv.baseUrl, '/api/auth/login', { method: 'POST', body: { username: 'harry', password: '123' } });
    const chloe = await reqJson(srv.baseUrl, '/api/auth/login', { method: 'POST', body: { username: 'chloe', password: '123' } });
    assert.equal(harry.json.user.preferredTheme, 'system');

    // Invalid theme rejected cleanly with 400
    const badTheme = await reqJson(srv.baseUrl, '/api/profile', {
      method: 'PATCH',
      cookie: harry.cookie,
      body: { preferredTheme: 'neon' },
    });
    assert.equal(badTheme.status, 400);

    // Save dark theme on Harry's account -> persists across bootstrap while Chloe remains system
    const setDark = await reqJson(srv.baseUrl, '/api/profile', {
      method: 'PATCH',
      cookie: harry.cookie,
      body: { preferredTheme: 'dark' },
    });
    assert.equal(setDark.status, 200);
    assert.equal(setDark.json.user.preferredTheme, 'dark');

    const harryBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: harry.cookie });
    const chloeBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: chloe.cookie });
    assert.equal(harryBoot.json.currentUser.preferredTheme, 'dark');
    assert.equal(chloeBoot.json.currentUser.preferredTheme, 'system');

    // Backdate FX fetchedAt by 31 minutes -> server auto-refreshes on next bootstrap
    const staleIso = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    srv.store.state.exchangeRates.fetchedAt = staleIso;
    const afterRefresh = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: harry.cookie });
    assert.equal(afterRefresh.status, 200);
    const refreshedTs = new Date(afterRefresh.json.exchangeRates.fetchedAt).getTime();
    const nextTs = new Date(afterRefresh.json.exchangeRates.nextRefreshAt).getTime();
    assert.ok(Date.now() - refreshedTs < 15000, 'Stale (>30 min) FX rates must auto-refresh server-side');
    assert.ok(
      Math.abs(nextTs - refreshedTs - 30 * 60 * 1000) < 2000,
      'nextRefreshAt must schedule +30 minutes ahead'
    );

    // UI assertions: minimal login page (no explanation panel), no HKD pill next to logo, theme toggle & anchored pointer
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const js = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    assert.equal(html.includes('auth-brand-panel'), false, 'Landing page must omit explanation panel');
    assert.equal(html.includes('class="auth-pillars"'), false, 'Landing page must omit marketing bullet pillars');
    assert.ok(html.includes('id="theme-toggle-group"'), 'Bottom-left theme toggle must exist');
    assert.ok(html.includes('id="onboarding-pointer"'), 'Anchored onboarding pointer must exist');
    assert.ok(html.includes('id="btn-mobile-new-group"'), 'Mobile topbar + New button must exist');
    assert.ok(js.includes('function formatSignedImpact('), 'app.js must implement signed +/- currency impact formatter');
    assert.equal(js.includes('you lent '), false, 'Expense ledger must use +/- green/red instead of "you lent"');
  } finally {
    await srv.close();
  }
});

test('Daily Scenario 10: v1.1 bilingual preferredLang persistence, onboarding language+theme confirmation, i18n parity, tooltips & scroll-lock', async () => {
  const srv = await startTestServer();
  try {
    // Register brand-new user -> verify onboarding PATCH persists displayName + preferredLang + preferredTheme atomically
    const reg = await reqJson(srv.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'hkfriend', password: '123' },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.user.needsDisplayNameConfirm, true);

    // Invalid language rejected with 400
    const badLang = await reqJson(srv.baseUrl, '/api/profile', {
      method: 'PATCH',
      cookie: reg.cookie,
      body: { preferredLang: 'fr' },
    });
    assert.equal(badLang.status, 400);

    // Confirm onboarding with zh-HK + dark theme + master name
    const setup = await reqJson(srv.baseUrl, '/api/profile', {
      method: 'PATCH',
      cookie: reg.cookie,
      body: {
        displayName: '阿明',
        confirmDisplayName: true,
        preferredLang: 'zh-HK',
        preferredTheme: 'dark',
      },
    });
    assert.equal(setup.status, 200);
    assert.equal(setup.json.user.displayName, '阿明');
    assert.equal(setup.json.user.needsDisplayNameConfirm, false);
    assert.equal(setup.json.user.preferredLang, 'zh-HK');
    assert.equal(setup.json.user.preferredTheme, 'dark');

    // Verify persistence across fresh bootstrap
    const boot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: reg.cookie });
    assert.equal(boot.status, 200);
    assert.equal(boot.json.currentUser.preferredLang, 'zh-HK');
    assert.equal(boot.json.currentUser.preferredTheme, 'dark');

    // Verify i18n EN / zh-HK key parity
    const { DICT } = await import('../public/i18n.js');
    const enKeys = Object.keys(DICT.en).sort();
    const zhKeys = Object.keys(DICT['zh-HK']).sort();
    assert.deepEqual(zhKeys, enKeys, 'zh-HK dictionary must have 100% key parity with EN dictionary');

    // Verify v1.1 HTML/CSS/JS invariants
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
    const js = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    assert.ok(html.includes('id="auth-lang-toggle"'), 'Login top-right language toggle must exist');
    assert.ok(html.includes('id="lang-toggle-group"'), 'Sidebar bottom-left language toggle must exist');
    assert.ok(html.includes('id="confirm-lang-group"'), 'Onboarding modal language toggle must exist');
    assert.ok(html.includes('id="confirm-theme-group"'), 'Onboarding modal theme toggle must exist');
    assert.ok(html.includes('class="tip-title"'), 'Section titles must support tap/hover tooltips');
    assert.ok(css.includes('body.modal-open'), 'CSS must lock background scrolling while modal is open');
    assert.ok(js.includes('ledger-row-clickable'), 'Expense rows must be tap-to-expand directly');
    assert.equal(js.includes('View splits'), false, 'Redundant "View splits" button must be removed');
  } finally {
    await srv.close();
  }
});

