/* ============================================================================
   SplitSquad HKD — Client Application (Zero-Dependency ES Module)
   ============================================================================ */

import { downloadStaticBackup, handleStaticApi } from './static-sandbox.js';

const state = {
  authStatus: null,
  bootstrap: null,
  staticFallback: false,
  activeView: 'overview',
  selectedGroupId: 'all', // 'all' | 'direct' | groupId
  transferMode: 'simplified', // 'simplified' | 'detailed'
  displayCurrency: 'HKD',
  expandedExpenseIds: new Set(),
  splitType: 'equal',
  splitInputs: {}, // userId -> { checked, value }
};

const CATEGORY_LABELS = {
  dining: 'Dining & Drinks',
  stay: 'Flights & Stay',
  transport: 'Transport',
  entertainment: 'Entertainment',
  groceries: 'Groceries',
  shopping: 'Shopping',
  utilities: 'Utilities',
  other: 'Other',
};

const CATEGORY_ICONS = {
  dining: '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>',
  stay: '<path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/><path d="M9 20v-6h6v6"/>',
  transport: '<rect x="3" y="6" width="18" height="11" rx="2"/><circle cx="7.5" cy="17.5" r="1.5"/><circle cx="16.5" cy="17.5" r="1.5"/><path d="M3 11h18"/>',
  entertainment: '<circle cx="12" cy="12" r="9"/><polygon points="10 8 16 12 10 16 10 8"/>',
  groceries: '<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  shopping: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>',
  utilities: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  other: '<circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
};

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, type = 'ok') {
  const container = $('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3400);
}

async function apiFetch(url, options = {}) {
  if (state.staticFallback) {
    return handleStaticApi(url, options);
  }
  try {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const contentType = res.headers.get('content-type') || '';
    if (url === '/api/auth/status' && (res.status === 404 || !contentType.includes('application/json'))) {
      state.staticFallback = true;
      return handleStaticApi(url, options);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  } catch (err) {
    if (url === '/api/auth/status') {
      state.staticFallback = true;
      return handleStaticApi(url, options);
    }
    throw err;
  }
}

function getCurrencyMeta(code) {
  const list = state.bootstrap?.currencies || state.authStatus?.currencies || [];
  return list.find((c) => c.code === code) || { code: 'HKD', symbol: 'HK$', decimals: 2, name: 'Hong Kong Dollar' };
}

function getRatesMap() {
  return state.bootstrap?.exchangeRates?.rates || { HKD: 1 };
}

function convertFromHkdCents(hkdCents, targetCode) {
  if (!targetCode || targetCode === 'HKD') return hkdCents;
  const perHkd = Number(getRatesMap()[targetCode]);
  if (!Number.isFinite(perHkd) || perHkd <= 0) return hkdCents;
  return Math.round(hkdCents * perHkd);
}

function getRateToHkd(code) {
  if (!code || code === 'HKD') return 1;
  const perHkd = Number(getRatesMap()[code]);
  if (!Number.isFinite(perHkd) || perHkd <= 0) return 1;
  return 1 / perHkd;
}

function formatCents(cents, code = 'HKD') {
  const meta = getCurrencyMeta(code);
  const sign = cents < 0 ? '-' : '';
  const major = Math.abs(cents) / 100;
  return `${sign}${meta.symbol}${major.toLocaleString('en-HK', {
    minimumFractionDigits: meta.decimals,
    maximumFractionDigits: meta.decimals,
  })}`;
}

function formatDisplayFromHkd(hkdCents) {
  const converted = convertFromHkdCents(hkdCents, state.displayCurrency);
  return formatCents(converted, state.displayCurrency);
}

function formatShortDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return d.toLocaleDateString('en-HK', { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-HK', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function renderAvatarHtml(user, sizeClass = '') {
  if (!user) return `<div class="avatar ${sizeClass}" style="background:#64748b">?</div>`;
  if (user.avatarUrl) {
    return `<div class="avatar ${sizeClass}"><img src="${escapeHtml(user.avatarUrl)}" alt="${escapeHtml(user.displayName)}"></div>`;
  }
  return `<div class="avatar ${sizeClass}" style="background:${escapeHtml(user.avatarColor || '#0F5C43')}">${escapeHtml(user.avatarInitials || 'FR')}</div>`;
}

// ----------------------------------------------------------------------------
// Client-side Balance & Debt Simplification (for instant Group Scoping)
// ----------------------------------------------------------------------------
function computeScopedBalances() {
  const { users, expenses, settlements } = state.bootstrap;
  const scope = state.selectedGroupId;

  const filteredExpenses = expenses.filter((e) => {
    if (scope === 'all') return true;
    if (scope === 'direct') return !e.groupId;
    return e.groupId === scope;
  });

  const filteredSettlements = settlements.filter((s) => {
    if (scope === 'all') return true;
    if (scope === 'direct') return !s.groupId;
    return s.groupId === scope;
  });

  const netBalances = {};
  for (const u of users) netBalances[u.id] = 0;

  const pairMap = new Map();
  const addPairDelta = (creditor, debtor, cents) => {
    if (creditor === debtor || cents === 0) return;
    if (creditor < debtor) {
      const k = `${creditor}::${debtor}`;
      pairMap.set(k, (pairMap.get(k) || 0) + cents);
    } else {
      const k = `${debtor}::${creditor}`;
      pairMap.set(k, (pairMap.get(k) || 0) - cents);
    }
  };

  let totalSpendHkdCents = 0;

  for (const exp of filteredExpenses) {
    totalSpendHkdCents += exp.amountHkdCents;
    netBalances[exp.paidBy] = (netBalances[exp.paidBy] || 0) + exp.amountHkdCents;
    for (const sp of exp.splits) {
      netBalances[sp.userId] = (netBalances[sp.userId] || 0) - sp.owedHkdCents;
      addPairDelta(exp.paidBy, sp.userId, sp.owedHkdCents);
    }
  }

  for (const st of filteredSettlements) {
    netBalances[st.fromUserId] = (netBalances[st.fromUserId] || 0) + st.amountHkdCents;
    netBalances[st.toUserId] = (netBalances[st.toUserId] || 0) - st.amountHkdCents;
    addPairDelta(st.fromUserId, st.toUserId, st.amountHkdCents);
  }

  const pairwiseTransfers = [];
  for (const [key, delta] of pairMap.entries()) {
    if (delta === 0) continue;
    const [u1, u2] = key.split('::');
    if (delta > 0) pairwiseTransfers.push({ fromUserId: u2, toUserId: u1, amountHkdCents: delta });
    else pairwiseTransfers.push({ fromUserId: u1, toUserId: u2, amountHkdCents: -delta });
  }
  pairwiseTransfers.sort((a, b) => b.amountHkdCents - a.amountHkdCents);

  // Greedy min-cash-flow simplification
  const creditors = [];
  const debtors = [];
  for (const [userId, cents] of Object.entries(netBalances)) {
    if (cents > 0) creditors.push({ userId, amount: cents });
    else if (cents < 0) debtors.push({ userId, amount: -cents });
  }

  const simplifiedTransfers = [];
  while (creditors.length > 0 && debtors.length > 0) {
    creditors.sort((a, b) => b.amount - a.amount || a.userId.localeCompare(b.userId));
    debtors.sort((a, b) => b.amount - a.amount || a.userId.localeCompare(b.userId));
    const c = creditors[0];
    const d = debtors[0];
    const amt = Math.min(c.amount, d.amount);
    if (amt > 0) simplifiedTransfers.push({ fromUserId: d.userId, toUserId: c.userId, amountHkdCents: amt });
    c.amount -= amt;
    d.amount -= amt;
    if (c.amount === 0) creditors.shift();
    if (d.amount === 0) debtors.shift();
  }

  return {
    filteredExpenses,
    filteredSettlements,
    netBalances,
    pairwiseTransfers,
    simplifiedTransfers,
    totalSpendHkdCents,
  };
}

// ----------------------------------------------------------------------------
// Auth Flow & Bootstrapping
// ----------------------------------------------------------------------------
async function init() {
  bindStaticEvents();

  // Check if returning from Supabase Google OAuth redirect (#access_token=...)
  if (window.location.hash && window.location.hash.includes('access_token=')) {
    const hashParams = new URLSearchParams(window.location.hash.slice(1));
    const accessToken = hashParams.get('access_token');
    if (accessToken) {
      window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
      try {
        const storedInvite = sessionStorage.getItem('ss_pending_invite') || new URLSearchParams(window.location.search).get('invite') || '';
        await apiFetch('/api/auth/supabase-exchange', {
          method: 'POST',
          body: JSON.stringify({ accessToken, inviteCode: storedInvite }),
        });
        sessionStorage.removeItem('ss_pending_invite');
      } catch (err) {
        showAuthError(err.message);
      }
    }
  }

  const status = await apiFetch('/api/auth/status');
  state.authStatus = status;

  if (status.authenticated) {
    await loadApp();
  } else {
    renderAuthGate(status);
  }
}

function showAuthError(msg) {
  const el = $('auth-error-msg');
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
  } else {
    el.textContent = msg;
    el.classList.remove('hidden');
  }
}

function renderAuthGate(status) {
  $('app-view').classList.add('hidden');
  $('auth-view').classList.remove('hidden');

  const pct = Math.min(100, Math.round((status.activeUsers / status.maxUsers) * 100));
  $('auth-capacity-label').textContent = `${status.activeUsers} / ${status.maxUsers} slots`;
  $('auth-capacity-fill').style.width = `${pct}%`;

  const urlInvite = new URLSearchParams(window.location.search).get('invite') || '';
  const banner = $('auth-mode-banner');

  if (status.mode === 'supabase') {
    banner.textContent = 'Production Mode · Supabase PostgreSQL RLS + Google OAuth';
    banner.className = 'mode-banner';
    $('auth-live-panel').classList.remove('hidden');
    $('auth-sandbox-panel').classList.add('hidden');
    if (urlInvite) $('live-invite-code').value = urlInvite;
  } else {
    banner.textContent = 'Interactive Prototype · HKD Sandbox (Connect Supabase on Vercel for live OAuth)';
    banner.className = 'mode-banner sandbox';
    $('auth-live-panel').classList.add('hidden');
    $('auth-sandbox-panel').classList.remove('hidden');

    if (status.demoInviteHint) {
      $('reg-invite-hint').textContent = `(sandbox code: ${status.demoInviteHint})`;
      $('reg-invite').value = urlInvite || status.demoInviteHint;
    }

    const listEl = $('sandbox-account-list');
    listEl.innerHTML = (status.demoAccounts || [])
      .map(
        (acc) => `
      <button type="button" class="sandbox-account-btn" data-login-uid="${escapeHtml(acc.id)}">
        ${renderAvatarHtml(acc)}
        <div class="sandbox-account-info">
          <strong>${escapeHtml(acc.displayName)}</strong>
          <span>${escapeHtml(acc.email)}</span>
        </div>
        <span class="role-chip ${acc.role === 'admin' ? 'admin' : ''}">${acc.role === 'admin' ? 'Admin' : 'Friend'}</span>
      </button>
    `
      )
      .join('');

    listEl.querySelectorAll('[data-login-uid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        showAuthError('');
        try {
          await apiFetch('/api/auth/sandbox-login', {
            method: 'POST',
            body: JSON.stringify({ userId: btn.dataset.loginUid }),
          });
          await loadApp();
        } catch (err) {
          showAuthError(err.message);
        }
      });
    });
  }
}

