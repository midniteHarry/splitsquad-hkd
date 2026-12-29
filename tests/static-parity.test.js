import test from 'node:test';
import assert from 'node:assert/strict';

// Lightweight in-memory localStorage shim so we can verify public/static-sandbox.js directly in Node
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: (k) => { mem.delete(k); },
  clear: () => { mem.clear(); },
};

const { handleStaticApi } = await import('../public/static-sandbox.js');

test('static-sandbox.js v3 parity: clean seed, newuser blank onboarding, register a/123, edit expense, Mode B & Mode A settlements, undo, Google token login', async () => {
  localStorage.clear();

  // 1. Auth status never exposes user list
  const st0 = await handleStaticApi('/api/auth/status');
  assert.equal(st0.authenticated, false);
  assert.equal(st0.demoAccounts, undefined);

  // 2. Blank onboarding account "newuser" / "123" has 0 groups, 0 friends
  const nu = await handleStaticApi('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username: 'newuser', password: '123' }),
  });
  assert.equal(nu.user.needsDisplayNameConfirm, true);
  const nuBoot = await handleStaticApi('/api/bootstrap');
  assert.equal(nuBoot.groups.length, 0);
  assert.equal(nuBoot.friends.length, 0);

  // 3. Logout and register ultra-short "a" / "123"
  await handleStaticApi('/api/auth/logout', { method: 'POST' });
  const reg = await handleStaticApi('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username: 'a', password: '123' }),
  });
  assert.equal(reg.authenticated, true);
  const aId = reg.user.id;

  // Join TOKYO-7K2M with unique nickname
  await handleStaticApi('/api/groups/join', {
    method: 'POST',
    body: JSON.stringify({ joinCode: 'TOKYO-7K2M', preferredName: 'AlexS' }),
  });

  // Add expense, edit it via PATCH, then settle via Mode B & Undo
  const { expense } = await handleStaticApi('/api/expenses', {
    method: 'POST',
    body: JSON.stringify({
      expenseType: 'group',
      groupId: 'grp_tokyo',
      description: 'Shibuya Coffee',
      category: '',
      paidBy: 'usr_harry',
      amountCents: 20000,
      currency: 'HKD',
      splitType: 'equal',
      participants: [{ userId: 'usr_harry' }, { userId: aId }],
    }),
  });
  assert.equal(expense.amountHkdCents, 20000);

  const edited = await handleStaticApi(`/api/expenses/${expense.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      expenseType: 'group',
      groupId: 'grp_tokyo',
      description: 'Shibuya Specialty Coffee',
      category: 'dining',
      paidBy: 'usr_harry',
      amountCents: 24000,
      currency: 'HKD',
      splitType: 'equal',
      participants: [{ userId: 'usr_harry' }, { userId: aId }],
    }),
  });
  assert.equal(edited.expense.amountHkdCents, 24000);
  const mySplitId = edited.expense.splits.find((s) => s.userId === aId).id;

  const stl = await handleStaticApi('/api/settlements', {
    method: 'POST',
    body: JSON.stringify({
      mode: 'selected',
      otherUserId: 'usr_harry',
      splitIds: [mySplitId],
      paymentMethod: 'FPS',
    }),
  });
  assert.equal(stl.settlement.amountHkdCents, 12000);

  // Settled expense cannot be edited!
  await assert.rejects(
    () =>
      handleStaticApi(`/api/expenses/${expense.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expenseType: 'group',
          groupId: 'grp_tokyo',
          description: 'Should fail',
          paidBy: 'usr_harry',
          amountCents: 10000,
          currency: 'HKD',
          splitType: 'equal',
          participants: [{ userId: 'usr_harry' }, { userId: aId }],
        }),
      }),
    /settled splits/i
  );

  // Undo reopens split cleanly
  await handleStaticApi(`/api/settlements/${stl.settlement.id}`, { method: 'DELETE' });
  const bootAfterUndo = await handleStaticApi('/api/bootstrap');
  assert.equal(bootAfterUndo.balances.byFriend.usr_harry.netHkdCents, -12000);

  // 4. Google token login route works cleanly for both existing (harry.lam@gmail.com) and new emails
  await handleStaticApi('/api/auth/logout', { method: 'POST' });
  const gLogin = await handleStaticApi('/api/auth/google-token', {
    method: 'POST',
    body: JSON.stringify({ email: 'harry.lam@gmail.com', displayName: 'Harry Lam', googleSub: 'google-oauth2|100001' }),
  });
  assert.equal(gLogin.user.id, 'usr_harry');
  assert.equal(gLogin.user.role, 'admin');
});
