/* ============================================================================
   SplitSquad HKD v3 — Client Application (Zero-Dependency ES Module)
   ============================================================================ */

import { downloadStaticBackup, handleStaticApi } from './static-sandbox.js';
import { detectDefaultLang, tr } from './i18n.js?v=3.4';

const state = {
  authStatus: null,
  bootstrap: null,
  staticFallback: false,
  lang: detectDefaultLang(),
  themePref: 'system',

  // Auth gate UI state
  credMode: 'login', // 'login' | 'register'

  // Navigation state
  activeView: 'overview', // 'overview' | 'group' | 'friend' | 'expenses' | 'fx' | 'admin'
  activeGroupId: null,
  activeFriendId: null,
  overviewGrouping: 'friend', // 'friend' | 'group'
  displayCurrency: 'HKD',
  expandedExpenseIds: new Set(),

  // Add / Edit Expense modal state
  editingExpenseId: null,
  expTargetType: 'group', // 'group' | 'friend'
  expSelectedFriendId: null,
  splitType: 'equal',
  splitInputs: {}, // userId -> { checked, value }

  // Join Group verified state
  verifiedJoinGroup: null,

  // Settle Up modal state
  stlMode: 'net', // 'net' | 'selected'
  stlDirection: 'iowe', // 'iowe' | 'theyowe'
  stlContextFilter: 'all', // 'all' | groupId | '__direct__'
  stlSelectedSplitIds: new Set(),
};

function t(key) {
  return tr(state.lang, key);
}

function getCategoryLabel(cat) {
  return t(`cat_${cat || ''}`);
}

function getSplitTypeLabel(splitType) {
  return t(`split_${splitType || 'equal'}`);
}

const CATEGORY_ICONS = {
  '': '<path d="M4 6h16M4 12h16M4 18h10"/>',
  dining: '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>',
  stay: '<path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/><path d="M9 20v-6h6v6"/>',
  transport: '<rect x="3" y="6" width="18" height="11" rx="2"/><circle cx="7.5" cy="17.5" r="1.5"/><circle cx="16.5" cy="17.5" r="1.5"/><path d="M3 11h18"/>',
  entertainment: '<circle cx="12" cy="12" r="9"/><polygon points="10 8 16 12 10 16 10 8"/>',
  groceries: '<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  shopping: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>',
  utilities: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  other: '<circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
};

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
  setTimeout(() => el.remove(), 3500);
}

function isGitHubPagesHost() {
  return typeof window !== 'undefined' && window.location.hostname.endsWith('.github.io');
}

function getCanonicalRedirectUri() {
  const origin = window.location.origin;
  const pathname = window.location.pathname || '/';
  if (pathname.startsWith('/splitsquad-hkd')) return `${origin}/splitsquad-hkd/`;
  return `${origin}/`;
}

function syncOfflineBanner() {
  const banner = $('offline-banner');
  if (!banner) return;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  banner.classList.toggle('hidden', !offline);
}

function setBootLoader(visible, text = 'Connecting to SplitSquad…', errorMsg = '') {
  const overlay = $('boot-loader');
  if (!overlay) return;
  if (!visible) {
    overlay.classList.add('hidden');
    return;
  }
  overlay.classList.remove('hidden');
  if ($('boot-loader-text')) $('boot-loader-text').textContent = text;
  const hasErr = Boolean(errorMsg);
  if ($('boot-spinner-wrap')) $('boot-spinner-wrap').classList.toggle('hidden', hasErr);
  if ($('boot-error-box')) $('boot-error-box').classList.toggle('hidden', !hasErr);
  if ($('boot-error-msg')) $('boot-error-msg').textContent = errorMsg || '';
}

async function withButtonLock(btn, busyLabel, fn) {
  if (!btn) return fn();
  if (btn.dataset.busy === 'true') return;
  const origText = btn.textContent;
  btn.dataset.busy = 'true';
  btn.disabled = true;
  if (busyLabel) btn.textContent = busyLabel;
  try {
    return await fn();
  } finally {
    delete btn.dataset.busy;
    btn.disabled = false;
    if (busyLabel && btn.textContent === busyLabel) {
      btn.textContent = origText;
    }
  }
}

function resetClientSession() {
  state.bootstrap = null;
  state.activeView = 'overview';
  state.activeGroupId = null;
  state.activeFriendId = null;
  state.expandedExpenseIds.clear();
  state.editingExpenseId = null;
  state.verifiedJoinGroup = null;
  state.stlSelectedSplitIds.clear();
  try {
    sessionStorage.removeItem('ss_oauth_state');
    sessionStorage.removeItem('ss_oauth_nonce');
  } catch {
    // ignore storage errors
  }
  if ($('auth-username')) $('auth-username').value = '';
  if ($('auth-password')) $('auth-password').value = '';
  if ($('expense-search')) $('expense-search').value = '';
  document.querySelectorAll('.modal-overlay').forEach((m) => m.classList.add('hidden'));
  document.body.classList.remove('modal-open');
  hideTipPopover();
}

async function apiFetch(url, options = {}) {
  if (state.staticFallback) {
    return handleStaticApi(url, options);
  }
  const { timeoutMs = 15000, ...fetchOpts } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(fetchOpts.headers || {}) },
      ...fetchOpts,
      signal: controller.signal,
    });
    const contentType = res.headers.get('content-type') || '';
    if (url === '/api/auth/status' && isGitHubPagesHost() && (res.status === 404 || !contentType.includes('application/json'))) {
      state.staticFallback = true;
      return handleStaticApi(url, options);
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && state.bootstrap && !url.startsWith('/api/auth/')) {
      resetClientSession();
      renderAuthGate();
      showAuthError('Your session expired or was revoked. Please sign in again.');
      throw new Error(data.error || 'Session expired. Please sign in again.');
    }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  } catch (err) {
    if (url === '/api/auth/status' && isGitHubPagesHost()) {
      state.staticFallback = true;
      return handleStaticApi(url, options);
    }
    if (err && err.name === 'AbortError') {
      throw new Error('Request timed out. Your network appears slow — please try again.');
    }
    if (err instanceof TypeError) {
      throw new Error('Unable to reach server. Please check your internet connection and try again.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ----------------------------------------------------------------------------
// Lookups & Currency Formatting
// ----------------------------------------------------------------------------
function getCurrencyMeta(code) {
  const list = state.bootstrap?.currencies || state.authStatus?.currencies || [];
  return list.find((c) => c.code === code) || { code: 'HKD', symbol: 'HK$', decimals: 2, name: 'Hong Kong Dollar' };
}

function getRatesMap() {
  return state.bootstrap?.exchangeRates?.rates || { HKD: 1 };
}

function getRateToHkd(code) {
  if (!code || code === 'HKD') return 1;
  const perHkd = Number(getRatesMap()[code]);
  return Number.isFinite(perHkd) && perHkd > 0 ? 1 / perHkd : 1;
}

function convertFromHkdCents(hkdCents, targetCode) {
  if (!targetCode || targetCode === 'HKD') return hkdCents;
  const perHkd = Number(getRatesMap()[targetCode]);
  return Number.isFinite(perHkd) && perHkd > 0 ? Math.round(hkdCents * perHkd) : hkdCents;
}

const NATIVE_SYMBOLS = {
  HKD: '$',
  USD: '$',
  JPY: '¥',
  TWD: '$',
  CNY: '¥',
  GBP: '£',
  EUR: '€',
  SGD: '$',
  AUD: '$',
  CAD: '$',
  KRW: '₩',
  THB: '฿',
};

function getNativeSymbol(code) {
  return NATIVE_SYMBOLS[code] || getCurrencyMeta(code).symbol || '$';
}

function formatNumberForCurrency(absCents, code) {
  const meta = getCurrencyMeta(code);
  const major = Math.abs(absCents) / 100;
  return major.toLocaleString('en-HK', {
    minimumFractionDigits: meta.decimals,
    maximumFractionDigits: meta.decimals,
  });
}

function formatCents(cents, code = 'HKD') {
  return formatSmartAmount(cents, code, { signed: false, forceCode: false });
}

/**
 * Formats an amount in `code` relative to the selected bottom-left display currency:
 * - Same as display currency: omits code -> `$7.63`, `+$7.63`, `-$42.50`
 * - Different from display currency: shows code + native symbol -> `JPY ¥1,000`, `-JPY ¥1,000`
 */
function formatSmartAmount(cents, code = state.displayCurrency, { signed = false, forceCode = false } = {}) {
  const sym = getNativeSymbol(code);
  const num = formatNumberForCurrency(cents, code);
  const sign = cents < 0 ? '-' : signed && cents > 0 ? '+' : '';
  const showCode = forceCode || code !== state.displayCurrency;
  return showCode ? `${sign}${code} ${sym}${num}` : `${sign}${sym}${num}`;
}

function formatDisplayFromHkd(hkdCents, { signed = false, forceCode = false } = {}) {
  const converted = convertFromHkdCents(hkdCents, state.displayCurrency);
  return formatSmartAmount(converted, state.displayCurrency, { signed, forceCode });
}

/**
 * Signed +/- impact relative to display currency:
 * - Matches display currency: `+$7.63` / `-$42.50`
 * - Foreign currency: `-JPY ¥1,000 (~HKD $50.89)` / `+USD $280.00 (~HKD $2,178.99)`
 */
function formatSignedImpact(origCents, origCode, hkdCents) {
  const disp = state.displayCurrency;
  if (origCode === disp) {
    return formatSmartAmount(origCents, origCode, { signed: true });
  }
  const primary = formatSmartAmount(origCents, origCode, { signed: true });
  const approxDispCents = Math.abs(convertFromHkdCents(hkdCents, disp));
  const approxStr = formatSmartAmount(approxDispCents, disp, { signed: false, forceCode: true });
  return `${primary} (~${approxStr})`;
}

function applyTheme(pref = state.themePref || 'system') {
  const clean = ['system', 'light', 'dark'].includes(pref) ? pref : 'system';
  state.themePref = clean;
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const resolved = clean === 'dark' || (clean === 'system' && prefersDark) ? 'dark' : 'light';
  document.documentElement.dataset.theme = resolved;
  try {
    localStorage.setItem('ss_theme', clean);
  } catch {
    // ignore storage errors
  }
  document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeChoice === clean);
  });
}

function applyLang(lang = state.lang || detectDefaultLang(), { rerender = true } = {}) {
  const clean = lang === 'zh-HK' ? 'zh-HK' : 'en';
  state.lang = clean;
  document.documentElement.lang = clean;
  try {
    localStorage.setItem('ss_lang', clean);
  } catch {
    // ignore storage errors
  }

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPh);
  });
  document.querySelectorAll('[data-lang-choice]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.langChoice === clean);
  });

  if ($('btn-cred-submit')) {
    $('btn-cred-submit').textContent = state.credMode === 'register' ? t('auth_create_account') : t('auth_sign_in');
  }

  const allCurOpt = $('expense-currency-filter')?.querySelector('option[value="all"]');
  if (allCurOpt) allCurOpt.textContent = t('filter_all_cur');

  hideTipPopover();

  if (rerender && state.bootstrap) {
    renderAll();
    if (!$('modal-settle')?.classList.contains('hidden')) renderSettleModalBody();
    if (!$('modal-expense')?.classList.contains('hidden')) renderSplitParticipants();
  }
}

let activeTipAnchor = null;
let tipPopoverEl = null;

function ensureTipPopover() {
  if (!tipPopoverEl) {
    tipPopoverEl = document.createElement('div');
    tipPopoverEl.id = 'global-tip-popover';
    tipPopoverEl.className = 'global-tip-popover hidden';
    tipPopoverEl.setAttribute('role', 'tooltip');
    document.body.appendChild(tipPopoverEl);
  }
  return tipPopoverEl;
}

function hideTipPopover() {
  activeTipAnchor = null;
  if (tipPopoverEl) tipPopoverEl.classList.add('hidden');
}