async function loadApp() {
  const data = await apiFetch('/api/bootstrap');
  state.bootstrap = data;
  state.displayCurrency = data.currentUser?.preferredCurrency || 'HKD';

  $('auth-view').classList.add('hidden');
  $('app-view').classList.remove('hidden');

  populateStaticSelectors();
  renderAll();
}

function populateStaticSelectors() {
  const currencies = state.bootstrap.currencies || [];
  const optsHtml = currencies
    .map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.code)} (${escapeHtml(c.symbol)})</option>`)
    .join('');

  const displaySel = $('display-currency-select');
  displaySel.innerHTML = currencies.map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.code)}</option>`).join('');
  displaySel.value = state.displayCurrency;

  $('expense-currency-filter').innerHTML =
    '<option value="all">All Currencies</option>' +
    currencies.map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.code)}</option>`).join('');

  $('exp-currency').innerHTML = optsHtml;
  $('stl-currency').innerHTML = optsHtml;
  $('grp-currency').innerHTML = optsHtml;
  $('conv-from').innerHTML = currencies
    .filter((c) => c.code !== 'HKD')
    .map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.code)} — ${escapeHtml(c.name)}</option>`)
    .join('');
  $('conv-from').value = 'JPY';
}

// ----------------------------------------------------------------------------
// Main Render Orchestrator
// ----------------------------------------------------------------------------
function renderAll() {
  if (!state.bootstrap) return;
  const { currentUser, groups, expenses } = state.bootstrap;

  // Profile footer
  $('current-user-avatar').outerHTML = renderAvatarHtml(currentUser, 'sm').replace('class="avatar sm"', 'id="current-user-avatar" class="avatar sm"');
  $('current-user-name').textContent = currentUser.displayName;
  $('current-user-email').textContent = currentUser.email;
  $('nav-expense-count').textContent = String(expenses.length);

  // Sidebar groups
  const groupsEl = $('sidebar-groups');
  const items = [
    { id: 'all', name: 'All Groups & Splits', meta: '' },
    ...groups.map((g) => ({ id: g.id, name: g.name, meta: g.defaultCurrency })),
    { id: 'direct', name: 'Direct 1-on-1 Splits', meta: '' },
  ];
  groupsEl.innerHTML = items
    .map(
      (item) => `
    <button type="button" class="group-item ${state.selectedGroupId === item.id ? 'active' : ''}" data-group-id="${escapeHtml(item.id)}">
      <span class="group-name-wrap">
        <span class="group-dot"></span>
        <span>${escapeHtml(item.name)}</span>
      </span>
      ${item.meta ? `<span class="tag-pill mono">${escapeHtml(item.meta)}</span>` : ''}
    </button>
  `
    )
    .join('');

  groupsEl.querySelectorAll('[data-group-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedGroupId = btn.dataset.groupId;
      if (state.activeView !== 'overview' && state.activeView !== 'expenses') {
        switchView('overview');
      } else {
        renderAll();
      }
      closeMobileSidebar();
    });
  });

  // Topbar headings
  const viewTitles = {
    overview: 'Overview',
    expenses: 'Expenses & Settlements',
    fx: 'Weekly FX Rates',
    activity: 'Activity Audit Log',
    admin: 'Friends & Security',
  };
  $('page-title').textContent = viewTitles[state.activeView] || 'Overview';

  if (state.activeView === 'overview' || state.activeView === 'expenses') {
    if (state.selectedGroupId === 'all') {
      $('page-subtitle').textContent = `All groups & direct splits · Base HKD (displaying in ${state.displayCurrency})`;
    } else if (state.selectedGroupId === 'direct') {
      $('page-subtitle').textContent = `Direct 1-on-1 friend splits · Displaying in ${state.displayCurrency}`;
    } else {
      const grp = groups.find((g) => g.id === state.selectedGroupId);
      $('page-subtitle').textContent = grp ? `${grp.name} — ${grp.description || 'Shared group'}` : 'Group Ledger';
    }
  } else if (state.activeView === 'fx') {
    $('page-subtitle').textContent = 'Automated weekly Monday 00:00 UTC HKD currency feed';
  } else if (state.activeView === 'activity') {
    $('page-subtitle').textContent = 'Append-only ledger & authentication audit trail';
  } else if (state.activeView === 'admin') {
    $('page-subtitle').textContent = 'Invite-only access control, encryption status & ledger backups';
  }

  // Render active view
  renderOverview();
  renderExpensesView();
  renderFxView();
  renderAuditView();
  renderAdminView();
}

