import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server.js';
import { SandboxStore } from '../lib/store.js';

async function startTestServer() {
  const store = new SandboxStore({ persistPath: null });
  const server = createAppServer({ storeOverride: store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    store,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function reqJson(baseUrl, path, { method = 'GET', cookie = '', body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  const rawCookie = res.headers.get('set-cookie') || '';
  return { status: res.status, json, cookie: rawCookie.split(';')[0], rawCookie };
}

test('v2 end-to-end: short username/pw ("a"/"123"), onboarding, group isolation, unique nicknames, 1-on-1 friend, dual settlements & undo, admin-only controls', async () => {
  const srv = await startTestServer();
  try {
    // 0. Public auth status must NEVER leak a list of registered users
    const pubStatus = await reqJson(srv.baseUrl, '/api/auth/status');
    assert.equal(pubStatus.status, 200);
    assert.equal(pubStatus.json.demoAccounts, undefined, 'Unauthenticated status must never expose any user list');

    // 1. Register with ultra-short username "a" & password "123" (no length restriction!)
    const reg = await reqJson(srv.baseUrl, '/api/auth/register', {
      method: 'POST',
      body: { username: 'a', password: '123' },
    });
    assert.equal(reg.status, 201);
    assert.ok(reg.rawCookie.includes('HttpOnly'));
    assert.equal(reg.json.user.needsDisplayNameConfirm, true);
    assert.equal(reg.json.user.role, 'member');
    const aCookie = reg.cookie;
    const aUserId = reg.json.user.id;

    // Confirm 1-step Master Display Name
    const confirm = await reqJson(srv.baseUrl, '/api/profile', {
      method: 'PATCH',
      cookie: aCookie,
      body: { displayName: 'Alex Tsang', confirmDisplayName: true },
    });
    assert.equal(confirm.status, 200);
    assert.equal(confirm.json.user.displayName, 'Alex Tsang');
    assert.equal(confirm.json.user.needsDisplayNameConfirm, false);

    // 2. Brand-new user has blank dashboard: 0 groups, 0 friends, and adminData === null!
    const bootBlank = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: aCookie });
    assert.equal(bootBlank.status, 200);
    assert.equal(bootBlank.json.groups.length, 0);
    assert.equal(bootBlank.json.friends.length, 0);
    assert.equal(bootBlank.json.adminData, null, 'Non-admin must NOT receive adminData');

    // Non-admin blocked from admin endpoints
    const nonAdminExport = await fetch(`${srv.baseUrl}/api/admin/export?format=csv`, { headers: { Cookie: aCookie } });
    assert.equal(nonAdminExport.status, 403);

    // 3. Join "Tokyo Winter Trip" via Group Join Code "TOKYO-7K2M"
    const verify = await reqJson(srv.baseUrl, '/api/groups/verify-code', {
      method: 'POST',
      cookie: aCookie,
      body: { joinCode: 'TOKYO-7K2M' },
    });
    assert.equal(verify.status, 200);
    assert.equal(verify.json.group.name, 'Tokyo Winter Trip');

    // Duplicate nickname ("harry" case-insensitive) rejected with 409!
    const dupNick = await reqJson(srv.baseUrl, '/api/groups/join', {
      method: 'POST',
      cookie: aCookie,
      body: { joinCode: 'TOKYO-7K2M', preferredName: 'harry' },
    });
    assert.equal(dupNick.status, 409);

    // Unique nickname "AlexTK" succeeds!
    const joined = await reqJson(srv.baseUrl, '/api/groups/join', {
      method: 'POST',
      cookie: aCookie,
      body: { joinCode: 'TOKYO-7K2M', preferredName: 'AlexTK' },
    });
    assert.equal(joined.status, 200);

    // Verify group isolation + auto-friends discovery (never exposes login usernames!)
    const bootAfterJoin = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: aCookie });
    assert.equal(bootAfterJoin.json.groups.length, 1);
    assert.equal(bootAfterJoin.json.groups[0].id, 'grp_tokyo');
    assert.equal(bootAfterJoin.json.friends.length, 4); // Harry, Chloe, Marcus, Vivian (NOT Kelvin or Tiffany!)
    const harryFriend = bootAfterJoin.json.friends.find((f) => f.id === 'usr_harry');
    assert.equal(harryFriend.displayName, 'Harry Lam');
    assert.equal(harryFriend.username, undefined, 'Friend payload must never expose login username');
    assert.equal(harryFriend.sharedGroups[0].preferredName, 'Harry');

    // 4. Add Group expense with empty optional category & reject non-group member
    const badGroupExp = await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: aCookie,
      body: {
        expenseType: 'group',
        groupId: 'grp_tokyo',
        description: 'Invalid stranger split',
        amountCents: 20000,
        currency: 'HKD',
        splitType: 'equal',
        participants: [{ userId: aUserId }, { userId: 'usr_kelvin' }], // Kelvin is NOT in Tokyo!
      },
    });
    assert.equal(badGroupExp.status, 400);

    // Create 2 items where Harry pays for Alex (HK$150 each) + 1 1-on-1 item where Alex pays for Harry (HK$100)
    const exp1 = await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: aCookie,
      body: {
        expenseType: 'group',
        groupId: 'grp_tokyo',
        description: 'Shinjuku Ramen #1',
        category: '', // Default optional empty
        paidBy: 'usr_harry',
        amountCents: 30000, // HK$300 split equally => Alex owes Harry HK$150
        currency: 'HKD',
        splitType: 'equal',
        participants: [{ userId: 'usr_harry' }, { userId: aUserId }],
      },
    });
    assert.equal(exp1.status, 201);
    assert.equal(exp1.json.expense.category, '');
    const split1Id = exp1.json.expense.splits.find((s) => s.userId === aUserId).id;

    const exp2 = await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: aCookie,
      body: {
        expenseType: 'group',
        groupId: 'grp_tokyo',
        description: 'Shinjuku Ramen #2',
        paidBy: 'usr_harry',
        amountCents: 30000, // Alex owes Harry HK$150
        currency: 'HKD',
        splitType: 'equal',
        participants: [{ userId: 'usr_harry' }, { userId: aUserId }],
      },
    });
    assert.equal(exp2.status, 201);

    // 1-on-1 Friend expense: Alex pays HK$200 equally with Harry => Harry owes Alex HK$100
    const exp3 = await reqJson(srv.baseUrl, '/api/expenses', {
      method: 'POST',
      cookie: aCookie,
      body: {
        expenseType: 'friend',
        description: 'Airport Coffee 1-on-1',
        paidBy: aUserId,
        amountCents: 20000,
        currency: 'HKD',
        splitType: 'equal',
        participants: [{ userId: aUserId }, { userId: 'usr_harry' }],
      },
    });
    assert.equal(exp3.status, 201);
    assert.equal(exp3.json.expense.groupId, null);

    // Cannot leave Tokyo group while unsettled balance exists!
    const badLeave = await reqJson(srv.baseUrl, `/api/groups/grp_tokyo/members/${aUserId}`, {
      method: 'DELETE',
      cookie: aCookie,
    });
    assert.equal(badLeave.status, 400);

    // Verify balances before settling: Alex owes Harry HK$300, Harry owes Alex HK$100 => net = -HK$200
    const bootBeforeSettle = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: aCookie });
    assert.equal(bootBeforeSettle.json.balances.byFriend.usr_harry.netHkdCents, -20000);

    // 5. MODE B: Selected Transaction Settlement — settle ONLY split1Id (HK$150)
    const selStl = await reqJson(srv.baseUrl, '/api/settlements', {
      method: 'POST',
      cookie: aCookie,
      body: {
        mode: 'selected',
        otherUserId: 'usr_harry',
        splitIds: [split1Id],
        paymentMethod: 'FPS',
      },
    });
    assert.equal(selStl.status, 201);
    assert.equal(selStl.json.settlement.amountHkdCents, 15000);

    // Verify ONLY split1 was cleared; Ramen #2 (HK$150) AND Harry's HK$100 1-on-1 remain untouched => net = -HK$50
    const bootAfterSelected = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: aCookie });
    const fbAfterSel = bootAfterSelected.json.balances.byFriend.usr_harry;
    assert.equal(fbAfterSel.iOweThemHkdCents, 15000);
    assert.equal(fbAfterSel.theyOweMeHkdCents, 10000);
    assert.equal(fbAfterSel.netHkdCents, -5000);

    // 6. MODE A: Net Settlement — settles remaining HK$150 - HK$100 = HK$50 and clears ALL remaining pending splits!
    const netStl = await reqJson(srv.baseUrl, '/api/settlements', {
      method: 'POST',
      cookie: aCookie,
      body: {
        mode: 'net',
        otherUserId: 'usr_harry',
        paymentMethod: 'PayMe',
      },
    });
    assert.equal(netStl.status, 201);
    assert.equal(netStl.json.settlement.amountHkdCents, 5000);
    assert.equal(netStl.json.settlement.settledSplitIds.length, 2);

    const bootAfterNet = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: aCookie });
    assert.equal(bootAfterNet.json.balances.myNetHkdCents, 0);

    // Now Alex has HK$0.00 balance in Tokyo group — leaving is allowed!
    // Wait: first test Undo Settlement reopens those 2 splits cleanly
    const undo = await reqJson(srv.baseUrl, `/api/settlements/${netStl.json.settlement.id}`, {
      method: 'DELETE',
      cookie: aCookie,
    });
    assert.equal(undo.status, 200);
    assert.equal(undo.json.restoredCount, 2);

    const bootAfterUndo = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: aCookie });
    assert.equal(bootAfterUndo.json.balances.byFriend.usr_harry.netHkdCents, -5000);

    // 7. Admin login ("harry" / "123") sees adminData, auditLogs, and can reset Alex's password!
    const adminLogin = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'harry', password: '123' },
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.cookie;

    const adminBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: adminCookie });
    assert.ok(adminBoot.json.adminData && Array.isArray(adminBoot.json.adminData.auditLogs));
    assert.ok(adminBoot.json.adminData.allUsers.length >= 7);

    const pwReset = await reqJson(srv.baseUrl, `/api/admin/members/${aUserId}/reset-password`, {
      method: 'POST',
      cookie: adminCookie,
      body: { newPassword: '9' },
    });
    assert.equal(pwReset.status, 200);

    // Alex can now sign in with new password "9"
    const reLogin = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'a', password: '9' },
    });
    assert.equal(reLogin.status, 200);
  } finally {
    await srv.close();
  }
});