function showTipPopover(anchorEl) {
  if (!anchorEl) return;
  const key = anchorEl.dataset?.tipKey;
  if (!key) return;
  const text = t(key);
  if (!text) return;

  const pop = ensureTipPopover();
  activeTipAnchor = anchorEl;
  pop.textContent = text;
  pop.classList.remove('hidden');

  const rect = anchorEl.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const pad = 12;
  let left = rect.left;
  if (left + popRect.width > window.innerWidth - pad) {
    left = window.innerWidth - popRect.width - pad;
  }
  left = Math.max(pad, left);

  let top = rect.bottom + 8;
  if (top + popRect.height > window.innerHeight - pad) {
    top = Math.max(pad, rect.top - popRect.height - 8);
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function initTitleTooltips() {
  ensureTipPopover();

  // Desktop hover-to-explain
  document.addEventListener('mouseover', (e) => {
    const titleEl = e.target?.closest?.('.tip-title[data-tip-key]');
    if (titleEl) showTipPopover(titleEl);
  });

  document.addEventListener('mouseout', (e) => {
    const titleEl = e.target?.closest?.('.tip-title[data-tip-key]');
    if (!titleEl) return;
    if (e.relatedTarget && (titleEl.contains(e.relatedTarget) || e.relatedTarget === tipPopoverEl)) return;
    if (activeTipAnchor === titleEl && titleEl.dataset.tipPinned !== 'true') {
      hideTipPopover();
    }
  });

  // Mobile tap-to-explain (and click-to-pin on desktop)
  document.addEventListener('click', (e) => {
    const titleEl = e.target?.closest?.('.tip-title[data-tip-key]');
    if (titleEl) {
      e.stopPropagation();
      if (activeTipAnchor === titleEl && !tipPopoverEl.classList.contains('hidden') && titleEl.dataset.tipPinned === 'true') {
        delete titleEl.dataset.tipPinned;
        hideTipPopover();
      } else {
        document.querySelectorAll('.tip-title[data-tip-pinned="true"]').forEach((el) => delete el.dataset.tipPinned);
        titleEl.dataset.tipPinned = 'true';
        showTipPopover(titleEl);
      }
      return;
    }
    if (e.target !== tipPopoverEl) {
      document.querySelectorAll('.tip-title[data-tip-pinned="true"]').forEach((el) => delete el.dataset.tipPinned);
      hideTipPopover();
    }
  });

  window.addEventListener('scroll', () => {
    if (activeTipAnchor) {
      delete activeTipAnchor.dataset.tipPinned;
      hideTipPopover();
    }
  }, true);
}

function positionOnboardingPointer() {
  const ptr = $('onboarding-pointer');
  if (!ptr) return;

  const hasBootstrap = Boolean(state.bootstrap);
  const hasGroups = Boolean(state.bootstrap?.groups?.length);
  const modalOpen = Boolean(document.querySelector('.modal-overlay:not(.hidden)'));
  const appHidden = $('app-view')?.classList.contains('hidden');

  if (!hasBootstrap || hasGroups || modalOpen || appHidden) {
    ptr.classList.add('hidden');
    return;
  }

  const isMobile = window.innerWidth <= 820;
  if (isMobile) {
    const sidebarOpen = $('sidebar')?.classList.contains('open');
    const target = sidebarOpen ? $('btn-open-new-group') : $('btn-mobile-new-group');
    if (!target || target.classList.contains('hidden')) {
      ptr.classList.add('hidden');
      return;
    }
    const rect = target.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      ptr.classList.add('hidden');
      return;
    }
    ptr.classList.remove('hidden', 'mode-desktop', 'mode-mobile');
    if (sidebarOpen) {
      ptr.classList.add('mode-desktop');
      const ptrRect = ptr.getBoundingClientRect();
      const left = Math.min(rect.right + 10, window.innerWidth - ptrRect.width - 8);
      const top = Math.max(8, rect.top + rect.height / 2 - ptrRect.height / 2);
      ptr.style.left = `${Math.round(left)}px`;
      ptr.style.top = `${Math.round(top)}px`;
    } else {
      ptr.classList.add('mode-mobile');
      const ptrRect = ptr.getBoundingClientRect();
      const left = Math.max(8, Math.min(rect.left + rect.width / 2 - ptrRect.width / 2, window.innerWidth - ptrRect.width - 8));
      const top = rect.bottom + 8;
      ptr.style.left = `${Math.round(left)}px`;
      ptr.style.top = `${Math.round(top)}px`;
    }
  } else {
    const target = $('btn-open-new-group');
    if (!target) {
      ptr.classList.add('hidden');
      return;
    }
    const rect = target.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      ptr.classList.add('hidden');
      return;
    }
    ptr.classList.remove('hidden', 'mode-mobile');
    ptr.classList.add('mode-desktop');
    const ptrRect = ptr.getBoundingClientRect();
    ptr.style.left = `${Math.round(rect.right + 12)}px`;
    ptr.style.top = `${Math.round(rect.top + rect.height / 2 - ptrRect.height / 2)}px`;
  }
}

function formatShortDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso).slice(0, 10) : d.toLocaleDateString('en-HK', { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('en-HK', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatDateBadge(iso) {
  const s = String(iso || '').slice(0, 10);
  const d = new Date(`${s}T00:00:00`);
  if (Number.isNaN(d.getTime())) return { mon: '—', day: '—' };
  const mon = d.toLocaleDateString('en-US', { month: 'short' }).toUpperCase();
  const day = String(d.getDate()).padStart(2, '0');
  return { mon, day };
}

function randomHex(bytesLen = 16) {
  const arr = new Uint8Array(bytesLen);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function decodeJwtPayload(token) {
  const parts = String(token || '').split('.');
  if (parts.length < 2) throw new Error('Invalid Google ID token.');
  const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function getMasterUser(userId) {
  if (!state.bootstrap) return null;
  if (state.bootstrap.currentUser?.id === userId) return state.bootstrap.currentUser;
  const fr = (state.bootstrap.friends || []).find((f) => f.id === userId);
  if (fr) return fr;
  return (state.bootstrap.adminData?.allUsers || []).find((u) => u.id === userId) || null;
}

/**
 * Returns the user's preferred name inside `groupId` if present,
 * otherwise falls back to their Master Display Name.
 */
function getDisplayNameInContext(userId, groupId = null) {
  if (groupId && state.bootstrap) {
    const g = (state.bootstrap.groups || []).find((x) => x.id === groupId);
    const m = g?.members?.find((x) => x.userId === userId);
    if (m?.preferredName) return m.preferredName;
  }
  return getMasterUser(userId)?.displayName || 'Friend';
}

function renderAvatarHtml(user, sizeClass = '') {
  if (!user) return `<div class="avatar ${sizeClass}" style="background:#64748b">?</div>`;
  if (user.avatarUrl) {
    return `<div class="avatar ${sizeClass}"><img src="${escapeHtml(user.avatarUrl)}" alt="${escapeHtml(user.displayName)}"></div>`;
  }
  return `<div class="avatar ${sizeClass}" style="background:${escapeHtml(user.avatarColor || '#0F5C43')}">${escapeHtml(user.avatarInitials || 'FR')}</div>`;
}

// ----------------------------------------------------------------------------
// Initialization & Auth Gate
// ----------------------------------------------------------------------------
let staticEventsBound = false;

async function init() {
  if (!staticEventsBound) {
    bindStaticEvents();
    staticEventsBound = true;
  }
  syncOfflineBanner();

  const hasOAuthHash = Boolean(
    window.location.hash &&
      (window.location.hash.includes('id_token=') ||
        window.location.hash.includes('access_token=') ||
        window.location.hash.includes('error='))
  );
  setBootLoader(true, hasOAuthHash ? 'Verifying Google Sign-In…' : 'Connecting to SplitSquad…');

  let oauthCallbackError = '';

  try {
    // Handle Google OIDC redirect callback (#id_token=...&state=...) or Supabase OAuth (#access_token=...)
    if (hasOAuthHash) {
      const hashParams = new URLSearchParams(window.location.hash.slice(1));
      const idToken = hashParams.get('id_token');
      const accessToken = hashParams.get('access_token');
      const returnedState = hashParams.get('state');
      const returnedError = hashParams.get('error');
      const returnedErrorDesc = hashParams.get('error_description');

      // Clear sensitive fragment immediately from browser address bar & history
      window.history.replaceState({}, document.title, window.location.pathname + window.location.search);

      if (returnedError) {
        if (returnedError === 'redirect_uri_mismatch') {
          oauthCallbackError = `Google OAuth redirect URI mismatch. Ensure "${getCanonicalRedirectUri()}" is added under Authorized redirect URIs in Google Cloud Console.`;
        } else if (returnedError === 'access_denied') {
          oauthCallbackError = 'Google Sign-In was cancelled.';
        } else {
          oauthCallbackError = returnedErrorDesc || `Google Sign-In failed (${returnedError}).`;
        }
      } else if (idToken) {
        const expectedState = sessionStorage.getItem('ss_oauth_state');
        const expectedNonce = sessionStorage.getItem('ss_oauth_nonce');
        sessionStorage.removeItem('ss_oauth_state');
        sessionStorage.removeItem('ss_oauth_nonce');

        try {
          if (expectedState && returnedState !== expectedState) {
            throw new Error('Google Sign-In state check failed. Please try signing in again.');
          }
          // Check status first so staticFallback flag is set accurately on github.io
          const preStatus = await apiFetch('/api/auth/status');
          state.authStatus = preStatus;
          if (state.staticFallback) {
            const payload = decodeJwtPayload(idToken);
            const expectedAud = preStatus.googleClientId || window.SPLITSQUAD_CONFIG?.googleClientId || '';
            if (expectedAud && payload.aud !== expectedAud) throw new Error('Google credential audience mismatch.');
            if (expectedNonce && payload.nonce && payload.nonce !== expectedNonce) throw new Error('Google Sign-In nonce mismatch.');
            await apiFetch('/api/auth/google-token', {
              method: 'POST',
              body: JSON.stringify({
                email: payload.email,
                displayName: payload.name || payload.email?.split('@')[0],
                googleSub: payload.sub,
                avatarUrl: payload.picture || null,
              }),
            });
          } else {
            await apiFetch('/api/auth/google-token', {
              method: 'POST',
              body: JSON.stringify({ idToken, nonce: expectedNonce || undefined }),
            });
          }
        } catch (err) {
          oauthCallbackError = err.message || 'Google Sign-In verification failed.';
        }
      } else if (accessToken) {
        try {
          await apiFetch('/api/auth/supabase-exchange', {
            method: 'POST',
            body: JSON.stringify({ accessToken }),
          });
        } catch (err) {
          oauthCallbackError = err.message || 'Google Sign-In failed.';
        }
      }
    }

    const status = await apiFetch('/api/auth/status');
    state.authStatus = status;

    if (status.authenticated) {
      setBootLoader(true, 'Loading your ledger…');
      await loadApp();
    } else {
      renderAuthGate(status);
      if (oauthCallbackError) showAuthError(oauthCallbackError);
    }
    setBootLoader(false);
  } catch (err) {
    setBootLoader(true, '', err.message || 'Could not connect to SplitSquad. Please check your connection and retry.');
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

function renderAuthGate() {
  $('app-view').classList.add('hidden');
  $('auth-view').classList.remove('hidden');
  closeModal('modal-confirm-name');
  showAuthError('');
}

async function loadApp() {
  const data = await apiFetch('/api/bootstrap');
  state.bootstrap = data;
  state.displayCurrency = data.currentUser?.preferredCurrency || 'HKD';
  applyTheme(data.currentUser?.preferredTheme || localStorage.getItem('ss_theme') || 'system');
  applyLang(data.currentUser?.preferredLang || detectDefaultLang(), { rerender: false });

  $('auth-view').classList.add('hidden');
  $('app-view').classList.remove('hidden');

  populateStaticSelectors();

  // If user is on a view that no longer exists (e.g. left a group or non-admin), reset to Overview
  if (state.activeView === 'admin' && data.currentUser.role !== 'admin') state.activeView = 'overview';
  if (state.activeView === 'group' && !data.groups.some((g) => g.id === state.activeGroupId)) {
    state.activeView = 'overview';
    state.activeGroupId = null;
  }
  if (state.activeView === 'friend' && !data.friends.some((f) => f.id === state.activeFriendId)) {
    state.activeView = 'overview';
    state.activeFriendId = null;
  }

  renderAll();

  // 1-step Master Display Name + Language + Theme confirmation after first registration
  if (data.currentUser.needsDisplayNameConfirm) {
    $('confirm-display-name').value = data.currentUser.displayName || '';
    $('confirm-name-error').classList.add('hidden');
    applyLang(state.lang, { rerender: false });
    applyTheme(state.themePref);
    openModal('modal-confirm-name');
    $('confirm-display-name').focus();
  }
}

function populateStaticSelectors() {
  const currencies = state.bootstrap.currencies || [];
  const optsHtml = currencies
    .map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.code)} (${escapeHtml(c.symbol)})</option>`)
    .join('');

  $('display-currency-select').innerHTML = currencies
    .map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.code)}</option>`)
    .join('');
  $('display-currency-select').value = state.displayCurrency;

  $('expense-currency-filter').innerHTML =
    `<option value="all">${escapeHtml(t('filter_all_cur'))}</option>` +
    currencies.map((c) => `<option value="${escapeHtml(c.code)}">${escapeHtml(c.code)}</option>`).join('');

  $('exp-currency').innerHTML = optsHtml;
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
  const { currentUser, groups, friends, expenses, balances } = state.bootstrap;

  // Profile chip at bottom-left (Master Display Name)
  $('current-user-avatar').outerHTML = renderAvatarHtml(currentUser, 'sm').replace(
    'class="avatar sm"',
    'id="current-user-avatar" class="avatar sm"'
  );
  $('current-user-name').textContent = currentUser.displayName;
  $('current-user-sub').textContent = currentUser.email || (currentUser.username ? `@${currentUser.username}` : currentUser.id);
  $('nav-expense-count').textContent = String(expenses.length);

  // Admin tab strictly hidden for non-admin users!
  $('nav-admin').classList.toggle('hidden', currentUser.role !== 'admin');

  // Blank onboarding guide when user has 0 groups
  const hasGroups = groups.length > 0;
  $('empty-groups-onboarding').classList.toggle('hidden', hasGroups);
  $('btn-open-new-group').classList.toggle('highlight-pulse', !hasGroups);
  if ($('btn-mobile-new-group')) {
    $('btn-mobile-new-group').classList.toggle('hidden', hasGroups);
    $('btn-mobile-new-group').classList.toggle('highlight-pulse', !hasGroups);
  }
  $('btn-open-add-expense').disabled = !hasGroups;
  $('btn-open-settle').disabled = friends.length === 0;
  $('btn-open-settle').classList.toggle('hidden', friends.length === 0);
  if ($('mob-nav-add')) $('mob-nav-add').disabled = !hasGroups;

  document.querySelectorAll('.mob-nav-btn[data-mob-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mobView === state.activeView);
  });
  if ($('mob-nav-groups')) {
    $('mob-nav-groups').classList.toggle('active', state.activeView === 'group' || state.activeView === 'friend');
  }

  // Sidebar FRIENDS section (ABOVE GROUPS)
  $('sidebar-friends-count').textContent = String(friends.length);
  const friendsEl = $('sidebar-friends');
  if (friends.length === 0) {
    friendsEl.innerHTML = `<div class="muted" style="font-size:12px;padding:4px 10px">${escapeHtml(t('sidebar_no_friends'))}</div>`;
  } else {
    friendsEl.innerHTML = friends
      .map((f) => {
        const net = balances.byFriend?.[f.id]?.netHkdCents || 0;
        const badgeCls = net > 0 ? 'positive' : net < 0 ? 'negative' : 'muted';
        const isActive = state.activeView === 'friend' && state.activeFriendId === f.id;
        return `
        <button type="button" class="group-item ${isActive ? 'active' : ''}" data-open-friend="${escapeHtml(f.id)}">
          <span class="group-name-wrap">
            ${renderAvatarHtml(f, 'sm').replace('width:32px', '')}
            <span>${escapeHtml(f.displayName)}</span>
          </span>
          <span class="mono ${badgeCls}" style="font-size:11.5px;font-weight:700">${net === 0 ? escapeHtml(formatDisplayFromHkd(0)) : escapeHtml(formatDisplayFromHkd(net, { signed: true }))}</span>
        </button>
      `;
      })
      .join('');
    friendsEl.querySelectorAll('[data-open-friend]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeFriendId = btn.dataset.openFriend;
        state.activeGroupId = null;
        switchView('friend');
      });
    });
  }

  // Sidebar GROUPS section (BELOW FRIENDS)
  const groupsEl = $('sidebar-groups');
  if (groups.length === 0) {
    groupsEl.innerHTML = `<div class="muted" style="font-size:12px;padding:4px 10px">${escapeHtml(t('sidebar_no_groups'))}</div>`;
  } else {
    groupsEl.innerHTML = groups
      .map((g) => {
        const myNick = g.members.find((m) => m.userId === currentUser.id)?.preferredName || currentUser.displayName;
        const isActive = state.activeView === 'group' && state.activeGroupId === g.id;
        return `
        <button type="button" class="group-item ${isActive ? 'active' : ''}" data-open-group="${escapeHtml(g.id)}">
          <span class="group-name-wrap">
            <span class="group-dot"></span>
            <span>${escapeHtml(g.name)}</span>
          </span>
          <span class="tag-pill">${escapeHtml(myNick)}</span>
        </button>
      `;
      })
      .join('');
    groupsEl.querySelectorAll('[data-open-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeGroupId = btn.dataset.openGroup;
        state.activeFriendId = null;
        switchView('group');
      });
    });
  }

  // Active nav highlight & visible section
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === state.activeView);
  });
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('hidden', sec.id !== `view-${state.activeView}`);
  });

  // Topbar headings & dynamic tap/hover title tooltip keys
  const titleEl = $('page-title');
  if (state.activeView === 'overview') {
    titleEl.textContent = t('nav_overview');
    titleEl.dataset.tipKey = 'tip_overview';
    $('page-subtitle').textContent = '';
  } else if (state.activeView === 'group') {
    const g = groups.find((x) => x.id === state.activeGroupId);
    titleEl.textContent = g ? g.name : t('sec_groups');
    titleEl.dataset.tipKey = 'tip_group_expenses';
    $('page-subtitle').textContent = '';
  } else if (state.activeView === 'friend') {
    const f = friends.find((x) => x.id === state.activeFriendId);
    titleEl.textContent = f ? f.displayName : t('sec_friends');
    titleEl.dataset.tipKey = 'tip_balances';
    $('page-subtitle').textContent = '';
  } else if (state.activeView === 'expenses') {
    titleEl.textContent = t('nav_expenses');
    titleEl.dataset.tipKey = 'tip_expenses';
    $('page-subtitle').textContent = '';
  } else if (state.activeView === 'fx') {
    titleEl.textContent = t('nav_fx');
    titleEl.dataset.tipKey = 'tip_fx';
    $('page-subtitle').textContent = '';
  } else if (state.activeView === 'admin') {
    titleEl.textContent = t('nav_admin');
    titleEl.dataset.tipKey = 'tip_admin';
    $('page-subtitle').textContent = '';
  }

  renderOverview();
  if (state.activeView === 'group') renderGroupDetailView();
  if (state.activeView === 'friend') renderFriendDetailView();
  renderExpensesView();
  renderFxView();
  if (currentUser.role === 'admin') renderAdminView();

  requestAnimationFrame(positionOnboardingPointer);
}