function renderOverview() {
  const { currentUser, users, exchangeRates } = state.bootstrap;
  const usersById = Object.fromEntries(users.map((u) => [u.id, u]));
  const scoped = computeScopedBalances();

  const myNet = scoped.netBalances[currentUser.id] || 0;
  let owedToMe = 0;
  let iOwe = 0;
  for (const t of scoped.simplifiedTransfers) {
    if (t.toUserId === currentUser.id) owedToMe += t.amountHkdCents;
    if (t.fromUserId === currentUser.id) iOwe += t.amountHkdCents;
  }

  const netEl = $('kpi-net-balance');
  netEl.textContent = (myNet > 0 ? '+' : '') + formatDisplayFromHkd(myNet);
  netEl.className = `kpi-value mono ${myNet > 0 ? 'positive' : myNet < 0 ? 'negative' : ''}`;
  $('kpi-net-note').textContent =
    myNet > 0 ? 'Friends owe you net' : myNet < 0 ? 'You owe friends net' : 'You are completely settled up';

  $('kpi-owed-to-you').textContent = formatDisplayFromHkd(owedToMe);
  $('kpi-you-owe').textContent = formatDisplayFromHkd(iOwe);
  $('kpi-total-spend').textContent = formatDisplayFromHkd(scoped.totalSpendHkdCents);
  $('kpi-fx-stamp').textContent = `FX synced ${formatShortDate(exchangeRates.fetchedAt)}`;
  $('balances-currency-tag').textContent = state.displayCurrency;

  // Transfers list (simplified vs detailed)
  const transfers = state.transferMode === 'simplified' ? scoped.simplifiedTransfers : scoped.pairwiseTransfers;
  const transfersEl = $('transfers-list');
  if (transfers.length === 0) {
    transfersEl.innerHTML = '<div class="empty-state">Everyone is settled up in this view.</div>';
  } else {
    transfersEl.innerHTML = transfers
      .map((t) => {
        const from = usersById[t.fromUserId];
        const to = usersById[t.toUserId];
        const involvesMe = t.fromUserId === currentUser.id || t.toUserId === currentUser.id;
        return `
        <div class="transfer-row ${involvesMe ? 'involves-me' : ''}">
          <div class="transfer-parties">
            ${renderAvatarHtml(from, 'sm')}
            <div class="transfer-text">
              <strong>${escapeHtml(from?.displayName || 'Friend')}</strong> pays <strong>${escapeHtml(to?.displayName || 'Friend')}</strong>
            </div>
          </div>
          <div class="transfer-right">
            <span class="transfer-amount mono ${t.toUserId === currentUser.id ? 'positive' : t.fromUserId === currentUser.id ? 'negative' : ''}">
              ${escapeHtml(formatDisplayFromHkd(t.amountHkdCents))}
            </span>
            <button type="button" class="btn btn-secondary btn-sm" data-quick-settle="${escapeHtml(t.fromUserId)}|${escapeHtml(t.toUserId)}|${t.amountHkdCents}">
              Settle
            </button>
          </div>
        </div>
      `;
      })
      .join('');

    transfersEl.querySelectorAll('[data-quick-settle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [fromId, toId, hkdCents] = btn.dataset.quickSettle.split('|');
        openSettleModal({ fromUserId: fromId, toUserId: toId, amountHkdCents: Number(hkdCents) });
      });
    });
  }

  // Friend Net Balances
  const sortedUsers = [...users]
    .filter((u) => u.isActive)
    .sort((a, b) => (scoped.netBalances[b.id] || 0) - (scoped.netBalances[a.id] || 0));

  $('member-balances-list').innerHTML = sortedUsers
    .map((u) => {
      const bal = scoped.netBalances[u.id] || 0;
      const cls = bal > 0 ? 'pos' : bal < 0 ? 'neg' : 'zero';
      const label = bal > 0 ? 'gets back' : bal < 0 ? 'owes' : 'settled';
      return `
      <div class="member-balance-row">
        <div class="member-balance-left">
          ${renderAvatarHtml(u, 'sm')}
          <div>
            <strong>${escapeHtml(u.displayName)}${u.id === currentUser.id ? ' (You)' : ''}</strong>
            <span>${label}</span>
          </div>
        </div>
        <span class="balance-badge ${cls}">${bal > 0 ? '+' : ''}${escapeHtml(formatDisplayFromHkd(bal))}</span>
      </div>
    `;
    })
    .join('');

  // Recent expenses (top 5)
  renderExpenseListInto($('recent-expenses-list'), scoped.filteredExpenses.slice(0, 5));
}

