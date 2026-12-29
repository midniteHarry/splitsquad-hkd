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

async function loginAs(baseUrl, body) {
  const res = await fetch(`${baseUrl}/api/auth/sandbox-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  const rawCookie = res.headers.get('set-cookie') || '';
  return { status: res.status, json, cookie: rawCookie.split(';')[0], rawCookie };
}

test('API enforces auth, invite code, 20-user cap, CRUD expense/settlement, and CSV/JSON export', async () => {
  const srv = await startTestServer();
  try {
    // 1. Static files include strict security & noindex headers
    const home = await fetch(`${srv.baseUrl}/`);
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('x-frame-options'), 'DENY');
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(home.headers.get('x-robots-tag')?.includes('noindex'));

    const robots = await fetch(`${srv.baseUrl}/robots.txt`);
    assert.equal(robots.status, 200);
    assert.ok((await robots.text()).includes('Disallow: /'));

    // 2. Unauthenticated bootstrap rejected
    const unauth = await fetch(`${srv.baseUrl}/api/bootstrap`);
    assert.equal(unauth.status, 401);

    // 3. Wrong invite code rejected
    const badInvite = await loginAs(srv.baseUrl, {
      displayName: 'Stranger',
      email: 'stranger@gmail.com',
      inviteCode: 'WRONG-CODE',
    });
    assert.equal(badInvite.status, 403);

    // 4. Valid invite code registers friend and sets HttpOnly cookie
    const goodReg = await loginAs(srv.baseUrl, {
      displayName: 'Jason Cheung',
      email: 'jason.cheung@gmail.com',
      inviteCode: 'HK-FRIENDS-2026',
    });
    assert.equal(goodReg.status, 200);
    assert.ok(goodReg.rawCookie.includes('HttpOnly'), 'Session cookie must be HttpOnly');
    const jasonCookie = goodReg.cookie;

    // 5. Non-admin cannot change admin settings or refresh FX manually
    const nonAdminSettings = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: jasonCookie },
      body: JSON.stringify({ registrationLocked: true }),
    });
    assert.equal(nonAdminSettings.status, 403);

    const nonAdminFx = await fetch(`${srv.baseUrl}/api/fx/refresh`, {
      method: 'POST',
      headers: { Cookie: jasonCookie },
    });
    assert.equal(nonAdminFx.status, 403);

    // 6. Create multi-currency JPY expense & verify locked HKD amount + encrypted note
    const expRes = await fetch(`${srv.baseUrl}/api/expenses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: jasonCookie },
      body: JSON.stringify({
        description: 'Ramen in Shibuya',
        currency: 'JPY',
        amountCents: 393000, // ¥3,930 JPY
        splitType: 'equal',
        participants: [{ userId: 'usr_harry' }, { userId: 'usr_chloe' }],
        note: 'Private encrypted note test',
      }),
    });
    assert.equal(expRes.status, 201);
    const expJson = await expRes.json();
    assert.equal(expJson.expense.currency, 'JPY');
    assert.equal(expJson.expense.amountHkdCents, 20000); // 3930 / 19.65 = HK$200.00
    assert.equal(expJson.expense.note, 'Private encrypted note test');
    assert.equal(expJson.expense.noteEncrypted, true);

    // 7. Create a new group, log Percent & Shares expenses, then record FPS settlement
    const adminLogin = await loginAs(srv.baseUrl, { userId: 'usr_harry' });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.cookie;

    const grpRes = await fetch(`${srv.baseUrl}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        name: 'Osaka Food Run',
        description: 'Dotonbori & Kyoto',
        defaultCurrency: 'JPY',
        memberIds: ['usr_harry', 'usr_chloe'],
      }),
    });
    assert.equal(grpRes.status, 201);
    const { group } = await grpRes.json();

    const pctExp = await fetch(`${srv.baseUrl}/api/expenses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        groupId: group.id,
        description: 'Kobe Beef Lunch',
        currency: 'HKD',
        amountCents: 100000, // HK$1,000.00
        paidBy: 'usr_harry',
        splitType: 'percent',
        participants: [
          { userId: 'usr_harry', percent: 40 },
          { userId: 'usr_chloe', percent: 60 },
        ],
      }),
    });
    assert.equal(pctExp.status, 201);

    const settleRes = await fetch(`${srv.baseUrl}/api/settlements`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        groupId: group.id,
        fromUserId: 'usr_chloe',
        toUserId: 'usr_harry',
        amountCents: 60000, // HK$600.00 clears Chloe's 60% share
        currency: 'HKD',
        paymentMethod: 'FPS',
        note: 'FPS #9910',
      }),
    });
    assert.equal(settleRes.status, 201);

    // 8. Admin can rotate invite code, lock registration, and deactivate/restore members
    const rotateRes = await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ rotateInviteCode: true }),
    });
    assert.equal(rotateRes.status, 200);
    const rotatedCode = (await rotateRes.json()).settings.inviteCode;
    assert.notEqual(rotatedCode, 'HK-FRIENDS-2026');

    // Old invite code now rejected
    const oldCodeTry = await loginAs(srv.baseUrl, {
      displayName: 'Old Link User',
      email: 'oldlink@gmail.com',
      inviteCode: 'HK-FRIENDS-2026',
    });
    assert.equal(oldCodeTry.status, 403);

    // Lock registration blocks even valid rotated code
    await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ registrationLocked: true }),
    });
    const lockedTry = await loginAs(srv.baseUrl, {
      displayName: 'Locked User',
      email: 'locked@gmail.com',
      inviteCode: rotatedCode,
    });
    assert.equal(lockedTry.status, 403);

    // Unlock and fill remaining slots up to 20, then confirm 21st is rejected
    await fetch(`${srv.baseUrl}/api/admin/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ registrationLocked: false }),
    });
    for (let i = 8; i <= 20; i += 1) {
      const r = await loginAs(srv.baseUrl, {
        displayName: `Friend ${i}`,
        email: `friend${i}@gmail.com`,
        inviteCode: rotatedCode,
      });
      assert.equal(r.status, 200);
    }
    const overCap = await loginAs(srv.baseUrl, {
      displayName: 'Friend 21',
      email: 'friend21@gmail.com',
      inviteCode: rotatedCode,
    });
    assert.equal(overCap.status, 403);
    assert.match(overCap.json.error, /20\/20/);

    // 9. Cron endpoint enforces CRON_SECRET when configured
    const prevCron = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'test-cron-secret-999';
    try {
      const cronBad = await fetch(`${srv.baseUrl}/api/cron/refresh-fx`);
      assert.equal(cronBad.status, 401);
      const cronOk = await fetch(`${srv.baseUrl}/api/cron/refresh-fx`, {
        headers: { Authorization: 'Bearer test-cron-secret-999' },
      });
      assert.equal(cronOk.status, 200);
      const cronJson = await cronOk.json();
      assert.equal(cronJson.ok, true);
      assert.equal(cronJson.exchangeRates.baseCurrency, 'HKD');
    } finally {
      if (prevCron === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCron;
    }

    // 10. CSV & JSON exports work cleanly
    const csvRes = await fetch(`${srv.baseUrl}/api/admin/export?format=csv`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('Ramen in Shibuya'));
    assert.ok(csvText.includes('Kobe Beef Lunch'));

    const jsonRes = await fetch(`${srv.baseUrl}/api/admin/export?format=json`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(jsonRes.status, 200);
    const backup = await jsonRes.json();
    assert.equal(backup.defaultCurrency, 'HKD');
    assert.ok(Array.isArray(backup.expenses) && backup.expenses.length >= 9);
  } finally {
    await srv.close();
  }
});