// ----------------------------------------------------------------------------
// View 1: Overview (Account-to-Account Balances by Friend & Group)
// ----------------------------------------------------------------------------
function renderOverview() {
  const { balances, friends, groups, expenses, exchangeRates, currentUser } = state.bootstrap;
  const groupsById = Object.fromEntries(groups.map((g) => [g.id, g]));
  const friendsById = Object.fromEntries(friends.map((f) => [f.id, f]));

  const netEl = $('kpi-net-balance');
  netEl.textContent = formatDisplayFromHkd(balances.myNetHkdCents, { signed: true });
  netEl.className = `kpi-value mono ${balances.myNetHkdCents > 0 ? 'positive' : balances.myNetHkdCents < 0 ? 'negative' : ''}`;
  $('kpi-net-note').textContent = '';

  $('kpi-owed-to-you').textContent =
    balances.myToCollectHkdCents > 0
      ? formatDisplayFromHkd(balances.myToCollectHkdCents, { signed: true })
      : formatDisplayFromHkd(0);
  $('kpi-you-owe').textContent =
    balances.myYouOweHkdCents > 0
      ? formatDisplayFromHkd(-balances.myYouOweHkdCents, { signed: true })
      : formatDisplayFromHkd(0);
  $('kpi-total-spend').textContent = formatDisplayFromHkd(balances.totalSpendHkdCents);
  $('kpi-fx-stamp').textContent = `${formatDateTime(exchangeRates.fetchedAt)}`;

  const listEl = $('overview-balances-list');
  const openFriends = Object.values(balances.byFriend || {}).filter(
    (fb) => fb.pendingIOweSplits.length > 0 || fb.pendingTheyOweSplits.length > 0
  );

  if (openFriends.length === 0) {
    listEl.innerHTML =
      groups.length === 0
        ? `<div class="empty-state">${escapeHtml(t('empty_balances_no_groups'))}</div>`
        : `<div class="empty-state">${escapeHtml(t('empty_balances_settled'))}</div>`;
  } else if (state.overviewGrouping === 'friend') {
    openFriends.sort((a, b) => Math.abs(b.netHkdCents) - Math.abs(a.netHkdCents));
    listEl.innerHTML = openFriends
      .map((fb) => {
        const friend = friendsById[fb.friendId] || getMasterUser(fb.friendId);
        const net = fb.netHkdCents;
        const badgeCls = net > 0 ? 'pos' : net < 0 ? 'neg' : 'zero';

        const chips = (fb.byContext || [])
          .map((ctx) => {
            const gName = ctx.groupId ? groupsById[ctx.groupId]?.name || t('sec_groups') : t('label_direct_1on1');
            const nick = ctx.groupId ? getDisplayNameInContext(fb.friendId, ctx.groupId) : friend?.displayName;
            const amtCls = ctx.netHkdCents > 0 ? 'positive' : ctx.netHkdCents < 0 ? 'negative' : 'muted';
            const dir = ctx.netHkdCents !== 0 ? formatDisplayFromHkd(ctx.netHkdCents, { signed: true }) : formatDisplayFromHkd(0);
            return `<span class="ctx-chip"><strong>${escapeHtml(gName)}</strong> (${escapeHtml(nick)}): <span class="mono ${amtCls}">${escapeHtml(dir)}</span></span>`;
          })
          .join('');

        return `
        <div class="acct-bal-card">
          <div class="acct-bal-head">
            <div class="acct-bal-left">
              ${renderAvatarHtml(friend, 'sm')}
              <div>
                <strong style="font-size:14.5px">${escapeHtml(friend?.displayName || t('sec_friends'))}</strong>
              </div>
            </div>
            <div class="acct-bal-right">
              <span class="balance-badge ${badgeCls}">${escapeHtml(formatDisplayFromHkd(net, { signed: true }))}</span>
              <button type="button" class="btn btn-primary btn-sm" data-settle-friend="${escapeHtml(fb.friendId)}">${escapeHtml(t('btn_settle_up'))}</button>
            </div>
          </div>
          <div class="acct-context-chips">${chips}</div>
        </div>
      `;
      })
      .join('');
  } else {
    // Grouped by Group (and 1-on-1)
    const buckets = new Map();
    for (const fb of openFriends) {
      for (const ctx of fb.byContext || []) {
        const key = ctx.groupId || '__direct__';
        if (!buckets.has(key)) buckets.set(key, { groupId: ctx.groupId, items: [] });
        buckets.get(key).items.push({ friendId: fb.friendId, ...ctx });
      }
    }

    listEl.innerHTML = Array.from(buckets.values())
      .map((bucket) => {
        const gName = bucket.groupId ? groupsById[bucket.groupId]?.name || t('sec_groups') : t('label_direct_1on1');
        const myNick = bucket.groupId ? getDisplayNameInContext(currentUser.id, bucket.groupId) : currentUser.displayName;
        const rows = bucket.items
          .map((item) => {
            const friend = friendsById[item.friendId] || getMasterUser(item.friendId);
            const nick = bucket.groupId ? getDisplayNameInContext(item.friendId, bucket.groupId) : friend?.displayName;
            const cls = item.netHkdCents > 0 ? 'pos' : item.netHkdCents < 0 ? 'neg' : 'zero';
            return `
            <div class="member-balance-row">
              <div class="member-balance-left">
                ${renderAvatarHtml(friend, 'sm')}
                <div>
                  <strong>${escapeHtml(nick)}</strong>
                  <span>${escapeHtml(friend?.displayName || '')} · ${item.pendingCount}</span>
                </div>
              </div>
              <div class="acct-bal-right">
                <span class="balance-badge ${cls}">${escapeHtml(formatDisplayFromHkd(item.netHkdCents, { signed: true }))}</span>
                <button type="button" class="btn btn-secondary btn-sm" data-settle-friend="${escapeHtml(item.friendId)}">${escapeHtml(t('btn_settle_inline'))}</button>
              </div>
            </div>
          `;
          })
          .join('');
        return `
        <div class="acct-bal-card">
          <div class="acct-bal-head" style="margin-bottom:8px">
            <strong>${escapeHtml(gName)}</strong>
            ${bucket.groupId ? `<span class="tag-pill">${escapeHtml(myNick)}</span>` : `<span class="tag-pill">${escapeHtml(t('label_direct_1on1'))}</span>`}
          </div>
          ${rows}
        </div>
      `;
      })
      .join('');
  }

  listEl.querySelectorAll('[data-settle-friend]').forEach((btn) => {
    btn.addEventListener('click', () => openSettleModal(btn.dataset.settleFriend));
  });

  renderExpenseListInto($('recent-expenses-list'), expenses.slice(0, 6), null);
}