function renderExpensesView() {
  const scoped = computeScopedBalances();
  const query = ($('expense-search')?.value || '').trim().toLowerCase();
  const catFilter = $('expense-category-filter')?.value || 'all';
  const curFilter = $('expense-currency-filter')?.value || 'all';
  const usersById = Object.fromEntries(state.bootstrap.users.map((u) => [u.id, u]));

  const filtered = scoped.filteredExpenses.filter((exp) => {
    if (catFilter !== 'all' && exp.category !== catFilter) return false;
    if (curFilter !== 'all' && exp.currency !== curFilter) return false;
    if (query) {
      const payerName = (usersById[exp.paidBy]?.displayName || '').toLowerCase();
      const hay = `${exp.description} ${payerName} ${exp.note || ''} ${exp.currency}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const sumHkd = filtered.reduce((acc, e) => acc + e.amountHkdCents, 0);
  $('expenses-table-summary').textContent = `${filtered.length} expense${filtered.length === 1 ? '' : 's'} totaling ${formatDisplayFromHkd(sumHkd)}`;
  renderExpenseListInto($('all-expenses-list'), filtered);

  // Settlements list
  const stEl = $('all-settlements-list');
  if (scoped.filteredSettlements.length === 0) {
    stEl.innerHTML = '<div class="empty-state">No settlements recorded yet in this view.</div>';
  } else {
    stEl.innerHTML = scoped.filteredSettlements
      .map((s) => {
        const from = usersById[s.fromUserId];
        const to = usersById[s.toUserId];
        return `
        <div class="ledger-item">
          <div class="ledger-row">
            <div class="ledger-left">
              <span class="cat-badge settlement">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
              </span>
              <div class="ledger-title-wrap">
                <div class="ledger-title">
                  ${escapeHtml(from?.displayName || 'Friend')} settled with ${escapeHtml(to?.displayName || 'Friend')}
                  <span class="tag-pill">${escapeHtml(s.paymentMethod)}</span>
                </div>
                <div class="ledger-meta">${escapeHtml(formatShortDate(s.settledAt))}${s.note ? ` · Note: ${escapeHtml(s.note)}` : ''}</div>
              </div>
            </div>
            <div class="ledger-right">
              <div class="ledger-amounts">
                <strong class="mono positive">${escapeHtml(formatDisplayFromHkd(s.amountHkdCents))}</strong>
                ${s.currency !== 'HKD' ? `<span class="mono">${escapeHtml(formatCents(s.amountCents, s.currency))}</span>` : '<span class="mono">Settled in HKD</span>'}
              </div>
            </div>
          </div>
        </div>
      `;
      })
      .join('');
  }
}

function renderExpenseListInto(container, list) {
  if (!list || list.length === 0) {
    container.innerHTML = '<div class="empty-state">No expenses match this filter yet. Click "+ Add Expense" to log one.</div>';
    return;
  }

  const { users, groups, currentUser } = state.bootstrap;
  const usersById = Object.fromEntries(users.map((u) => [u.id, u]));
  const groupsById = Object.fromEntries(groups.map((g) => [g.id, g]));

  container.innerHTML = list
    .map((exp) => {
      const payer = usersById[exp.paidBy];
      const grp = exp.groupId ? groupsById[exp.groupId] : null;
      const mySplit = exp.splits.find((s) => s.userId === currentUser.id);
      let myImpactText = 'Not involved';
      let myImpactClass = 'muted';
      if (exp.paidBy === currentUser.id) {
        const lent = exp.amountHkdCents - (mySplit?.owedHkdCents || 0);
        myImpactText = `You lent ${formatDisplayFromHkd(lent)}`;
        myImpactClass = 'positive';
      } else if (mySplit && mySplit.owedHkdCents > 0) {
        myImpactText = `You owe ${formatDisplayFromHkd(mySplit.owedHkdCents)}`;
        myImpactClass = 'negative';
      }

      const isExpanded = state.expandedExpenseIds.has(exp.id);
      const canDelete = exp.createdBy === currentUser.id || exp.paidBy === currentUser.id || currentUser.role === 'admin';
      const iconPath = CATEGORY_ICONS[exp.category] || CATEGORY_ICONS.other;

      return `
      <div class="ledger-item" data-expense-card="${escapeHtml(exp.id)}">
        <div class="ledger-row">
          <div class="ledger-left" style="cursor:pointer" data-toggle-exp="${escapeHtml(exp.id)}">
            <span class="cat-badge" title="${escapeHtml(CATEGORY_LABELS[exp.category] || 'Expense')}">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">${iconPath}</svg>
            </span>
            <div class="ledger-title-wrap">
              <div class="ledger-title">
                <span>${escapeHtml(exp.description)}</span>
                ${grp ? `<span class="tag-pill">${escapeHtml(grp.name)}</span>` : '<span class="tag-pill">Direct 1-on-1</span>'}
                ${exp.currency !== 'HKD' ? `<span class="tag-pill fx mono">${escapeHtml(exp.currency)} locked</span>` : ''}
                ${exp.noteEncrypted ? '<span class="tag-pill enc">Encrypted note</span>' : ''}
              </div>
              <div class="ledger-meta">
                ${escapeHtml(formatShortDate(exp.expenseDate))} · Paid by <strong>${escapeHtml(payer?.displayName || 'Friend')}</strong> · ${escapeHtml(exp.splitType)} split (${exp.splits.length} friends)
              </div>
            </div>
          </div>
          <div class="ledger-right">
            <div class="ledger-amounts">
              <strong class="mono">${escapeHtml(formatCents(exp.amountCents, exp.currency))}</strong>
              <span class="mono">${exp.currency !== 'HKD' ? `≈ ${escapeHtml(formatCents(exp.amountHkdCents, 'HKD'))}` : 'HKD'}</span>
            </div>
            <div class="ledger-amounts" style="min-width:120px">
              <strong class="mono ${myImpactClass}" style="font-size:12.5px">${escapeHtml(myImpactText)}</strong>
              <span><button type="button" class="text-btn" style="padding:0;font-size:11.5px" data-toggle-exp="${escapeHtml(exp.id)}">${isExpanded ? 'Hide split' : 'View split'}</button></span>
            </div>
          </div>
        </div>
        ${
          isExpanded
            ? `
          <div class="ledger-splits-detail">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap">
              <span class="muted">Locked FX: <strong class="mono">1 ${escapeHtml(exp.currency)} = HK$${Number(exp.fxRateToHkd).toFixed(5)}</strong></span>
              ${canDelete ? `<button type="button" class="btn btn-danger-ghost" data-delete-exp="${escapeHtml(exp.id)}">Delete Expense</button>` : ''}
            </div>
            <div class="splits-grid">
              ${exp.splits
                .map((s) => {
                  const u = usersById[s.userId];
                  return `<span class="split-chip">${escapeHtml(u?.displayName || 'Friend')}: <strong class="mono">${escapeHtml(formatCents(s.owedHkdCents, 'HKD'))}</strong></span>`;
                })
                .join('')}
            </div>
            ${exp.note ? `<div class="encrypted-note-line"><strong>AES-256-GCM Note:</strong> ${escapeHtml(exp.note)}</div>` : ''}
          </div>
        `
            : ''
        }
      </div>
    `;
    })
    .join('');

  container.querySelectorAll('[data-toggle-exp]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.toggleExp;
      if (state.expandedExpenseIds.has(id)) state.expandedExpenseIds.delete(id);
      else state.expandedExpenseIds.add(id);
      renderOverview();
      renderExpensesView();
    });
  });

  container.querySelectorAll('[data-delete-exp]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.deleteExp;
      if (!window.confirm('Delete this expense? Balances will recalculate immediately and an audit log entry will be recorded.')) {
        return;
      }
      try {
        await apiFetch(`/api/expenses/${encodeURIComponent(id)}`, { method: 'DELETE' });
        state.expandedExpenseIds.delete(id);
        showToast('Expense deleted and balances updated.');
        await loadApp();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

function renderFxView() {
  const { exchangeRates, currencies, currentUser } = state.bootstrap;
  $('fx-meta-line').textContent = `${exchangeRates.source} · Last synced ${formatDateTime(exchangeRates.fetchedAt)} · Next cron ${formatShortDate(exchangeRates.nextRefreshAt)}`;

  const refreshBtn = $('btn-refresh-fx');
  if (currentUser.role !== 'admin') {
    refreshBtn.disabled = true;
    refreshBtn.title = 'Admin only';
  } else {
    refreshBtn.disabled = false;
    refreshBtn.title = 'Fetch latest HKD rates now';
  }

  $('fx-rates-grid').innerHTML = currencies
    .map((c) => {
      const perHkd = Number(exchangeRates.rates[c.code] || 1);
      const toHkd = c.code === 'HKD' ? 1 : 1 / perHkd;
      return `
      <div class="fx-card ${c.code === 'HKD' ? 'base' : ''}">
        <div class="fx-card-top">
          <span class="fx-code mono">${escapeHtml(c.code)}</span>
          <span class="fx-name">${escapeHtml(c.name)}</span>
        </div>
        <div class="fx-rate-line mono">1 HKD = ${perHkd.toFixed(c.decimals === 0 ? 2 : 4)} ${escapeHtml(c.code)}</div>
        <div class="fx-inverse mono">1 ${escapeHtml(c.code)} = HK$${toHkd.toFixed(4)}</div>
      </div>
    `;
    })
    .join('');

  updateConverterPreview();
}

function updateConverterPreview() {
  const amt = Number($('conv-amount')?.value || 0);
  const code = $('conv-from')?.value || 'JPY';
  const rateToHkd = getRateToHkd(code);
  const hkdCents = Math.round(amt * 100 * rateToHkd);
  $('conv-output').textContent = formatCents(hkdCents, 'HKD');
  $('conv-rate-detail').textContent = `1 ${code} = HK$${rateToHkd.toFixed(5)} (1 HKD = ${Number(getRatesMap()[code] || 1).toFixed(4)} ${code})`;
}

function renderAuditView() {
  const logs = state.bootstrap.auditLogs || [];
  const el = $('audit-log-list');
  if (logs.length === 0) {
    el.innerHTML = '<div class="empty-state">No audit activity yet.</div>';
    return;
  }
  el.innerHTML = logs
    .map(
      (a) => `
    <div class="audit-row">
      <div>
        <span class="audit-action mono">${escapeHtml(a.action)}</span>
        <span>${escapeHtml(a.summary)}</span>
      </div>
      <span class="audit-time mono">${escapeHtml(formatDateTime(a.createdAt))}</span>
    </div>
  `
    )
    .join('');
}

function renderAdminView() {
  const { currentUser, users, settings, securityStatus } = state.bootstrap;
  const activeCount = users.filter((u) => u.isActive).length;
  const isAdmin = currentUser.role === 'admin';

  $('admin-cap-text').textContent = String(settings.maxUsers);
  $('member-roster-summary').textContent = `${activeCount} of ${settings.maxUsers} friend slots active · Hard-enforced in PostgreSQL trigger`;

  const lockBadge = $('admin-lock-badge');
  if (settings.registrationLocked) {
    lockBadge.textContent = 'Registration Locked';
    lockBadge.className = 'status-pill locked';
  } else {
    lockBadge.textContent = 'Open with Invite Link';
    lockBadge.className = 'status-pill';
  }

  if (isAdmin) {
    $('admin-controls-body').classList.remove('hidden');
    $('non-admin-notice').classList.add('hidden');
    const basePath = `${window.location.origin}${window.location.pathname}`;
    const inviteUrl = `${basePath}?invite=${encodeURIComponent(settings.inviteCode || '')}`;
    $('invite-link-input').value = inviteUrl;
    $('btn-toggle-lock').textContent = settings.registrationLocked ? 'Unlock Registration' : 'Lock Registration';
  } else {
    $('admin-controls-body').classList.add('hidden');
    $('non-admin-notice').classList.remove('hidden');
  }

  // Security posture list
  const checks = [
    { label: 'Transport Security', detail: 'TLS 1.3 + HSTS + strict CSP headers', status: 'Enforced' },
    { label: 'Field-Level Encryption', detail: 'Private notes & Phase-2 Discord IDs', status: securityStatus.encryptionCipher },
    { label: 'Session Cookies', detail: 'HttpOnly, SameSite=Lax, signed token', status: 'HMAC-SHA256' },
    { label: 'Database Isolation', detail: 'PostgreSQL Row-Level Security + 20-user trigger', status: securityStatus.supabaseConnected ? 'Live RLS' : 'Schema Ready' },
    { label: 'Search Engine Privacy', detail: 'robots.txt + X-Robots-Tag: noindex, nofollow', status: 'Blocked' },
  ];
  $('security-checklist').innerHTML = checks
    .map(
      (c) => `
    <li>
      <div>
        <strong>${escapeHtml(c.label)}</strong>
        <div class="muted" style="font-size:12px">${escapeHtml(c.detail)}</div>
      </div>
      <span class="sec-ok">${escapeHtml(c.status)}</span>
    </li>
  `
    )
    .join('');

  // Roster table
  $('roster-tbody').innerHTML = users
    .map(
      (u) => `
    <tr>
      <td>
        <div class="roster-user-cell">
          ${renderAvatarHtml(u, 'sm')}
          <div>
            <strong>${escapeHtml(u.displayName)}</strong>
            <div class="mono muted" style="font-size:11px">${escapeHtml(u.id)}</div>
          </div>
        </div>
      </td>
      <td class="mono" style="font-size:12.5px">${escapeHtml(u.email)}</td>
      <td><span class="role-chip ${u.role === 'admin' ? 'admin' : ''}">${escapeHtml(u.role)}</span></td>
      <td class="mono">${u.loginCount}</td>
      <td class="mono" style="font-size:12px">${escapeHtml(formatDateTime(u.lastLoginAt))}</td>
      <td><span class="status-pill ${u.isActive ? '' : 'locked'}" style="font-size:11px;padding:2px 8px">${u.isActive ? 'Active' : 'Disabled'}</span></td>
      <td>
        ${
          isAdmin && u.id !== currentUser.id
            ? `<button type="button" class="btn btn-secondary btn-sm" data-toggle-member="${escapeHtml(u.id)}" data-next-active="${u.isActive ? 'false' : 'true'}">${u.isActive ? 'Disable' : 'Restore'}</button>`
            : '<span class="muted">—</span>'
        }
      </td>
    </tr>
  `
    )
    .join('');

  $('roster-tbody').querySelectorAll('[data-toggle-member]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await apiFetch(`/api/admin/members/${encodeURIComponent(btn.dataset.toggleMember)}`, {
          method: 'PATCH',
          body: JSON.stringify({ isActive: btn.dataset.nextActive === 'true' }),
        });
        showToast('Member access updated.');
        await loadApp();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

// ----------------------------------------------------------------------------
// Modals: Add Expense, Settle Up, New Group
// ----------------------------------------------------------------------------
function openModal(id) {
  $(id).classList.remove('hidden');
}

function closeModal(id) {
  $(id).classList.add('hidden');
}

function openAddExpenseModal() {
  const { users, groups, currentUser } = state.bootstrap;
  const activeUsers = users.filter((u) => u.isActive);

  $('exp-desc').value = '';
  $('exp-amount').value = '';
  $('exp-note').value = '';
  $('exp-date').value = new Date().toISOString().slice(0, 10);
  $('exp-form-error').classList.add('hidden');

  // Groups dropdown
  $('exp-group').innerHTML =
    '<option value="">Direct 1-on-1 (No Group)</option>' +
    groups.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`).join('');

  if (state.selectedGroupId !== 'all' && state.selectedGroupId !== 'direct') {
    $('exp-group').value = state.selectedGroupId;
    const grp = groups.find((g) => g.id === state.selectedGroupId);
    $('exp-currency').value = grp?.defaultCurrency || 'HKD';
  } else {
    $('exp-group').value = '';
    $('exp-currency').value = 'HKD';
  }

  // Paid by dropdown
  $('exp-paid-by').innerHTML = activeUsers
    .map((u) => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.displayName)}${u.id === currentUser.id ? ' (You)' : ''}</option>`)
    .join('');
  $('exp-paid-by').value = currentUser.id;

  // Initialize participants based on selected group
  state.splitType = 'equal';
  updateSplitTabUI();
  resetParticipantsForSelectedGroup();
  updateExpenseFxPreview();
  openModal('modal-expense');
  $('exp-desc').focus();
}

function resetParticipantsForSelectedGroup() {
  const { users, groups } = state.bootstrap;
  const activeUsers = users.filter((u) => u.isActive);
  const grpId = $('exp-group').value;
  const grp = groups.find((g) => g.id === grpId);
  const defaultChecked = grp ? new Set(grp.memberIds) : new Set(activeUsers.map((u) => u.id));

  state.splitInputs = {};
  for (const u of activeUsers) {
    state.splitInputs[u.id] = {
      checked: defaultChecked.has(u.id),
      value: state.splitType === 'shares' ? 1 : '',
    };
  }
  renderSplitParticipants();
}

function updateSplitTabUI() {
  $('split-type-tabs').querySelectorAll('[data-split]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.split === state.splitType);
  });
}

function renderSplitParticipants() {
  const activeUsers = state.bootstrap.users.filter((u) => u.isActive);
  const listEl = $('split-participants-list');
  const currency = $('exp-currency').value || 'HKD';
  const amountMajor = Number($('exp-amount').value || 0);
  const amountCents = Math.round(amountMajor * 100);

  const checkedUsers = activeUsers.filter((u) => state.splitInputs[u.id]?.checked);

  listEl.innerHTML = activeUsers
    .map((u) => {
      const entry = state.splitInputs[u.id] || { checked: false, value: '' };
      let rightControl = '';
      if (state.splitType === 'equal') {
        const shareCents = entry.checked && checkedUsers.length > 0 ? Math.round(amountCents / checkedUsers.length) : 0;
        rightControl = `<span class="split-participant-preview mono">${entry.checked ? escapeHtml(formatCents(shareCents, currency)) : '—'}</span>`;
      } else {
        const placeholder = state.splitType === 'exact' ? '0.00' : state.splitType === 'percent' ? '%' : '1';
        const step = state.splitType === 'shares' ? '0.5' : '0.01';
        rightControl = `
          <input type="number" class="split-participant-input mono" data-split-val="${escapeHtml(u.id)}"
            value="${escapeHtml(entry.value)}" placeholder="${placeholder}" step="${step}" min="0" ${entry.checked ? '' : 'disabled'}>
        `;
      }
      return `
      <div class="split-participant-row">
        <label>
          <input type="checkbox" data-split-check="${escapeHtml(u.id)}" ${entry.checked ? 'checked' : ''}>
          <span>${escapeHtml(u.displayName)}</span>
        </label>
        ${rightControl}
      </div>
    `;
    })
    .join('');

  listEl.querySelectorAll('[data-split-check]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const uid = cb.dataset.splitCheck;
      state.splitInputs[uid] = state.splitInputs[uid] || { checked: false, value: '' };
      state.splitInputs[uid].checked = cb.checked;
      if (cb.checked && state.splitType === 'shares' && !state.splitInputs[uid].value) {
        state.splitInputs[uid].value = 1;
      }
      renderSplitParticipants();
    });
  });

  listEl.querySelectorAll('[data-split-val]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const uid = inp.dataset.splitVal;
      state.splitInputs[uid].value = inp.value;
      updateSplitValidationBar();
    });
  });

  updateSplitValidationBar();
}

function updateSplitValidationBar() {
  const bar = $('split-validation-bar');
  const activeUsers = state.bootstrap.users.filter((u) => u.isActive);
  const checked = activeUsers.filter((u) => state.splitInputs[u.id]?.checked);
  const currency = $('exp-currency').value || 'HKD';
  const amountCents = Math.round(Number($('exp-amount').value || 0) * 100);

  if (checked.length === 0) {
    bar.innerHTML = '<span class="negative">Select at least 1 friend</span><span></span>';
    return;
  }

  if (state.splitType === 'equal') {
    const each = checked.length ? Math.round(amountCents / checked.length) : 0;
    bar.innerHTML = `<span class="positive">Equal across ${checked.length} friends</span><span class="mono">~${escapeHtml(formatCents(each, currency))} / person</span>`;
  } else if (state.splitType === 'exact') {
    const entered = checked.reduce((acc, u) => acc + Math.round(Number(state.splitInputs[u.id]?.value || 0) * 100), 0);
    const diff = amountCents - entered;
    const ok = amountCents > 0 && diff === 0;
    bar.innerHTML = `<span class="${ok ? 'positive' : 'negative'}">${ok ? 'Exact match' : `Remaining: ${escapeHtml(formatCents(diff, currency))}`}</span><span class="mono">Entered ${escapeHtml(formatCents(entered, currency))}</span>`;
  } else if (state.splitType === 'percent') {
    const sumPct = checked.reduce((acc, u) => acc + Number(state.splitInputs[u.id]?.value || 0), 0);
    const ok = Math.abs(sumPct - 100) <= 0.01;
    bar.innerHTML = `<span class="${ok ? 'positive' : 'negative'}">${ok ? '100% allocated' : `${(100 - sumPct).toFixed(2)}% remaining`}</span><span class="mono">Total ${sumPct.toFixed(2)}%</span>`;
  } else if (state.splitType === 'shares') {
    const sumShares = checked.reduce((acc, u) => acc + Number(state.splitInputs[u.id]?.value || 0), 0);
    bar.innerHTML = `<span class="${sumShares > 0 ? 'positive' : 'negative'}">${sumShares > 0 ? `Total ${sumShares} shares` : 'Enter positive shares'}</span><span class="mono">${checked.length} friends</span>`;
  }
}

function updateExpenseFxPreview() {
  const code = $('exp-currency').value || 'HKD';
  const amount = Number($('exp-amount').value || 0);
  const strip = $('exp-fx-preview');
  if (code === 'HKD' || amount <= 0) {
    strip.classList.add('hidden');
    return;
  }
  const rateToHkd = getRateToHkd(code);
  const hkdCents = Math.round(amount * 100 * rateToHkd);
  strip.classList.remove('hidden');
  strip.innerHTML = `Locks to <strong class="mono">${escapeHtml(formatCents(hkdCents, 'HKD'))}</strong> at weekly rate <span class="mono">1 ${escapeHtml(code)} = HK$${rateToHkd.toFixed(5)}</span>`;
}

function openSettleModal(prefill = {}) {
  const activeUsers = state.bootstrap.users.filter((u) => u.isActive);
  const opts = activeUsers.map((u) => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.displayName)}</option>`).join('');
  $('stl-from').innerHTML = opts;
  $('stl-to').innerHTML = opts;

  $('stl-from').value = prefill.fromUserId || state.bootstrap.currentUser.id;
  const fallbackTo = activeUsers.find((u) => u.id !== $('stl-from').value)?.id || activeUsers[0]?.id;
  $('stl-to').value = prefill.toUserId || fallbackTo;
  $('stl-currency').value = 'HKD';
  $('stl-amount').value = prefill.amountHkdCents ? (prefill.amountHkdCents / 100).toFixed(2) : '';
  $('stl-note').value = '';
  $('stl-form-error').classList.add('hidden');
  openModal('modal-settle');
}