test('v3 features: Edit Expense (PATCH) guards, morning reset accounts (harry nicknames + blank newuser), and Google token validation', async () => {
  const srv = await startTestServer();
  try {
    // 1. Health endpoint reports v3
    const health = await reqJson(srv.baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.version, 3);

    // 2. Google token route rejects missing token with 400
    const badGoogle = await reqJson(srv.baseUrl, '/api/auth/google-token', {
      method: 'POST',
      body: {},
    });
    assert.equal(badGoogle.status, 400);

    // 3. Blank onboarding test account "newuser" / "123" starts with 0 groups & 0 friends
    const nuLogin = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'newuser', password: '123' },
    });
    assert.equal(nuLogin.status, 200);
    assert.equal(nuLogin.json.user.needsDisplayNameConfirm, true);

    const nuBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: nuLogin.cookie });
    assert.equal(nuBoot.json.groups.length, 0);
    assert.equal(nuBoot.json.friends.length, 0);
    assert.equal(nuBoot.json.adminData, null);

    // 4. Admin "harry" / "123" has 3 groups with distinct nicknames: Harry, LamLam, H
    const harryLogin = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'harry', password: '123' },
    });
    assert.equal(harryLogin.status, 200);
    const harryCookie = harryLogin.cookie;
    const harryBoot = await reqJson(srv.baseUrl, '/api/bootstrap', { cookie: harryCookie });
    const nickByGroup = Object.fromEntries(
      harryBoot.json.groups.map((g) => [g.joinCode, g.members.find((m) => m.userId === 'usr_harry')?.preferredName])
    );
    assert.equal(nickByGroup['TOKYO-7K2M'], 'Harry');
    assert.equal(nickByGroup['HKEAT-4M9P'], 'LamLam');
    assert.equal(nickByGroup['JUNK-8R2Q'], 'H');

    // 5. Edit unsettled expense (exp_7) succeeds via PATCH /api/expenses/:id
    const editOk = await reqJson(srv.baseUrl, '/api/expenses/exp_7', {
      method: 'PATCH',
      cookie: harryCookie,
      body: {
        expenseType: 'friend',
        description: 'Badminton Court + New Shuttlecocks',
        paidBy: 'usr_vivian',
        amountCents: 30000, // HK$300 -> HK$150 each
        currency: 'HKD',
        splitType: 'equal',
        participants: [{ userId: 'usr_harry' }, { userId: 'usr_vivian' }],
        note: 'Updated with Yonex feather shuttles',
      },
    });
    assert.equal(editOk.status, 200);
    assert.equal(editOk.json.expense.description, 'Badminton Court + New Shuttlecocks');
    assert.equal(editOk.json.expense.amountHkdCents, 30000);
    assert.equal(editOk.json.expense.note, 'Updated with Yonex feather shuttles');

    // 6. Edit settled expense (exp_4, where Marcus's split is settled by stl_1) rejected with 409!
    const editSettled = await reqJson(srv.baseUrl, '/api/expenses/exp_4', {
      method: 'PATCH',
      cookie: harryCookie,
      body: {
        expenseType: 'group',
        groupId: 'grp_hk_eats',
        description: 'Tamper settled hotpot',
        paidBy: 'usr_harry',
        amountCents: 100000,
        currency: 'HKD',
        splitType: 'equal',
        participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }],
      },
    });
    assert.equal(editSettled.status, 409);

    // 7. Non-creator / non-payer / non-admin ("chloe") cannot edit Kelvin's Sai Kung expense (403)
    const chloeLogin = await reqJson(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { username: 'chloe', password: '123' },
    });
    const editForbidden = await reqJson(srv.baseUrl, '/api/expenses/exp_5', {
      method: 'PATCH',
      cookie: chloeLogin.cookie,
      body: {
        expenseType: 'group',
        groupId: 'grp_saikung',
        description: 'Unauthorized edit',
        paidBy: 'usr_kelvin',
        amountCents: 10000,
        currency: 'HKD',
        splitType: 'equal',
        participants: [{ userId: 'usr_harry' }, { userId: 'usr_kelvin' }],
      },
    });
    assert.equal(editForbidden.status, 403);
  } finally {
    await srv.close();
  }
});