// ----------------------------------------------------------------------------
// View 2: Group Detail View
// ----------------------------------------------------------------------------
function renderGroupDetailView() {
  const { groups, expenses, currentUser } = state.bootstrap;
  const g = groups.find((x) => x.id === state.activeGroupId);
  if (!g) return;

  const isCreatorOrAdmin = g.createdBy === currentUser.id || currentUser.role === 'admin';
  $('grp-detail-name').textContent = g.name;
  $('grp-detail-currency').textContent = g.defaultCurrency || 'HKD';
  $('grp-detail-desc').textContent = g.description || 'Shared group expenses & per-group preferred names';
  $('grp-detail-code').textContent = g.joinCode;
  $('btn-rotate-group-code').classList.toggle('hidden', !isCreatorOrAdmin);

  $('grp-detail-members').innerHTML = (g.members || [])
    .map((m) => {
      const master = getMasterUser(m.userId);
      const isMe = m.userId === currentUser.id;
      const canKick = isCreatorOrAdmin && !isMe;
      return `
      <span class="member-nick-chip">
        <strong>${escapeHtml(m.preferredName)}</strong>
        ${master && master.displayName !== m.preferredName ? `<span class="nick-master">(${escapeHtml(master.displayName)})</span>` : ''}
        ${isMe ? '<span class="tag-pill">You</span>' : ''}
        ${canKick ? `<button type="button" class="kick-x" title="Remove member" data-kick-member="${escapeHtml(m.userId)}">×</button>` : ''}
      </span>
    `;
    })
    .join('');

  $('grp-detail-members').querySelectorAll('[data-kick-member]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.dataset.kickMember;
      if (!window.confirm('Remove this member from the group? (Requires HK$0.00 unsettled balance in this group.)')) return;
      withButtonLock(btn, null, async () => {
        try {
          await apiFetch(`/api/groups/${encodeURIComponent(g.id)}/members/${encodeURIComponent(uid)}`, { method: 'DELETE' });
          showToast('Member removed from group.');
          await loadApp();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  });

  const grpExpenses = expenses.filter((e) => e.groupId === g.id);
  const sumHkd = grpExpenses.reduce((acc, e) => acc + e.amountHkdCents, 0);
  const youPaidHkd = grpExpenses.filter((e) => e.paidBy === currentUser.id).reduce((acc, e) => acc + e.amountHkdCents, 0);
  let yourShareHkd = 0;
  let yourNetGroupHkd = 0;
  for (const e of grpExpenses) {
    for (const sp of e.splits || []) {
      if (sp.userId === currentUser.id) yourShareHkd += sp.owedHkdCents;
      if (sp.settledBySettlementId || sp.owedHkdCents <= 0 || sp.userId === e.paidBy) continue;
      if (e.paidBy === currentUser.id) yourNetGroupHkd += sp.owedHkdCents;
      else if (sp.userId === currentUser.id) yourNetGroupHkd -= sp.owedHkdCents;
    }
  }

  $('grp-kpi-total').textContent = formatDisplayFromHkd(sumHkd);
  $('grp-kpi-paid').textContent = formatDisplayFromHkd(youPaidHkd);
  $('grp-kpi-share').textContent = formatDisplayFromHkd(yourShareHkd);
  const netEl = $('grp-kpi-net');
  netEl.textContent = (yourNetGroupHkd > 0 ? '+' : '') + formatDisplayFromHkd(yourNetGroupHkd);
  netEl.className = `kpi-value mono ${yourNetGroupHkd > 0 ? 'positive' : yourNetGroupHkd < 0 ? 'negative' : ''}`;
  $('grp-kpi-net-note').textContent =
    yourNetGroupHkd > 0 ? 'You are owed in this group' : yourNetGroupHkd < 0 ? 'You owe in this group' : 'Settled in this group';

  $('grp-expenses-summary').textContent = `${grpExpenses.length} expense${grpExpenses.length === 1 ? '' : 's'} totaling ${formatDisplayFromHkd(sumHkd)} (showing group preferred names)`;
  renderExpenseListInto($('grp-expenses-list'), grpExpenses, g.id);
}

// ----------------------------------------------------------------------------
// View 3: Friend Detail View (1-on-1 + Shared Group Breakdown)
// ----------------------------------------------------------------------------
function renderFriendDetailView() {
  const { friends, groups, expenses, settlements, balances, currentUser } = state.bootstrap;
  const friend = friends.find((f) => f.id === state.activeFriendId);
  if (!friend) return;

  const groupsById = Object.fromEntries(groups.map((g) => [g.id, g]));
  $('frd-detail-avatar').outerHTML = renderAvatarHtml(friend).replace('class="avatar "', 'id="frd-detail-avatar" class="avatar"');
  $('frd-detail-name').textContent = friend.displayName;
  $('frd-detail-shared').textContent =
    'Shared groups: ' +
    (friend.sharedGroups || []).map((sg) => `${sg.groupName} (${sg.preferredName})`).join(' · ');

  const fb = balances.byFriend?.[friend.id] || { netHkdCents: 0, byContext: [], pendingIOweSplits: [], pendingTheyOweSplits: [] };
  const netEl = $('frd-detail-net');
  netEl.textContent = (fb.netHkdCents > 0 ? '+' : '') + formatDisplayFromHkd(fb.netHkdCents);
  netEl.className = `mono ${fb.netHkdCents > 0 ? 'positive' : fb.netHkdCents < 0 ? 'negative' : ''}`;

  const breakdownEl = $('frd-context-breakdown');
  if (!fb.byContext || fb.byContext.length === 0) {
    breakdownEl.innerHTML = '<span class="muted" style="font-size:12.5px">All settled up between your accounts.</span>';
  } else {
    breakdownEl.innerHTML = fb.byContext
      .map((ctx) => {
        const label = ctx.groupId ? groupsById[ctx.groupId]?.name || 'Group' : '1-on-1 Splits';
        const cls = ctx.netHkdCents > 0 ? 'positive' : ctx.netHkdCents < 0 ? 'negative' : 'muted';
        return `<span class="ctx-chip"><strong>${escapeHtml(label)}</strong>: <span class="mono ${cls}">${ctx.netHkdCents > 0 ? '+' : ''}${escapeHtml(formatDisplayFromHkd(ctx.netHkdCents))}</span> (${ctx.pendingCount} open)</span>`;
      })
      .join('');
  }

  // Expenses directly between currentUser and friend (either 1-on-1 or shared group where one paid and the other split)
  const relExpenses = expenses.filter((e) => {
    const involvedMe = e.paidBy === currentUser.id || e.splits.some((s) => s.userId === currentUser.id);
    const involvedFriend = e.paidBy === friend.id || e.splits.some((s) => s.userId === friend.id);
    if (!involvedMe || !involvedFriend) return false;
    return e.paidBy === currentUser.id || e.paidBy === friend.id;
  });
  renderExpenseListInto($('frd-expenses-list'), relExpenses, null);

  const relSettlements = settlements.filter(
    (s) =>
      (s.fromUserId === currentUser.id && s.toUserId === friend.id) ||
      (s.fromUserId === friend.id && s.toUserId === currentUser.id)
  );
  renderSettlementListInto($('frd-settlements-list'), relSettlements);
}

// ----------------------------------------------------------------------------
// View 4: All Expenses & Settlements
// ----------------------------------------------------------------------------
function renderExpensesView() {
  const { expenses, settlements } = state.bootstrap;
  const query = ($('expense-search')?.value || '').trim().toLowerCase();
  const catFilter = $('expense-category-filter')?.value || 'all';
  const curFilter = $('expense-currency-filter')?.value || 'all';

  const filtered = expenses.filter((exp) => {
    if (catFilter === 'none' && exp.category) return false;
    if (catFilter !== 'all' && catFilter !== 'none' && exp.category !== catFilter) return false;
    if (curFilter !== 'all' && exp.currency !== curFilter) return false;
    if (query) {
      const payerName = getDisplayNameInContext(exp.paidBy, exp.groupId).toLowerCase();
      const payerMaster = (getMasterUser(exp.paidBy)?.displayName || '').toLowerCase();
      const hay = `${exp.description} ${payerName} ${payerMaster} ${exp.note || ''} ${exp.currency}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const sumHkd = filtered.reduce((acc, e) => acc + e.amountHkdCents, 0);
  $('expenses-table-summary').textContent = `${filtered.length} expense${filtered.length === 1 ? '' : 's'} totaling ${formatDisplayFromHkd(sumHkd)}`;
  renderExpenseListInto($('all-expenses-list'), filtered, null);
  renderSettlementListInto($('all-settlements-list'), settlements);
}

function renderExpenseListInto(container, list, forcedGroupId = null) {
  if (!list || list.length === 0) {
    container.innerHTML = `<div class="empty-state">${escapeHtml(t('empty_expenses'))}</div>`;
    return;
  }

  const { groups, currentUser } = state.bootstrap;
  const groupsById = Object.fromEntries(groups.map((g) => [g.id, g]));

  container.innerHTML = list
    .map((exp) => {
      const ctxGroupId = forcedGroupId ?? exp.groupId;
      const payerLabel = getDisplayNameInContext(exp.paidBy, ctxGroupId);
      const grp = exp.groupId ? groupsById[exp.groupId] : null;
      const mySplit = exp.splits.find((s) => s.userId === currentUser.id);

      let myImpactText = '—';
      let myImpactClass = 'muted';
      if (exp.paidBy === currentUser.id) {
        const unpaidToMeOrig = exp.splits
          .filter((s) => s.userId !== currentUser.id && !s.settledBySettlementId)
          .reduce((acc, s) => acc + s.owedCents, 0);
        const unpaidToMeHkd = exp.splits
          .filter((s) => s.userId !== currentUser.id && !s.settledBySettlementId)
          .reduce((acc, s) => acc + s.owedHkdCents, 0);
        const totalLentOrig = exp.amountCents - (mySplit?.owedCents || 0);
        const totalLentHkd = exp.amountHkdCents - (mySplit?.owedHkdCents || 0);
        if (unpaidToMeHkd === 0 && totalLentHkd > 0) {
          myImpactText = `${t('lbl_settled_short')} (${formatSmartAmount(totalLentOrig, exp.currency)})`;
          myImpactClass = 'muted';
        } else if (unpaidToMeHkd > 0) {
          myImpactText = formatSignedImpact(unpaidToMeOrig, exp.currency, unpaidToMeHkd);
          myImpactClass = 'positive';
        } else {
          myImpactText = t('lbl_paid_self');
          myImpactClass = 'muted';
        }
      } else if (mySplit && mySplit.owedHkdCents > 0) {
        if (mySplit.settledBySettlementId) {
          myImpactText = `${t('lbl_paid_short')} (${formatSmartAmount(mySplit.owedCents, exp.currency)})`;
          myImpactClass = 'muted';
        } else {
          myImpactText = formatSignedImpact(-mySplit.owedCents, exp.currency, -mySplit.owedHkdCents);
          myImpactClass = 'negative';
        }
      }

      const isForeign = exp.currency !== state.displayCurrency;
      const totalPrimary = formatSmartAmount(exp.amountCents, exp.currency);
      const isExpanded = state.expandedExpenseIds.has(exp.id);
      const hasSettledSplits = exp.splits.some((s) => s.settledBySettlementId);
      const canModify = (exp.createdBy === currentUser.id || exp.paidBy === currentUser.id || currentUser.role === 'admin') && !hasSettledSplits;
      const iconPath = CATEGORY_ICONS[exp.category || ''] || CATEGORY_ICONS[''];
      const badge = formatDateBadge(exp.expenseDate);
      const paidByPrefix = state.lang === 'zh-HK' ? `${t('lbl_paid_by')}${payerLabel}` : `${t('lbl_paid_by')} ${payerLabel}`;

      return `
      <div class="ledger-item" data-expense-card="${escapeHtml(exp.id)}">
        <div class="ledger-row ledger-row-clickable" data-toggle-exp="${escapeHtml(exp.id)}" role="button" tabindex="0" aria-expanded="${isExpanded ? 'true' : 'false'}">
          <div class="ledger-left">
            <div class="ledger-date-badge" aria-label="${escapeHtml(formatShortDate(exp.expenseDate))}">
              <span class="date-mon">${escapeHtml(badge.mon)}</span>
              <span class="date-day mono">${escapeHtml(badge.day)}</span>
            </div>
            <span class="cat-badge" title="${escapeHtml(getCategoryLabel(exp.category || ''))}">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">${iconPath}</svg>
            </span>
            <div class="ledger-title-wrap">
              <div class="ledger-title">
                <span class="ledger-title-text">${escapeHtml(exp.description)}</span>
                ${grp ? `<span class="tag-pill">${escapeHtml(grp.name)}</span>` : `<span class="tag-pill">${escapeHtml(t('label_direct_1on1'))}</span>`}
                ${isForeign ? `<span class="tag-pill fx mono">${escapeHtml(exp.currency)}</span>` : ''}
                ${exp.noteEncrypted ? `<span class="tag-pill enc">${escapeHtml(t('pill_enc_note'))}</span>` : ''}
              </div>
              <div class="ledger-meta">
                <strong>${escapeHtml(paidByPrefix)}</strong> · ${escapeHtml(getSplitTypeLabel(exp.splitType))}
              </div>
            </div>
          </div>
          <div class="ledger-impact-col">
            <strong class="mono ledger-impact-primary ${myImpactClass}">${escapeHtml(myImpactText)}</strong>
            <span class="mono ledger-impact-sub">${escapeHtml(totalPrimary)}</span>
          </div>
        </div>
        ${
          isExpanded
            ? `
          <div class="ledger-splits-detail">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap">
              <span class="muted">${escapeHtml(t('lbl_locked_fx'))}: <strong class="mono">1 ${escapeHtml(exp.currency)} = HK$${Number(exp.fxRateToHkd).toFixed(5)}</strong></span>
              <div class="ledger-detail-actions">
                ${
                  canModify
                    ? `<button type="button" class="btn btn-secondary btn-sm" data-edit-exp="${escapeHtml(exp.id)}">${escapeHtml(t('btn_edit'))}</button>
                       <button type="button" class="btn btn-danger-ghost" data-delete-exp="${escapeHtml(exp.id)}">${escapeHtml(t('btn_delete'))}</button>`
                    : hasSettledSplits
                    ? `<span class="muted" style="font-size:11.5px">${escapeHtml(t('lbl_settled_guard'))}</span>`
                    : ''
                }
              </div>
            </div>
            <div class="splits-grid">
              ${exp.splits
                .map((s) => {
                  const name = getDisplayNameInContext(s.userId, ctxGroupId);
                  const isPayer = s.userId === exp.paidBy;
                  const pill = isPayer
                    ? `<span class="tag-pill">${escapeHtml(t('pill_payer'))}</span>`
                    : s.settledBySettlementId
                    ? `<span class="split-status-pill settled">${escapeHtml(t('pill_settled'))}</span>`
                    : `<span class="split-status-pill pending">${escapeHtml(t('pill_pending'))}</span>`;

                  let settleBtnHtml = '';
                  if (!isPayer && !s.settledBySettlementId && s.owedHkdCents > 0) {
                    if (s.userId === currentUser.id) {
                      settleBtnHtml = `<button type="button" class="split-settle-btn" data-quick-settle-friend="${escapeHtml(exp.paidBy)}" data-quick-settle-dir="iowe" data-quick-settle-split="${escapeHtml(s.id)}">${escapeHtml(t('btn_settle_inline'))}</button>`;
                    } else if (exp.paidBy === currentUser.id) {
                      settleBtnHtml = `<button type="button" class="split-settle-btn" data-quick-settle-friend="${escapeHtml(s.userId)}" data-quick-settle-dir="theyowe" data-quick-settle-split="${escapeHtml(s.id)}">${escapeHtml(t('btn_settle_inline'))}</button>`;
                    }
                  }
                  const splitAmt = isForeign
                    ? `${formatSmartAmount(s.owedCents, exp.currency)} (~${formatDisplayFromHkd(s.owedHkdCents, { forceCode: true })})`
                    : formatSmartAmount(s.owedCents, exp.currency);
                  return `<span class="split-chip">${escapeHtml(name)}: <strong class="mono">${escapeHtml(splitAmt)}</strong> ${pill}${settleBtnHtml}</span>`;
                })
                .join('')}
            </div>
            ${exp.note ? `<div class="encrypted-note-line"><strong>${escapeHtml(t('lbl_note'))}:</strong> ${escapeHtml(exp.note)}</div>` : ''}
          </div>
        `
            : ''
        }
      </div>
    `;
    })
    .join('');

  container.querySelectorAll('[data-toggle-exp]').forEach((el) => {
    const toggle = () => {
      const id = el.dataset.toggleExp;
      if (state.expandedExpenseIds.has(id)) state.expandedExpenseIds.delete(id);
      else state.expandedExpenseIds.add(id);
      renderAll();
    };
    el.addEventListener('click', toggle);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
  });

  container.querySelectorAll('[data-edit-exp]').forEach((btn) => {
    btn.addEventListener('click', () => openEditExpenseModal(btn.dataset.editExp));
  });

  container.querySelectorAll('[data-quick-settle-split]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openSettleModal(btn.dataset.quickSettleFriend, {
        mode: 'selected',
        direction: btn.dataset.quickSettleDir,
        splitIds: [btn.dataset.quickSettleSplit],
      });
    });
  });

  container.querySelectorAll('[data-delete-exp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!window.confirm('Delete this expense? Balances will recalculate immediately.')) return;
      withButtonLock(btn, '…', async () => {
        try {
          await apiFetch(`/api/expenses/${encodeURIComponent(btn.dataset.deleteExp)}`, { method: 'DELETE' });
          state.expandedExpenseIds.delete(btn.dataset.deleteExp);
          showToast(t('toast_expense_deleted'));
          await loadApp();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  });
}

function renderSettlementListInto(container, list) {
  if (!list || list.length === 0) {
    container.innerHTML = `<div class="empty-state">${escapeHtml(t('empty_settlements'))}</div>`;
    return;
  }

  container.innerHTML = list
    .map((s) => {
      const fromName = getMasterUser(s.fromUserId)?.displayName || 'Friend';
      const toName = getMasterUser(s.toUserId)?.displayName || 'Friend';
      const modeLabel = s.settlementMode === 'selected' ? `${s.settledSplitIds.length}` : `Net (${s.settledSplitIds.length})`;
      return `
      <div class="ledger-item">
        <div class="ledger-row">
          <div class="ledger-left">
            <span class="cat-badge settlement">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
            </span>
            <div class="ledger-title-wrap">
              <div class="ledger-title">
                <span>${escapeHtml(fromName)} → ${escapeHtml(toName)}</span>
                <span class="tag-pill">${escapeHtml(s.paymentMethod)}</span>
                <span class="tag-pill enc">${escapeHtml(modeLabel)}</span>
              </div>
              <div class="ledger-meta">${escapeHtml(formatDateTime(s.settledAt))}${s.note ? ` · ${escapeHtml(s.note)}` : ''}</div>
            </div>
          </div>
          <div class="ledger-right">
            <div class="ledger-amounts">
              <strong class="mono positive">${escapeHtml(formatDisplayFromHkd(s.amountHkdCents))}</strong>
            </div>
            <button type="button" class="btn btn-danger-ghost" data-undo-settlement="${escapeHtml(s.id)}">${escapeHtml(t('btn_undo'))}</button>
          </div>
        </div>
      </div>
    `;
    })
    .join('');

  container.querySelectorAll('[data-undo-settlement]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!window.confirm('Undo this settlement? All linked transactions will return to Pending status.')) return;
      withButtonLock(btn, '…', async () => {
        try {
          await apiFetch(`/api/settlements/${encodeURIComponent(btn.dataset.undoSettlement)}`, { method: 'DELETE' });
          showToast(t('toast_stl_undone'));
          await loadApp();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  });
}

// ----------------------------------------------------------------------------
// View 5: Live FX Rates (Auto-synced every 30 min)
// ----------------------------------------------------------------------------
function renderFxView() {
  const { exchangeRates, currencies, currentUser } = state.bootstrap;
  $('fx-meta-line').textContent = `${exchangeRates.source} · ${formatDateTime(exchangeRates.fetchedAt)}`;

  const refreshBtn = $('btn-refresh-fx');
  refreshBtn.classList.toggle('hidden', currentUser.role !== 'admin');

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

// ----------------------------------------------------------------------------
// View 6: Admin & Security (Admin-ONLY, includes Activity Audit Log)
// ----------------------------------------------------------------------------
function renderAdminView() {
  const { currentUser, settings, adminData } = state.bootstrap;
  if (currentUser.role !== 'admin' || !adminData) return;

  const { allUsers, auditLogs, securityStatus, totalGroupsCount } = adminData;
  const activeCount = allUsers.filter((u) => u.isActive).length;

  $('member-roster-summary').textContent = `${activeCount} · ${totalGroupsCount}`;

  const lockBadge = $('admin-lock-badge');
  if (settings.registrationLocked) {
    lockBadge.textContent = t('badge_reg_locked');
    lockBadge.className = 'status-pill locked';
    $('btn-toggle-lock').textContent = t('btn_unlock_reg');
  } else {
    lockBadge.textContent = t('badge_reg_open');
    lockBadge.className = 'status-pill';
    $('btn-toggle-lock').textContent = t('btn_lock_reg');
  }

  const checks = [
    { label: 'Transport Security', detail: 'TLS 1.3 + HSTS + strict CSP headers', status: 'Enforced' },
    { label: 'Password Storage', detail: 'Server-side scrypt + random 16B salt', status: 'scrypt' },
    { label: 'Field-Level Encryption', detail: 'Private notes & Phase-2 notification endpoints', status: securityStatus.encryptionCipher },
    { label: 'Session Cookies', detail: 'HttpOnly, SameSite=Lax, signed token', status: 'HMAC-SHA256' },
    { label: 'Database Isolation', detail: 'PostgreSQL Row-Level Security + group-scoped API', status: securityStatus.supabaseConnected ? 'Live RLS' : 'Schema Ready' },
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

  $('roster-tbody').innerHTML = allUsers
    .map((u) => {
      const authParts = [];
      if (u.username) authParts.push(`@${u.username}`);
      if (u.email) authParts.push(u.email);
      return `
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
        <td class="mono" style="font-size:12px">${escapeHtml(authParts.join(' · ') || '—')}</td>
        <td><span class="role-chip ${u.role === 'admin' ? 'admin' : ''}">${escapeHtml(u.role)}</span></td>
        <td class="mono">${u.loginCount}</td>
        <td class="mono" style="font-size:12px">${escapeHtml(formatDateTime(u.lastLoginAt))}</td>
        <td><span class="status-pill ${u.isActive ? '' : 'locked'}" style="font-size:11px;padding:2px 8px">${u.isActive ? 'Active' : 'Disabled'}</span></td>
        <td>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${
              u.id !== currentUser.id
                ? `<button type="button" class="btn btn-secondary btn-sm" data-reset-pw="${escapeHtml(u.id)}" data-reset-name="${escapeHtml(u.displayName)}">${escapeHtml(t('btn_reset_pw'))}</button>
                   <button type="button" class="btn btn-secondary btn-sm" data-toggle-member="${escapeHtml(u.id)}" data-next-active="${u.isActive ? 'false' : 'true'}">${escapeHtml(u.isActive ? t('btn_disable') : t('btn_restore'))}</button>`
                : `<span class="muted">${escapeHtml(t('lbl_you_admin'))}</span>`
            }
          </div>
        </td>
      </tr>
    `;
    })
    .join('');

  $('roster-tbody').querySelectorAll('[data-toggle-member]').forEach((btn) => {
    btn.addEventListener('click', () => {
      withButtonLock(btn, '…', async () => {
        try {
          await apiFetch(`/api/admin/members/${encodeURIComponent(btn.dataset.toggleMember)}`, {
            method: 'PATCH',
            body: JSON.stringify({ isActive: btn.dataset.nextActive === 'true' }),
          });
          showToast(t('toast_profile_saved'));
          await loadApp();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  });

  $('roster-tbody').querySelectorAll('[data-reset-pw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextPw = window.prompt(`Enter a new password for ${btn.dataset.resetName} (any length accepted):`);
      if (!nextPw) return;
      withButtonLock(btn, '…', async () => {
        try {
          await apiFetch(`/api/admin/members/${encodeURIComponent(btn.dataset.resetPw)}/reset-password`, {
            method: 'POST',
            body: JSON.stringify({ newPassword: nextPw }),
          });
          showToast(`Password reset for ${btn.dataset.resetName}.`);
          await loadApp();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  });

  const auditEl = $('audit-log-list');
  if (!auditLogs || auditLogs.length === 0) {
    auditEl.innerHTML = '<div class="empty-state">—</div>';
  } else {
    auditEl.innerHTML = auditLogs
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
}

// ----------------------------------------------------------------------------
// Modal Helpers (Centered + Strict Background Scroll Lock)
// ----------------------------------------------------------------------------
function syncModalScrollLock() {
  const anyOpen = Boolean(document.querySelector('.modal-overlay:not(.hidden)'));
  document.body.classList.toggle('modal-open', anyOpen);
}

function openModal(id) {
  hideTipPopover();
  $(id).classList.remove('hidden');
  syncModalScrollLock();
  positionOnboardingPointer();
}

function closeModal(id) {
  hideTipPopover();
  $(id).classList.add('hidden');
  syncModalScrollLock();
  requestAnimationFrame(positionOnboardingPointer);
}

// ----------------------------------------------------------------------------
// Modal 3: Create / Join Group (+ New)
// ----------------------------------------------------------------------------
function openGroupModal(initialTab = 'create') {
  const { currentUser } = state.bootstrap;
  $('grp-name').value = '';
  $('grp-desc').value = '';
  $('grp-currency').value = 'HKD';
  $('grp-create-nickname').value = currentUser.displayName;
  $('grp-create-error').classList.add('hidden');

  $('join-group-code').value = '';
  $('join-group-nickname').value = currentUser.displayName;
  $('join-group-verified-box').classList.add('hidden');
  $('join-nickname-wrap').classList.add('hidden');
  $('btn-submit-join-group').disabled = true;
  $('grp-join-error').classList.add('hidden');
  state.verifiedJoinGroup = null;

  switchGroupModalTab(initialTab);
  openModal('modal-group');
}

function switchGroupModalTab(tab) {
  const isCreate = tab === 'create';
  $('tab-group-create').classList.toggle('active', isCreate);
  $('tab-group-join').classList.toggle('active', !isCreate);
  $('form-new-group').classList.toggle('hidden', !isCreate);
  $('form-join-group').classList.toggle('hidden', isCreate);
  if (isCreate) $('grp-name').focus();
  else $('join-group-code').focus();
}

// ----------------------------------------------------------------------------
// Modal 4: Add / Edit Expense (Group / Friend Toggle + Searchable Friend Picker)
// ----------------------------------------------------------------------------
function openAddExpenseModal(forceMode = null, forceTargetId = null) {
  const { groups, friends } = state.bootstrap;
  if (groups.length === 0) {
    showToast('Create or join a group first.', 'error');
    openGroupModal('create');
    return;
  }

  state.editingExpenseId = null;
  $('modal-expense-title').textContent = t('modal_add_expense');
  $('btn-submit-expense').textContent = t('btn_save_expense');

  $('exp-desc').value = '';
  $('exp-amount').value = '';
  $('exp-note').value = '';
  $('exp-category').value = ''; // Optional, default empty!
  $('exp-date').value = new Date().toISOString().slice(0, 10);
  $('exp-form-error').classList.add('hidden');
  $('exp-friend-search').value = '';

  $('exp-group').innerHTML = groups.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`).join('');

  // Determine pre-selected target based on current screen or forced args
  if (forceMode === 'friend') {
    state.expTargetType = 'friend';
    state.expSelectedFriendId = forceTargetId || friends[0]?.id || null;
  } else if (forceMode === 'group') {
    state.expTargetType = 'group';
    $('exp-group').value = forceTargetId || groups[0].id;
  } else if (state.activeView === 'friend' && state.activeFriendId) {
    state.expTargetType = 'friend';
    state.expSelectedFriendId = state.activeFriendId;
  } else if (state.activeView === 'group' && state.activeGroupId) {
    state.expTargetType = 'group';
    $('exp-group').value = state.activeGroupId;
  } else {
    state.expTargetType = 'group';
    $('exp-group').value = groups[0].id;
  }

  state.splitType = 'equal';
  updateSplitTabUI();
  syncExpenseTargetUI();
  openModal('modal-expense');
  $('exp-desc').focus();
}

function openEditExpenseModal(expenseId) {
  const { expenses, groups, currentUser } = state.bootstrap;
  const exp = expenses.find((e) => e.id === expenseId);
  if (!exp) return;

  state.editingExpenseId = exp.id;
  $('modal-expense-title').textContent = t('modal_edit_expense');
  $('btn-submit-expense').textContent = t('btn_save_changes');
  $('exp-form-error').classList.add('hidden');
  $('exp-friend-search').value = '';

  $('exp-group').innerHTML = groups.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`).join('');

  if (exp.groupId) {
    state.expTargetType = 'group';
    $('exp-group').value = exp.groupId;
  } else {
    state.expTargetType = 'friend';
    const otherId =
      exp.paidBy !== currentUser.id
        ? exp.paidBy
        : exp.splits.find((s) => s.userId !== currentUser.id)?.userId || null;
    state.expSelectedFriendId = otherId;
  }

  state.splitType = exp.splitType || 'equal';
  updateSplitTabUI();
  syncExpenseTargetUI();

  // Overwrite fields with existing expense values
  $('exp-desc').value = exp.description;
  $('exp-amount').value = (exp.amountCents / 100).toFixed(2);
  $('exp-currency').value = exp.currency || 'HKD';
  $('exp-date').value = String(exp.expenseDate || '').slice(0, 10);
  $('exp-paid-by').value = exp.paidBy;
  $('exp-category').value = exp.category || '';
  $('exp-note').value = exp.note || '';

  // Restore checked participants and their split values
  const splitByUid = Object.fromEntries((exp.splits || []).map((s) => [s.userId, s]));
  for (const uid of Object.keys(state.splitInputs)) {
    const sp = splitByUid[uid];
    if (!sp) {
      state.splitInputs[uid] = { checked: false, value: '' };
    } else if (state.splitType === 'exact') {
      state.splitInputs[uid] = { checked: true, value: (sp.owedCents / 100).toFixed(2) };
    } else if (state.splitType === 'percent' || state.splitType === 'shares') {
      state.splitInputs[uid] = { checked: true, value: sp.shareValue };
    } else {
      state.splitInputs[uid] = { checked: true, value: '' };
    }
  }

  updateExpenseFxPreview();
  renderSplitParticipants();
  openModal('modal-expense');
  $('exp-desc').focus();
}

function syncExpenseTargetUI() {
  const { groups, friends, currentUser } = state.bootstrap;
  const isGroup = state.expTargetType === 'group';

  $('btn-exp-target-group').classList.toggle('active', isGroup);
  $('btn-exp-target-friend').classList.toggle('active', !isGroup);
  $('btn-exp-target-friend').disabled = friends.length === 0;

  $('exp-group-field').classList.toggle('hidden', !isGroup);
  $('exp-friend-indicator-field').classList.toggle('hidden', isGroup);
  $('exp-friend-picker-box').classList.toggle('hidden', isGroup);

  if (isGroup) {
    const g = groups.find((x) => x.id === $('exp-group').value) || groups[0];
    if (g) {
      $('exp-group').value = g.id;
      $('exp-currency').value = g.defaultCurrency || 'HKD';
      $('split-builder-label').textContent = `Split Method (${g.name} members only)`;

      // Paid By strictly limited to group members with per-group preferred names
      $('exp-paid-by').innerHTML = (g.members || [])
        .map((m) => `<option value="${escapeHtml(m.userId)}">${escapeHtml(m.preferredName)}${m.userId === currentUser.id ? ' (You)' : ''}</option>`)
        .join('');
      $('exp-paid-by').value = currentUser.id;

      state.splitInputs = {};
      for (const m of g.members || []) {
        state.splitInputs[m.userId] = { checked: true, value: state.splitType === 'shares' ? 1 : '' };
      }
    }
  } else {
    $('exp-currency').value = 'HKD';
    if (!state.expSelectedFriendId && friends[0]) {
      state.expSelectedFriendId = friends[0].id;
    }
    renderFriendPickerList();
    syncFriendSplitParticipants();
  }

  updateExpenseFxPreview();
  renderSplitParticipants();
}

function renderFriendPickerList() {
  const { friends } = state.bootstrap;
  const q = ($('exp-friend-search')?.value || '').trim().toLowerCase();
  const matches = friends.filter((f) => {
    if (!q) return true;
    if (f.displayName.toLowerCase().includes(q)) return true;
    return (f.sharedGroups || []).some(
      (sg) => sg.preferredName.toLowerCase().includes(q) || sg.groupName.toLowerCase().includes(q)
    );
  });

  const listEl = $('exp-friend-picker-list');
  if (matches.length === 0) {
    listEl.innerHTML = '<div class="empty-state" style="padding:12px">No connected friends match your search.</div>';
    return;
  }

  listEl.innerHTML = matches
    .map((f) => {
      const hint = (f.sharedGroups || []).map((sg) => `${sg.groupName} (${sg.preferredName})`).join(' · ');
      const isSelected = state.expSelectedFriendId === f.id;
      return `
      <button type="button" class="friend-option-btn ${isSelected ? 'selected' : ''}" data-pick-friend="${escapeHtml(f.id)}">
        ${renderAvatarHtml(f, 'sm')}
        <div class="friend-option-meta">
          <strong>${escapeHtml(f.displayName)}</strong>
          <span class="friend-option-hint">${escapeHtml(hint)}</span>
        </div>
        ${isSelected ? '<span class="role-chip admin">Selected</span>' : ''}
      </button>
    `;
    })
    .join('');

  listEl.querySelectorAll('[data-pick-friend]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.expSelectedFriendId = btn.dataset.pickFriend;
      renderFriendPickerList();
      syncFriendSplitParticipants();
      renderSplitParticipants();
    });
  });
}

function syncFriendSplitParticipants() {
  const { friends, currentUser } = state.bootstrap;
  const friend = friends.find((f) => f.id === state.expSelectedFriendId) || null;
  $('exp-selected-friend-label').value = friend ? friend.displayName : '';
  $('split-builder-label').textContent = friend ? `1-on-1 Split with ${friend.displayName}` : '1-on-1 Split';

  const pair = friend ? [currentUser, friend] : [currentUser];
  $('exp-paid-by').innerHTML = pair
    .map((u) => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.displayName)}${u.id === currentUser.id ? ' (You)' : ''}</option>`)
    .join('');
  $('exp-paid-by').value = currentUser.id;

  state.splitInputs = {};
  for (const u of pair) {
    state.splitInputs[u.id] = { checked: true, value: state.splitType === 'shares' ? 1 : '' };
  }
}

function getEligibleSplitParticipants() {
  const { groups, friends, currentUser } = state.bootstrap;
  if (state.expTargetType === 'group') {
    const g = groups.find((x) => x.id === $('exp-group').value);
    return (g?.members || []).map((m) => ({
      userId: m.userId,
      label: m.preferredName + (m.userId === currentUser.id ? ' (You)' : ''),
    }));
  }
  const friend = friends.find((f) => f.id === state.expSelectedFriendId);
  if (!friend) return [{ userId: currentUser.id, label: `${currentUser.displayName} (You)` }];
  return [
    { userId: currentUser.id, label: `${currentUser.displayName} (You)` },
    { userId: friend.id, label: friend.displayName },
  ];
}

function updateSplitTabUI() {
  $('split-type-tabs').querySelectorAll('[data-split]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.split === state.splitType);
  });
}

function renderSplitParticipants() {
  const eligible = getEligibleSplitParticipants();
  const listEl = $('split-participants-list');
  const currency = $('exp-currency').value || 'HKD';
  const amountCents = Math.round(Number($('exp-amount').value || 0) * 100);
  const checkedList = eligible.filter((p) => state.splitInputs[p.userId]?.checked);

  listEl.innerHTML = eligible
    .map((p) => {
      const entry = state.splitInputs[p.userId] || { checked: true, value: '' };
      let rightControl = '';
      if (state.splitType === 'equal') {
        const shareCents = entry.checked && checkedList.length > 0 ? Math.round(amountCents / checkedList.length) : 0;
        rightControl = `<span class="split-participant-preview mono">${entry.checked ? escapeHtml(formatCents(shareCents, currency)) : '—'}</span>`;
      } else {
        const placeholder = state.splitType === 'exact' ? '0.00' : state.splitType === 'percent' ? '%' : '1';
        const step = state.splitType === 'shares' ? '0.5' : '0.01';
        rightControl = `<input type="number" class="split-participant-input mono" data-split-val="${escapeHtml(p.userId)}" value="${escapeHtml(entry.value)}" placeholder="${placeholder}" step="${step}" min="0" ${entry.checked ? '' : 'disabled'}>`;
      }
      return `
      <div class="split-participant-row">
        <label>
          <input type="checkbox" data-split-check="${escapeHtml(p.userId)}" ${entry.checked ? 'checked' : ''}>
          <span>${escapeHtml(p.label)}</span>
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
      state.splitInputs[inp.dataset.splitVal].value = inp.value;
      updateSplitValidationBar();
    });
  });

  updateSplitValidationBar();
}

function updateSplitValidationBar() {
  const bar = $('split-validation-bar');
  const eligible = getEligibleSplitParticipants();
  const checked = eligible.filter((p) => state.splitInputs[p.userId]?.checked);
  const currency = $('exp-currency').value || 'HKD';
  const amountCents = Math.round(Number($('exp-amount').value || 0) * 100);

  if (checked.length === 0) {
    bar.innerHTML = '<span class="negative">Select at least 1 person</span><span></span>';
    return;
  }

  if (state.splitType === 'equal') {
    const each = Math.round(amountCents / checked.length);
    const eachHkd = currency !== 'HKD' ? Math.round(each * getRateToHkd(currency)) : null;
    const fxSuffix = eachHkd ? ` (≈ ${escapeHtml(formatCents(eachHkd, 'HKD'))})` : '';
    bar.innerHTML = `<span class="positive">Equal across ${checked.length} ${checked.length === 1 ? 'person' : 'people'}</span><span class="mono">~${escapeHtml(formatCents(each, currency))}${fxSuffix} / person</span>`;
  } else if (state.splitType === 'exact') {
    const entered = checked.reduce((acc, p) => acc + Math.round(Number(state.splitInputs[p.userId]?.value || 0) * 100), 0);
    const diff = amountCents - entered;
    const ok = amountCents > 0 && diff === 0;
    bar.innerHTML = `<span class="${ok ? 'positive' : 'negative'}">${ok ? 'Exact match' : `Remaining: ${escapeHtml(formatCents(diff, currency))}`}</span><span class="mono">Entered ${escapeHtml(formatCents(entered, currency))}</span>`;
  } else if (state.splitType === 'percent') {
    const sumPct = checked.reduce((acc, p) => acc + Number(state.splitInputs[p.userId]?.value || 0), 0);
    const ok = Math.abs(sumPct - 100) <= 0.01;
    bar.innerHTML = `<span class="${ok ? 'positive' : 'negative'}">${ok ? '100% allocated' : `${(100 - sumPct).toFixed(2)}% remaining`}</span><span class="mono">Total ${sumPct.toFixed(2)}%</span>`;
  } else if (state.splitType === 'shares') {
    const sumShares = checked.reduce((acc, p) => acc + Number(state.splitInputs[p.userId]?.value || 0), 0);
    bar.innerHTML = `<span class="${sumShares > 0 ? 'positive' : 'negative'}">${sumShares > 0 ? `Total ${sumShares} shares` : 'Enter positive shares'}</span><span class="mono">${checked.length} people</span>`;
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

// ----------------------------------------------------------------------------
// Modal 5: Dual-Mode Settlement (Mode A: Net | Mode B: Selected Transactions)
// ----------------------------------------------------------------------------
function openSettleModal(prefillFriendId = null, opts = {}) {
  const { friends, balances } = state.bootstrap;
  if (friends.length === 0) {
    showToast('Join a group first to connect friends.', 'error');
    return;
  }

  $('stl-friend').innerHTML = friends
    .map((f) => {
      const net = balances.byFriend?.[f.id]?.netHkdCents || 0;
      const suffix = net > 0 ? ` (+${formatCents(net, 'HKD')})` : net < 0 ? ` (${formatCents(net, 'HKD')})` : ' (settled)';
      return `<option value="${escapeHtml(f.id)}">${escapeHtml(f.displayName)}${escapeHtml(suffix)}</option>`;
    })
    .join('');

  const defaultFriend =
    prefillFriendId ||
    Object.values(balances.byFriend || {}).find((fb) => fb.pendingIOweSplits.length > 0 || fb.pendingTheyOweSplits.length > 0)?.friendId ||
    friends[0].id;
  $('stl-friend').value = defaultFriend;
  $('stl-note').value = '';
  $('stl-form-error').classList.add('hidden');

  state.stlMode = opts.mode === 'selected' ? 'selected' : 'net';
  state.stlContextFilter = 'all';
  state.stlSelectedSplitIds = new Set(Array.isArray(opts.splitIds) ? opts.splitIds : []);
  const fb = balances.byFriend?.[defaultFriend];
  state.stlDirection =
    opts.direction === 'iowe' || opts.direction === 'theyowe'
      ? opts.direction
      : fb && fb.pendingIOweSplits.length === 0 && fb.pendingTheyOweSplits.length > 0
      ? 'theyowe'
      : 'iowe';

  renderSettleModalBody();
  openModal('modal-settle');
}

function getFilteredModeBSplits(allSplits) {
  if (state.stlContextFilter === 'all') return allSplits;
  if (state.stlContextFilter === '__direct__') return allSplits.filter((sp) => !sp.groupId);
  return allSplits.filter((sp) => sp.groupId === state.stlContextFilter);
}

function renderSettleModalBody() {
  const { balances, groups } = state.bootstrap;
  const groupsById = Object.fromEntries(groups.map((g) => [g.id, g]));
  const friendId = $('stl-friend').value;
  const friend = getMasterUser(friendId);
  const fb = balances.byFriend?.[friendId] || {
    netHkdCents: 0,
    theyOweMeHkdCents: 0,
    iOweThemHkdCents: 0,
    pendingIOweSplits: [],
    pendingTheyOweSplits: [],
  };

  const isNet = state.stlMode === 'net';
  $('tab-stl-net').classList.toggle('active', isNet);
  $('tab-stl-selected').classList.toggle('active', !isNet);
  $('stl-panel-net').classList.toggle('hidden', !isNet);
  $('stl-panel-selected').classList.toggle('hidden', isNet);

  const totalPendingCount = fb.pendingIOweSplits.length + fb.pendingTheyOweSplits.length;

  if (isNet) {
    const netBox = $('stl-panel-net');
    if (totalPendingCount === 0) {
      netBox.innerHTML = `<div class="muted">No pending transactions between you and <strong>${escapeHtml(friend?.displayName || 'this friend')}</strong>.</div>`;
      $('btn-submit-settle').disabled = true;
    } else {
      $('btn-submit-settle').disabled = false;
      const net = fb.netHkdCents;
      const hero =
        net > 0
          ? `${escapeHtml(friend?.displayName)} pays you ${escapeHtml(formatCents(net, 'HKD'))}`
          : net < 0
          ? `You pay ${escapeHtml(friend?.displayName)} ${escapeHtml(formatCents(-net, 'HKD'))}`
          : `Mutual Net Offset: HK$0.00`;
      const cls = net > 0 ? 'positive' : net < 0 ? 'negative' : '';
      netBox.innerHTML = `
        <span class="mini-label">Mode A · Clears All ${totalPendingCount} Pending Items Across Groups &amp; 1-on-1</span>
        <div class="stl-net-hero mono ${cls}">${hero}</div>
        <div class="muted" style="font-size:12.5px">
          ${escapeHtml(friend?.displayName)} owes you <strong class="mono">${escapeHtml(formatCents(fb.theyOweMeHkdCents, 'HKD'))}</strong> (${fb.pendingTheyOweSplits.length} items)
          − You owe ${escapeHtml(friend?.displayName)} <strong class="mono">${escapeHtml(formatCents(fb.iOweThemHkdCents, 'HKD'))}</strong> (${fb.pendingIOweSplits.length} items).
          Confirming will mark <strong>all ${totalPendingCount}</strong> pending items as <strong>Settled</strong>.
        </div>
      `;
    }
  } else {
    $('btn-stl-dir-iowe').classList.toggle('active', state.stlDirection === 'iowe');
    $('btn-stl-dir-theyowe').classList.toggle('active', state.stlDirection === 'theyowe');

    const allSplits = state.stlDirection === 'iowe' ? fb.pendingIOweSplits : fb.pendingTheyOweSplits;

    // Context filter pills (All / each group / 1-on-1)
    const contextKeys = Array.from(new Set(allSplits.map((sp) => sp.groupId || '__direct__')));
    if (state.stlContextFilter !== 'all' && !contextKeys.includes(state.stlContextFilter)) {
      state.stlContextFilter = 'all';
    }
    const filterEl = $('stl-context-filters');
    if (contextKeys.length <= 1) {
      filterEl.innerHTML = '<span class="muted" style="font-size:11.5px">Tick specific items to settle</span>';
    } else {
      const pills = [
        { key: 'all', label: `All (${allSplits.length})` },
        ...contextKeys.map((k) => ({
          key: k,
          label: k === '__direct__' ? '1-on-1' : groupsById[k]?.name || 'Group',
        })),
      ];
      filterEl.innerHTML = pills
        .map(
          (p) =>
            `<button type="button" class="mini-pill-btn ${state.stlContextFilter === p.key ? 'active' : ''}" data-stl-ctx="${escapeHtml(p.key)}">${escapeHtml(p.label)}</button>`
        )
        .join('');
      filterEl.querySelectorAll('[data-stl-ctx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.stlContextFilter = btn.dataset.stlCtx;
          renderSettleModalBody();
        });
      });
    }

    const splits = getFilteredModeBSplits(allSplits);
    const listEl = $('stl-selected-list');

    if (splits.length === 0) {
      listEl.innerHTML = `<div class="empty-state" style="padding:14px">No pending transactions in this direction.</div>`;
      $('stl-selected-total-bar').innerHTML = '<span>0 items selected</span><span class="mono">HK$0.00</span>';
      $('btn-submit-settle').disabled = true;
    } else {
      listEl.innerHTML = splits
        .map((sp) => {
          const ctxLabel = sp.groupId ? groupsById[sp.groupId]?.name || 'Group' : '1-on-1 Friend';
          const checked = state.stlSelectedSplitIds.has(sp.splitId);
          return `
          <label class="stl-tx-item">
            <div class="stl-tx-left">
              <input type="checkbox" data-stl-split="${escapeHtml(sp.splitId)}" ${checked ? 'checked' : ''}>
              <div>
                <div class="stl-tx-title">${escapeHtml(sp.description)}</div>
                <div class="stl-tx-sub">${escapeHtml(ctxLabel)} · ${escapeHtml(formatShortDate(sp.expenseDate))}${sp.currency !== 'HKD' ? ` · ${escapeHtml(formatCents(sp.owedCents, sp.currency))}` : ''}</div>
              </div>
            </div>
            <strong class="mono">${escapeHtml(formatCents(sp.owedHkdCents, 'HKD'))}</strong>
          </label>
        `;
        })
        .join('');

      listEl.querySelectorAll('[data-stl-split]').forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) state.stlSelectedSplitIds.add(cb.dataset.stlSplit);
          else state.stlSelectedSplitIds.delete(cb.dataset.stlSplit);
          updateSelectedSettlementTotal(allSplits);
        });
      });

      updateSelectedSettlementTotal(allSplits);
    }
  }
}

function updateSelectedSettlementTotal(splits) {
  const chosen = splits.filter((sp) => state.stlSelectedSplitIds.has(sp.splitId));
  const sum = chosen.reduce((acc, sp) => acc + sp.owedHkdCents, 0);
  $('stl-selected-total-bar').innerHTML = `<span>${chosen.length} of ${splits.length} selected (untouched items stay Pending)</span><span class="mono">${escapeHtml(formatCents(sum, 'HKD'))}</span>`;
  $('btn-submit-settle').disabled = chosen.length === 0;
}

// ----------------------------------------------------------------------------
// Static Event Bindings
// ----------------------------------------------------------------------------
function switchView(view) {
  state.activeView = view;
  renderAll();
  closeMobileSidebar();
}

function closeMobileSidebar() {
  $('sidebar').classList.remove('open');
  $('sidebar-backdrop').classList.add('hidden');
}

function bindStaticEvents() {
  initTitleTooltips();
  applyLang(detectDefaultLang(), { rerender: false });

  // Boot retry & offline/online network listeners
  if ($('btn-boot-retry')) {
    $('btn-boot-retry').addEventListener('click', () => {
      init();
    });
  }
  window.addEventListener('pageshow', () => {
    const gBtn = $('btn-google-oauth');
    if (gBtn) {
      delete gBtn.dataset.busy;
      gBtn.disabled = false;
    }
  });
  window.addEventListener('offline', () => {
    syncOfflineBanner();
  });
  window.addEventListener('online', async () => {
    syncOfflineBanner();
    if (state.bootstrap) {
      try {
        await loadApp();
        showToast(t('toast_back_online'));
      } catch {
        // Non-fatal
      }
    }
  });

  // Sign In vs Create Account toggle
  $('btn-cred-mode-login').addEventListener('click', () => {
    state.credMode = 'login';
    $('btn-cred-mode-login').classList.add('active');
    $('btn-cred-mode-register').classList.remove('active');
    $('btn-cred-submit').textContent = t('auth_sign_in');
    $('auth-password').setAttribute('autocomplete', 'current-password');
    showAuthError('');
  });

  $('btn-cred-mode-register').addEventListener('click', () => {
    state.credMode = 'register';
    $('btn-cred-mode-register').classList.add('active');
    $('btn-cred-mode-login').classList.remove('active');
    $('btn-cred-submit').textContent = t('auth_create_account');
    $('auth-password').setAttribute('autocomplete', 'new-password');
    showAuthError('');
  });

  // Username & Password Login / Create Account submit
  $('form-credentials').addEventListener('submit', async (e) => {
    e.preventDefault();
    showAuthError('');
    const isReg = state.credMode === 'register';
    const endpoint = isReg ? '/api/auth/register' : '/api/auth/login';
    await withButtonLock($('btn-cred-submit'), isReg ? t('auth_creating') : t('auth_signing_in'), async () => {
      try {
        await apiFetch(endpoint, {
          method: 'POST',
          body: JSON.stringify({
            username: $('auth-username').value.trim(),
            password: $('auth-password').value,
          }),
        });
        $('auth-password').value = '';
        await loadApp();
      } catch (err) {
        showAuthError(err.message);
      }
    });
  });

  // Continue with Google — universal full-page OIDC redirect (zero popups, zero GSI SDK bugs,
  // never hardcodes a cached user name; works identically on Chrome, Safari, Edge, Firefox & Mobile)
  $('btn-google-oauth').addEventListener('click', () => {
    const btn = $('btn-google-oauth');
    if (btn.dataset.busy === 'true') return;
    showAuthError('');
    const googleClientId =
      state.authStatus?.googleClientId || window.SPLITSQUAD_CONFIG?.googleClientId || '';

    const redirectUri = getCanonicalRedirectUri();

    if (!googleClientId && state.authStatus?.supabaseUrl) {
      btn.dataset.busy = 'true';
      btn.disabled = true;
      window.location.assign(`${state.authStatus.supabaseUrl}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectUri)}`);
      return;
    }

    if (!googleClientId) {
      showAuthError('Google Sign-In is not configured for this deployment.');
      return;
    }

    btn.dataset.busy = 'true';
    btn.disabled = true;

    const oauthState = randomHex(16);
    const oauthNonce = randomHex(16);
    sessionStorage.setItem('ss_oauth_state', oauthState);
    sessionStorage.setItem('ss_oauth_nonce', oauthNonce);

    const params = new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: redirectUri,
      response_type: 'id_token',
      scope: 'openid email profile',
      prompt: 'select_account',
      nonce: oauthNonce,
      state: oauthState,
    });

    window.location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  // 1-Step Account Setup Modal (Master Display Name + Language + Theme)
  $('form-confirm-name').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('confirm-name-error').classList.add('hidden');
    await withButtonLock($('btn-submit-confirm-name'), '…', async () => {
      try {
        await apiFetch('/api/profile', {
          method: 'PATCH',
          body: JSON.stringify({
            displayName: $('confirm-display-name').value.trim(),
            confirmDisplayName: true,
            preferredLang: state.lang,
            preferredTheme: state.themePref,
          }),
        });
        closeModal('modal-confirm-name');
        showToast(t('toast_profile_saved'));
        await loadApp();
      } catch (err) {
        $('confirm-name-error').textContent = err.message;
        $('confirm-name-error').classList.remove('hidden');
      }
    });
  });

  // Profile chip modal
  $('btn-open-profile').addEventListener('click', () => {
    const me = state.bootstrap.currentUser;
    $('profile-uid').value = me.id;
    $('profile-display-name').value = me.displayName;
    $('profile-google-email').value = me.email || '';
    $('profile-form-error').classList.add('hidden');
    openModal('modal-profile');
  });

  $('form-profile').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('profile-form-error').classList.add('hidden');
    const body = { displayName: $('profile-display-name').value.trim() };
    const emailVal = $('profile-google-email').value.trim();
    if (emailVal && emailVal !== state.bootstrap.currentUser.email) {
      body.linkGoogleEmail = emailVal;
    }
    await withButtonLock($('btn-submit-profile'), '…', async () => {
      try {
        await apiFetch('/api/profile', { method: 'PATCH', body: JSON.stringify(body) });
        closeModal('modal-profile');
        showToast(t('toast_profile_saved'));
        await loadApp();
      } catch (err) {
        $('profile-form-error').textContent = err.message;
        $('profile-form-error').classList.remove('hidden');
      }
    });
  });

  // Navigation items
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeGroupId = null;
      state.activeFriendId = null;
      switchView(btn.dataset.view);
    });
  });

  $('btn-view-all-expenses').addEventListener('click', () => switchView('expenses'));
  $('btn-open-sidebar').addEventListener('click', () => {
    $('sidebar').classList.add('open');
    $('sidebar-backdrop').classList.remove('hidden');
    requestAnimationFrame(positionOnboardingPointer);
  });
  $('btn-close-sidebar').addEventListener('click', () => {
    closeMobileSidebar();
    requestAnimationFrame(positionOnboardingPointer);
  });
  $('sidebar-backdrop').addEventListener('click', () => {
    closeMobileSidebar();
    requestAnimationFrame(positionOnboardingPointer);
  });

  // Bilingual Language toggles (Login top-right, Sidebar bottom-left, Onboarding modal)
  document.querySelectorAll('[data-lang-choice]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextLang = btn.dataset.langChoice;
      const inOnboarding = Boolean(btn.closest('#modal-confirm-name'));
      applyLang(nextLang);
      if (state.bootstrap && !inOnboarding) {
        try {
          await apiFetch('/api/profile', {
            method: 'PATCH',
            body: JSON.stringify({ preferredLang: nextLang }),
          });
          if (state.bootstrap?.currentUser) state.bootstrap.currentUser.preferredLang = nextLang;
        } catch {
          // Non-fatal
        }
      }
    });
  });

  // Theme toggles (Sidebar bottom-left & Onboarding modal — saved per account + localStorage)
  applyTheme(localStorage.getItem('ss_theme') || 'system');
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if ((state.themePref || 'system') === 'system') applyTheme('system');
    });
  }
  window.addEventListener('resize', () => {
    hideTipPopover();
    requestAnimationFrame(positionOnboardingPointer);
  });
  document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextTheme = btn.dataset.themeChoice;
      const inOnboarding = Boolean(btn.closest('#modal-confirm-name'));
      applyTheme(nextTheme);
      if (state.bootstrap && !inOnboarding) {
        try {
          await apiFetch('/api/profile', {
            method: 'PATCH',
            body: JSON.stringify({ preferredTheme: nextTheme }),
          });
          if (state.bootstrap?.currentUser) state.bootstrap.currentUser.preferredTheme = nextTheme;
        } catch {
          // Non-fatal
        }
      }
    });
  });

  // Overview grouping toggle
  $('btn-ov-by-friend').addEventListener('click', () => {
    state.overviewGrouping = 'friend';
    $('btn-ov-by-friend').classList.add('active');
    $('btn-ov-by-group').classList.remove('active');
    renderOverview();
  });
  $('btn-ov-by-group').addEventListener('click', () => {
    state.overviewGrouping = 'group';
    $('btn-ov-by-group').classList.add('active');
    $('btn-ov-by-friend').classList.remove('active');
    renderOverview();
  });

  // Display currency
  $('display-currency-select').addEventListener('change', async (e) => {
    state.displayCurrency = e.target.value;
    renderAll();
    try {
      await apiFetch('/api/profile', { method: 'PATCH', body: JSON.stringify({ preferredCurrency: state.displayCurrency }) });
    } catch {
      // Non-fatal
    }
  });

  // Sign out
  $('btn-logout').addEventListener('click', async () => {
    await withButtonLock($('btn-logout'), null, async () => {
      try {
        await apiFetch('/api/auth/logout', { method: 'POST' });
      } catch {
        // Proceed with local session teardown even on transient network blip
      }
      resetClientSession();
      positionOnboardingPointer();
      try {
        const status = await apiFetch('/api/auth/status');
        state.authStatus = status;
        renderAuthGate(status);
      } catch {
        renderAuthGate();
      }
      showToast(t('toast_signed_out'));
    });
  });

  // Group Modal (+ New & Blank onboarding buttons)
  $('btn-open-new-group').addEventListener('click', () => openGroupModal('create'));
  if ($('btn-mobile-new-group')) {
    $('btn-mobile-new-group').addEventListener('click', () => openGroupModal('create'));
  }
  $('btn-empty-create-group').addEventListener('click', () => openGroupModal('create'));
  $('btn-empty-join-group').addEventListener('click', () => openGroupModal('join'));
  $('tab-group-create').addEventListener('click', () => switchGroupModalTab('create'));
  $('tab-group-join').addEventListener('click', () => switchGroupModalTab('join'));

  $('form-new-group').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('grp-create-error').classList.add('hidden');
    await withButtonLock($('btn-submit-group'), 'Creating…', async () => {
      try {
        const { group } = await apiFetch('/api/groups', {
          method: 'POST',
          body: JSON.stringify({
            name: $('grp-name').value.trim(),
            description: $('grp-desc').value.trim(),
            defaultCurrency: $('grp-currency').value,
            preferredName: $('grp-create-nickname').value.trim(),
          }),
        });
        closeModal('modal-group');
        state.activeGroupId = group.id;
        state.activeView = 'group';
        showToast(`Group "${group.name}" created! Share code: ${group.joinCode}`);
        await loadApp();
      } catch (err) {
        $('grp-create-error').textContent = err.message;
        $('grp-create-error').classList.remove('hidden');
      }
    });
  });

  $('btn-verify-group-code').addEventListener('click', async () => {
    $('grp-join-error').classList.add('hidden');
    const code = $('join-group-code').value.trim();
    if (!code) return;
    await withButtonLock($('btn-verify-group-code'), 'Verifying…', async () => {
      try {
        const { group } = await apiFetch('/api/groups/verify-code', {
          method: 'POST',
          body: JSON.stringify({ joinCode: code }),
        });
        state.verifiedJoinGroup = group;
        $('join-verified-name').textContent = `Verified: ${group.name}`;
        $('join-verified-meta').textContent = `${group.memberCount} member${group.memberCount === 1 ? '' : 's'} · Default ${group.defaultCurrency}`;
        $('join-group-verified-box').classList.remove('hidden');
        $('join-nickname-wrap').classList.remove('hidden');
        $('btn-submit-join-group').disabled = false;
        $('join-group-nickname').focus();
      } catch (err) {
        state.verifiedJoinGroup = null;
        $('join-group-verified-box').classList.add('hidden');
        $('join-nickname-wrap').classList.add('hidden');
        $('btn-submit-join-group').disabled = true;
        $('grp-join-error').textContent = err.message;
        $('grp-join-error').classList.remove('hidden');
      }
    });
  });

  $('form-join-group').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('grp-join-error').classList.add('hidden');
    await withButtonLock($('btn-submit-join-group'), 'Joining…', async () => {
      try {
        const { group } = await apiFetch('/api/groups/join', {
          method: 'POST',
          body: JSON.stringify({
            joinCode: $('join-group-code').value.trim(),
            preferredName: $('join-group-nickname').value.trim(),
          }),
        });
        closeModal('modal-group');
        state.activeGroupId = group.id;
        state.activeView = 'group';
        showToast(`Joined "${group.name}"!`);
        await loadApp();
      } catch (err) {
        $('grp-join-error').textContent = err.message;
        $('grp-join-error').classList.remove('hidden');
      }
    });
  });

  // Group Detail Actions
  $('btn-copy-group-code').addEventListener('click', async () => {
    const code = $('grp-detail-code').textContent;
    try {
      await navigator.clipboard.writeText(code);
      showToast(`Group code ${code} copied!`);
    } catch {
      showToast(`Group code: ${code}`);
    }
  });

  $('btn-rotate-group-code').addEventListener('click', async () => {
    if (!state.activeGroupId) return;
    if (!window.confirm('Rotate this group join code? The previous code will stop working for new members.')) return;
    await withButtonLock($('btn-rotate-group-code'), 'Rotating…', async () => {
      try {
        const { group } = await apiFetch(`/api/groups/${encodeURIComponent(state.activeGroupId)}/rotate-code`, { method: 'POST' });
        showToast(`New group code: ${group.joinCode}`);
        await loadApp();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  $('btn-edit-my-nickname').addEventListener('click', async () => {
    if (!state.activeGroupId) return;
    const currentNick = getDisplayNameInContext(state.bootstrap.currentUser.id, state.activeGroupId);
    const nextNick = window.prompt('Enter your preferred nickname in this group (unique within group):', currentNick);
    if (!nextNick || nextNick.trim() === currentNick) return;
    await withButtonLock($('btn-edit-my-nickname'), 'Updating…', async () => {
      try {
        await apiFetch(`/api/groups/${encodeURIComponent(state.activeGroupId)}/nickname`, {
          method: 'PATCH',
          body: JSON.stringify({ preferredName: nextNick.trim() }),
        });
        showToast(`Updated nickname in this group to "${nextNick.trim()}".`);
        await loadApp();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  $('btn-leave-group').addEventListener('click', async () => {
    if (!state.activeGroupId) return;
    if (!window.confirm('Leave this group? You can only leave when your balance in this group is HK$0.00.')) return;
    await withButtonLock($('btn-leave-group'), 'Leaving…', async () => {
      try {
        await apiFetch(
          `/api/groups/${encodeURIComponent(state.activeGroupId)}/members/${encodeURIComponent(state.bootstrap.currentUser.id)}`,
          { method: 'DELETE' }
        );
        state.activeGroupId = null;
        state.activeView = 'overview';
        showToast('Left group.');
        await loadApp();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  // Friend Detail Actions
  $('btn-friend-settle').addEventListener('click', () => openSettleModal(state.activeFriendId));
  $('btn-friend-add-exp').addEventListener('click', () => openAddExpenseModal('friend', state.activeFriendId));

  // Add Expense Modal & Controls
  $('btn-open-add-expense').addEventListener('click', () => openAddExpenseModal());
  $('btn-exp-target-group').addEventListener('click', () => {
    state.expTargetType = 'group';
    syncExpenseTargetUI();
  });
  $('btn-exp-target-friend').addEventListener('click', () => {
    state.expTargetType = 'friend';
    syncExpenseTargetUI();
  });
  $('exp-group').addEventListener('change', syncExpenseTargetUI);
  $('exp-friend-search').addEventListener('input', renderFriendPickerList);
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
          if (state.splitInputs[uid].checked && !state.splitInputs[uid].value) state.splitInputs[uid].value = 1;
        }
      }
      renderSplitParticipants();
    });
  });

  // Split builder quick selectors (All / Only Me)
  $('btn-split-all').addEventListener('click', () => {
    const eligible = getEligibleSplitParticipants();
    for (const p of eligible) {
      state.splitInputs[p.userId] = state.splitInputs[p.userId] || { checked: true, value: '' };
      state.splitInputs[p.userId].checked = true;
      if (state.splitType === 'shares' && !state.splitInputs[p.userId].value) state.splitInputs[p.userId].value = 1;
    }
    renderSplitParticipants();
  });

  $('btn-split-only-me').addEventListener('click', () => {
    const myId = state.bootstrap?.currentUser?.id;
    const eligible = getEligibleSplitParticipants();
    for (const p of eligible) {
      state.splitInputs[p.userId] = state.splitInputs[p.userId] || { checked: false, value: '' };
      state.splitInputs[p.userId].checked = p.userId === myId;
      if (p.userId === myId && state.splitType === 'shares') state.splitInputs[p.userId].value = 1;
    }
    renderSplitParticipants();
  });

  $('form-add-expense').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('exp-form-error');
    errEl.classList.add('hidden');

    const amountCents = Math.round(Number($('exp-amount').value) * 100);
    const eligible = getEligibleSplitParticipants();
    const participants = [];
    for (const p of eligible) {
      const entry = state.splitInputs[p.userId];
      if (!entry?.checked) continue;
      if (state.splitType === 'equal') participants.push({ userId: p.userId });
      else if (state.splitType === 'exact') participants.push({ userId: p.userId, amountCents: Math.round(Number(entry.value || 0) * 100) });
      else if (state.splitType === 'percent') participants.push({ userId: p.userId, percent: Number(entry.value || 0) });
      else if (state.splitType === 'shares') participants.push({ userId: p.userId, shares: Number(entry.value || 0) });
    }

    const isEditing = Boolean(state.editingExpenseId);
    const endpoint = isEditing ? `/api/expenses/${encodeURIComponent(state.editingExpenseId)}` : '/api/expenses';

    await withButtonLock($('btn-submit-expense'), isEditing ? 'Updating…' : 'Saving…', async () => {
      try {
        await apiFetch(endpoint, {
          method: isEditing ? 'PATCH' : 'POST',
          body: JSON.stringify({
            expenseType: state.expTargetType,
            groupId: state.expTargetType === 'group' ? $('exp-group').value : null,
            description: $('exp-desc').value.trim(),
            amountCents,
            currency: $('exp-currency').value,
            expenseDate: $('exp-date').value,
            paidBy: $('exp-paid-by').value,
            category: $('exp-category').value, // Optional ('' by default)
            splitType: state.splitType,
            participants,
            note: $('exp-note').value.trim(),
          }),
        });
        state.editingExpenseId = null;
        closeModal('modal-expense');
        showToast(isEditing ? 'Expense updated & balances recalculated.' : 'Expense saved & balances updated.');
        await loadApp();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });
  });

  // Settle Up Modal & Dual-Mode Controls
  $('btn-open-settle').addEventListener('click', () => openSettleModal());
  $('stl-friend').addEventListener('change', () => {
    state.stlContextFilter = 'all';
    state.stlSelectedSplitIds = new Set();
    renderSettleModalBody();
  });
  $('tab-stl-net').addEventListener('click', () => {
    state.stlMode = 'net';
    renderSettleModalBody();
  });
  $('tab-stl-selected').addEventListener('click', () => {
    state.stlMode = 'selected';
    renderSettleModalBody();
  });
  $('btn-stl-dir-iowe').addEventListener('click', () => {
    state.stlDirection = 'iowe';
    state.stlContextFilter = 'all';
    state.stlSelectedSplitIds = new Set();
    renderSettleModalBody();
  });
  $('btn-stl-dir-theyowe').addEventListener('click', () => {
    state.stlDirection = 'theyowe';
    state.stlContextFilter = 'all';
    state.stlSelectedSplitIds = new Set();
    renderSettleModalBody();
  });

  $('btn-stl-select-all').addEventListener('click', () => {
    const fb = state.bootstrap?.balances?.byFriend?.[$('stl-friend').value];
    if (!fb) return;
    const allSplits = state.stlDirection === 'iowe' ? fb.pendingIOweSplits : fb.pendingTheyOweSplits;
    const visible = getFilteredModeBSplits(allSplits);
    for (const sp of visible) state.stlSelectedSplitIds.add(sp.splitId);
    renderSettleModalBody();
  });

  $('btn-stl-clear-all').addEventListener('click', () => {
    state.stlSelectedSplitIds = new Set();
    renderSettleModalBody();
  });

  $('form-settle').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('stl-form-error');
    errEl.classList.add('hidden');
    await withButtonLock($('btn-submit-settle'), 'Settling…', async () => {
      try {
        await apiFetch('/api/settlements', {
          method: 'POST',
          body: JSON.stringify({
            mode: state.stlMode,
            otherUserId: $('stl-friend').value,
            splitIds: state.stlMode === 'selected' ? Array.from(state.stlSelectedSplitIds) : undefined,
            paymentMethod: $('stl-method').value,
            note: $('stl-note').value.trim(),
          }),
        });
        closeModal('modal-settle');
        showToast(state.stlMode === 'net' ? 'Net balance settled across all pending items!' : 'Selected transactions marked settled!');
        await loadApp();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });
  });

  // Mobile Bottom Navigation Bar
  document.querySelectorAll('.mob-nav-btn[data-mob-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeGroupId = null;
      state.activeFriendId = null;
      switchView(btn.dataset.mobView);
    });
  });
  $('mob-nav-add').addEventListener('click', () => openAddExpenseModal());
  $('mob-nav-groups').addEventListener('click', () => {
    $('sidebar').classList.add('open');
    $('sidebar-backdrop').classList.remove('hidden');
    requestAnimationFrame(positionOnboardingPointer);
  });

  // Expense Filters, FX Converter, Admin Controls
  $('expense-search').addEventListener('input', renderExpensesView);
  $('expense-category-filter').addEventListener('change', renderExpensesView);
  $('expense-currency-filter').addEventListener('change', renderExpensesView);
  $('conv-amount').addEventListener('input', updateConverterPreview);
  $('conv-from').addEventListener('change', updateConverterPreview);

  $('btn-refresh-fx').addEventListener('click', async () => {
    await withButtonLock($('btn-refresh-fx'), 'Refreshing…', async () => {
      try {
        await apiFetch('/api/fx/refresh', { method: 'POST' });
        showToast('Live exchange rates refreshed.');
        await loadApp();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  $('btn-toggle-lock').addEventListener('click', async () => {
    await withButtonLock($('btn-toggle-lock'), 'Updating…', async () => {
      try {
        const nextLocked = !state.bootstrap.settings.registrationLocked;
        await apiFetch('/api/admin/settings', {
          method: 'PATCH',
          body: JSON.stringify({ registrationLocked: nextLocked }),
        });
        showToast(nextLocked ? 'New sign-ups locked.' : 'New sign-ups unlocked.');
        await loadApp();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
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

  // Close modals
  document.querySelectorAll('.modal-close').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll('.modal-overlay').forEach((overlay) => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay && overlay.id !== 'modal-confirm-name') closeModal(overlay.id);
    });
  });

  // Keyboard shortcuts (Esc closes dismissible modals; 'n' opens Add Expense; '/' searches expenses)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideTipPopover();
      document.querySelectorAll('.modal-overlay:not(.hidden)').forEach((overlay) => {
        if (overlay.id !== 'modal-confirm-name') closeModal(overlay.id);
      });
      closeMobileSidebar();
      return;
    }

    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (!state.bootstrap || document.querySelector('.modal-overlay:not(.hidden)')) return;

    if (e.key === 'n' && state.bootstrap.groups.length > 0) {
      e.preventDefault();
      openAddExpenseModal();
    } else if (e.key === '/' && state.activeView === 'expenses') {
      e.preventDefault();
      $('expense-search')?.focus();
    }
  });
}

init().catch((err) => {
  console.error(err);
  setBootLoader(true, '', err.message || 'Failed to initialize SplitSquad.');
});