function openNewGroupModal() {
  const activeUsers = state.bootstrap.users.filter((u) => u.isActive);
  $('grp-name').value = '';
  $('grp-desc').value = '';
  $('grp-currency').value = 'HKD';
  $('grp-form-error').classList.add('hidden');

  $('grp-members-checklist').innerHTML = activeUsers
    .map(
      (u) => `
    <label class="check-card">
      <input type="checkbox" value="${escapeHtml(u.id)}" checked>
      <span>${escapeHtml(u.displayName)}</span>
    </label>
  `
    )
    .join('');
  openModal('modal-group');
  $('grp-name').focus();
}

// ----------------------------------------------------------------------------
// Event Wiring
// ----------------------------------------------------------------------------
function switchView(view) {
  state.activeView = view;
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('hidden', sec.id !== `view-${view}`);
  });
  renderAll();
  closeMobileSidebar();
}

function closeMobileSidebar() {
  $('sidebar').classList.remove('open');
  $('sidebar-backdrop').classList.add('hidden');
}

function bindStaticEvents() {
  // Auth tabs (Sandbox mode)
  $('tab-existing-google').addEventListener('click', () => {
    $('tab-existing-google').classList.add('active');
    $('tab-register-google').classList.remove('active');
    $('sandbox-existing-view').classList.remove('hidden');
    $('sandbox-register-form').classList.add('hidden');
    showAuthError('');
  });
  $('tab-register-google').addEventListener('click', () => {
    $('tab-register-google').classList.add('active');
    $('tab-existing-google').classList.remove('active');
    $('sandbox-register-form').classList.remove('hidden');
    $('sandbox-existing-view').classList.add('hidden');
    showAuthError('');
  });

  // Sandbox registration submit
  $('sandbox-register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    showAuthError('');
    try {
      await apiFetch('/api/auth/sandbox-login', {
        method: 'POST',
        body: JSON.stringify({
          displayName: $('reg-name').value.trim(),
          email: $('reg-email').value.trim(),
          inviteCode: $('reg-invite').value.trim(),
        }),
      });
      showToast('Welcome to SplitSquad HKD!');
      await loadApp();
    } catch (err) {
      showAuthError(err.message);
    }
  });

  // Live Supabase Google OAuth button
  $('btn-google-oauth').addEventListener('click', () => {
    if (!state.authStatus?.supabaseUrl) return;
    const invite = $('live-invite-code').value.trim();
    if (invite) sessionStorage.setItem('ss_pending_invite', invite);
    const redirectTo = `${window.location.origin}/`;
    const authUrl = `${state.authStatus.supabaseUrl}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectTo)}`;
    window.location.href = authUrl;
  });

  // Sidebar navigation
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  $('btn-view-all-expenses').addEventListener('click', () => switchView('expenses'));
  $('btn-open-sidebar').addEventListener('click', () => {
    $('sidebar').classList.add('open');
    $('sidebar-backdrop').classList.remove('hidden');
  });
  $('btn-close-sidebar').addEventListener('click', closeMobileSidebar);
  $('sidebar-backdrop').addEventListener('click', closeMobileSidebar);

  // Display currency selector
  $('display-currency-select').addEventListener('change', async (e) => {
    state.displayCurrency = e.target.value;
    renderAll();
    try {
      await apiFetch('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ preferredCurrency: state.displayCurrency }),
      });
    } catch {
      // Non-fatal preference save
    }
  });

  // Sign out
  $('btn-logout').addEventListener('click', async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' });
    state.bootstrap = null;
    const status = await apiFetch('/api/auth/status');
    state.authStatus = status;
    renderAuthGate(status);
    showToast('Signed out.');
  });

  // Transfer mode segmented control
  $('btn-mode-simplified').addEventListener('click', () => {
    state.transferMode = 'simplified';
    $('btn-mode-simplified').classList.add('active');
    $('btn-mode-detailed').classList.remove('active');
    renderOverview();
  });
  $('btn-mode-detailed').addEventListener('click', () => {
    state.transferMode = 'detailed';
    $('btn-mode-detailed').classList.add('active');
    $('btn-mode-simplified').classList.remove('active');
    renderOverview();
  });

  // Expense filters
  $('expense-search').addEventListener('input', renderExpensesView);
  $('expense-category-filter').addEventListener('change', renderExpensesView);
  $('expense-currency-filter').addEventListener('change', renderExpensesView);

  // FX converter & refresh
  $('conv-amount').addEventListener('input', updateConverterPreview);
  $('conv-from').addEventListener('change', updateConverterPreview);
  $('btn-refresh-fx').addEventListener('click', async () => {
    const btn = $('btn-refresh-fx');
    btn.disabled = true;
    btn.textContent = 'Refreshing…';
    try {
      await apiFetch('/api/fx/refresh', { method: 'POST' });
      showToast('Weekly HKD exchange rates refreshed.');
      await loadApp();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Refresh Rates Now';
    }
  });

  // Admin actions
  $('btn-copy-invite').addEventListener('click', async () => {
    const val = $('invite-link-input').value;
    try {
      await navigator.clipboard.writeText(val);
      showToast('Invite link copied to clipboard.');
    } catch {
      $('invite-link-input').select();
      showToast('Invite link selected — press Ctrl+C to copy.');
    }
  });

  $('btn-toggle-lock').addEventListener('click', async () => {
    try {
      const nextLocked = !state.bootstrap.settings.registrationLocked;
      await apiFetch('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ registrationLocked: nextLocked }),
      });
      showToast(nextLocked ? 'New friend registration locked.' : 'Registration unlocked.');
      await loadApp();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('btn-rotate-invite').addEventListener('click', async () => {
    if (!window.confirm('Rotate the group invite code? The previous invite link will stop working for new friends.')) return;
    try {
      await apiFetch('/api/admin/settings', {
        method: 'PATCH',
        body: JSON.stringify({ rotateInviteCode: true }),
      });
      showToast('Invite code rotated.');
      await loadApp();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  $('btn-export-csv').addEventListener('click', (e) => {
    if (state.staticFallback) {
      e.preventDefault();
      downloadStaticBackup('csv');
      showToast('CSV ledger backup downloaded.');
    }
  });

  $('btn-export-json').addEventListener('click', (e) => {
    if (state.staticFallback) {
      e.preventDefault();
      downloadStaticBackup('json');
      showToast('JSON ledger backup downloaded.');
    }
  });

  // Modal openers & closers
  $('btn-open-add-expense').addEventListener('click', openAddExpenseModal);
  $('btn-open-settle').addEventListener('click', () => openSettleModal());
  $('btn-open-new-group').addEventListener('click', openNewGroupModal);

  document.querySelectorAll('.modal-close').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll('.modal-overlay').forEach((overlay) => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal(overlay.id);
    });
  });

  // Expense modal dynamic interactions
  $('exp-group').addEventListener('change', () => {
    const grp = state.bootstrap.groups.find((g) => g.id === $('exp-group').value);
    if (grp?.defaultCurrency) $('exp-currency').value = grp.defaultCurrency;
    resetParticipantsForSelectedGroup();
    updateExpenseFxPreview();
  });
  $('exp-amount').addEventListener('input', () => {
    updateExpenseFxPreview();
    renderSplitParticipants();
  });
  $('exp-currency').addEventListener('change', () => {
    updateExpenseFxPreview();
    renderSplitParticipants();
  });
  $('split-type-tabs').querySelectorAll('[data-split]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.splitType = btn.dataset.split;
      updateSplitTabUI();
      if (state.splitType === 'shares') {
        for (const uid of Object.keys(state.splitInputs)) {
          if (state.splitInputs[uid].checked && !state.splitInputs[uid].value) {
            state.splitInputs[uid].value = 1;
          }
        }
      }
      renderSplitParticipants();
    });
  });

  // Submit Add Expense
  $('form-add-expense').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('exp-form-error');
    errEl.classList.add('hidden');

    const amountCents = Math.round(Number($('exp-amount').value) * 100);
    const activeUsers = state.bootstrap.users.filter((u) => u.isActive);
    const participants = [];

    for (const u of activeUsers) {
      const entry = state.splitInputs[u.id];
      if (!entry?.checked) continue;
      if (state.splitType === 'equal') {
        participants.push({ userId: u.id });
      } else if (state.splitType === 'exact') {
        participants.push({ userId: u.id, amountCents: Math.round(Number(entry.value || 0) * 100) });
      } else if (state.splitType === 'percent') {
        participants.push({ userId: u.id, percent: Number(entry.value || 0) });
      } else if (state.splitType === 'shares') {
        participants.push({ userId: u.id, shares: Number(entry.value || 0) });
      }
    }

    try {
      await apiFetch('/api/expenses', {
        method: 'POST',
        body: JSON.stringify({
          description: $('exp-desc').value.trim(),
          groupId: $('exp-group').value || null,
          amountCents,
          currency: $('exp-currency').value,
          expenseDate: $('exp-date').value,
          paidBy: $('exp-paid-by').value,
          category: $('exp-category').value,
          splitType: state.splitType,
          participants,
          note: $('exp-note').value.trim(),
        }),
      });
      closeModal('modal-expense');
      showToast('Expense saved & balances recalculated.');
      await loadApp();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Submit Settlement
  $('form-settle').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('stl-form-error');
    errEl.classList.add('hidden');
    try {
      await apiFetch('/api/settlements', {
        method: 'POST',
        body: JSON.stringify({
          groupId: state.selectedGroupId !== 'all' && state.selectedGroupId !== 'direct' ? state.selectedGroupId : null,
          fromUserId: $('stl-from').value,
          toUserId: $('stl-to').value,
          amountCents: Math.round(Number($('stl-amount').value) * 100),
          currency: $('stl-currency').value,
          paymentMethod: $('stl-method').value,
          note: $('stl-note').value.trim(),
        }),
      });
      closeModal('modal-settle');
      showToast('Settlement recorded.');
      await loadApp();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });

  // Submit New Group
  $('form-new-group').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('grp-form-error');
    errEl.classList.add('hidden');
    const memberIds = Array.from($('grp-members-checklist').querySelectorAll('input:checked')).map((c) => c.value);
    try {
      const { group } = await apiFetch('/api/groups', {
        method: 'POST',
        body: JSON.stringify({
          name: $('grp-name').value.trim(),
          description: $('grp-desc').value.trim(),
          defaultCurrency: $('grp-currency').value,
          memberIds,
        }),
      });
      closeModal('modal-group');
      state.selectedGroupId = group.id;
      showToast(`Group "${group.name}" created.`);
      await loadApp();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  });
}

init().catch((err) => {
  console.error(err);
  showToast(err.message || 'Failed to initialize SplitSquad', 'error');
});
