import { parseCookies, serializeSessionCookie, signSession, timingSafeEqualStr, verifySession } from './crypto.js';
import { SUPPORTED_CURRENCIES } from './fx.js';
import { exportLedgerCsv } from './ledger.js';
import { getStore } from './store.js';

const SESSION_COOKIE = 'ss_session';

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(payload);
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 1024 * 256) throw Object.assign(new Error('Payload too large.'), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('Invalid JSON request body.'), { status: 400 });
  }
}

function isSecureRequest(req) {
  return req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
}

function getSessionUserId(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const session = verifySession(cookies[SESSION_COOKIE]);
  return session?.uid || null;
}

export async function handleApiRequest(req, res, storeOverride = null) {
  const store = storeOverride || getStore();
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname = urlObj.pathname.replace(/\/+$/, '') || '/';
  if (pathname === '/api/index' && urlObj.searchParams.has('__path')) {
    pathname = `/api/${urlObj.searchParams.get('__path').replace(/^\/+/, '')}`.replace(/\/+$/, '');
  }
  const method = req.method.toUpperCase();

  try {
    // ------------------------------------------------------------------------
    // Public Health & Auth Status
    // ------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, mode: store.getMode(), version: 3, timestamp: new Date().toISOString() });
    }

    if (method === 'GET' && pathname === '/api/auth/status') {
      const status = await store.getPublicStatus();
      const uid = getSessionUserId(req);
      const user = uid ? await store.getUserById(uid) : null;
      return sendJson(res, 200, {
        ...status,
        authenticated: Boolean(user),
        currentUser: user,
        currencies: SUPPORTED_CURRENCIES,
      });
    }

    // ------------------------------------------------------------------------
    // Authentication Routes (Username/Password + Google Sign-In)
    // ------------------------------------------------------------------------
    if (method === 'POST' && pathname === '/api/auth/register') {
      const body = await readJsonBody(req);
      const user = await store.registerUsernamePassword(body);
      const token = signSession({ uid: user.id, role: user.role });
      return sendJson(
        res,
        201,
        { authenticated: true, user },
        { 'Set-Cookie': serializeSessionCookie(SESSION_COOKIE, token, { secure: isSecureRequest(req) }) }
      );
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req);
      const user = await store.loginUsernamePassword(body);
      const token = signSession({ uid: user.id, role: user.role });
      return sendJson(
        res,
        200,
        { authenticated: true, user },
        { 'Set-Cookie': serializeSessionCookie(SESSION_COOKIE, token, { secure: isSecureRequest(req) }) }
      );
    }

    if (method === 'POST' && pathname === '/api/auth/google-token') {
      const body = await readJsonBody(req);
      let email = '';
      let displayName = '';
      let googleSub = '';
      let avatarUrl = null;

      if (body.idToken) {
        const resG = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(body.idToken)}`,
          { signal: AbortSignal.timeout(10000) }
        );
        if (!resG.ok) return sendJson(res, 401, { error: 'Google ID token verification failed.' });
        const info = await resG.json();
        const expectedAud = process.env.GOOGLE_CLIENT_ID;
        if (expectedAud && info.aud !== expectedAud) {
          return sendJson(res, 401, { error: 'Google token audience mismatch.' });
        }
        if (body.nonce && info.nonce && info.nonce !== body.nonce) {
          return sendJson(res, 401, { error: 'Google sign-in nonce mismatch. Please try again.' });
        }
        if (info.email_verified === false || info.email_verified === 'false') {
          return sendJson(res, 401, { error: 'Google account email is not verified.' });
        }
        email = info.email;
        displayName = info.name || email?.split('@')[0];
        googleSub = info.sub;
        avatarUrl = info.picture || null;
      } else if (body.accessToken) {
        const resG = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${body.accessToken}` },
          signal: AbortSignal.timeout(10000),
        });
        if (!resG.ok) return sendJson(res, 401, { error: 'Google OAuth access token verification failed.' });
        const info = await resG.json();
        email = info.email;
        displayName = info.name || email?.split('@')[0];
        googleSub = info.sub;
        avatarUrl = info.picture || null;
      } else {
        return sendJson(res, 400, { error: 'Missing Google OAuth token.' });
      }

      const user =
        store.getMode() === 'supabase'
          ? await store.registerOrLoginFromSupabaseUser({
              id: null,
              email,
              user_metadata: { sub: googleSub, full_name: displayName, avatar_url: avatarUrl },
            })
          : await store.sandboxGoogleLogin({ email, displayName, googleSub, avatarUrl });

      const token = signSession({ uid: user.id, role: user.role });
      return sendJson(
        res,
        200,
        { authenticated: true, user },
        { 'Set-Cookie': serializeSessionCookie(SESSION_COOKIE, token, { secure: isSecureRequest(req) }) }
      );
    }

    if (method === 'POST' && pathname === '/api/auth/supabase-exchange') {
      if (store.getMode() !== 'supabase') {
        return sendJson(res, 400, { error: 'Supabase mode is not enabled.' });
      }
      const body = await readJsonBody(req);
      if (!body.accessToken) return sendJson(res, 400, { error: 'Missing Supabase access token.' });
      const authUser = await store.verifySupabaseAccessToken(body.accessToken);
      const user = await store.registerOrLoginFromSupabaseUser(authUser);
      const token = signSession({ uid: user.id, role: user.role });
      return sendJson(
        res,
        200,
        { authenticated: true, user },
        { 'Set-Cookie': serializeSessionCookie(SESSION_COOKIE, token, { secure: isSecureRequest(req) }) }
      );
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': serializeSessionCookie(SESSION_COOKIE, '', { maxAge: 0, secure: isSecureRequest(req) }) }
      );
    }

    // ------------------------------------------------------------------------
    // Weekly Scheduled Cron Endpoint (Vercel Cron + CRON_SECRET protected)
    // ------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/cron/refresh-fx') {
      const expected = process.env.CRON_SECRET;
      if (expected) {
        const authHeader = req.headers.authorization || '';
        const provided = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
        if (!timingSafeEqualStr(provided, expected)) {
          return sendJson(res, 401, { error: 'Unauthorized cron request.' });
        }
      }
      const exchangeRates = await store.refreshFxRates(null);
      return sendJson(res, 200, { ok: true, exchangeRates });
    }

    // ------------------------------------------------------------------------
    // Authenticated Endpoints
    // ------------------------------------------------------------------------
    const currentUserId = getSessionUserId(req);
    if (!currentUserId) {
      return sendJson(res, 401, { error: 'Sign in to access SplitSquad.' });
    }

    if (method === 'GET' && pathname === '/api/bootstrap') {
      const data = await store.getBootstrap(currentUserId);
      return sendJson(res, 200, { ...data, currencies: SUPPORTED_CURRENCIES });
    }

    if (method === 'PATCH' && pathname === '/api/profile') {
      const body = await readJsonBody(req);
      const user = await store.updateProfile(currentUserId, body);
      return sendJson(res, 200, { user });
    }

    // Groups & Per-Group Preferred Names
    if (method === 'POST' && pathname === '/api/groups') {
      const body = await readJsonBody(req);
      const group = await store.createGroup(currentUserId, body);
      return sendJson(res, 201, { group });
    }

    if (method === 'POST' && pathname === '/api/groups/verify-code') {
      const body = await readJsonBody(req);
      const preview = await store.verifyGroupCode(body.joinCode);
      return sendJson(res, 200, { group: preview });
    }

    if (method === 'POST' && pathname === '/api/groups/join') {
      const body = await readJsonBody(req);
      const group = await store.joinGroup(currentUserId, body);
      return sendJson(res, 200, { group });
    }

    const nickMatch = pathname.match(/^\/api\/groups\/([^/]+)\/nickname$/);
    if (method === 'PATCH' && nickMatch) {
      const body = await readJsonBody(req);
      const group = await store.updateGroupNickname(currentUserId, decodeURIComponent(nickMatch[1]), body.preferredName);
      return sendJson(res, 200, { group });
    }

    const rotateMatch = pathname.match(/^\/api\/groups\/([^/]+)\/rotate-code$/);
    if (method === 'POST' && rotateMatch) {
      const group = await store.rotateGroupCode(currentUserId, decodeURIComponent(rotateMatch[1]));
      return sendJson(res, 200, { group });
    }

    const remMemMatch = pathname.match(/^\/api\/groups\/([^/]+)\/members\/([^/]+)$/);
    if (method === 'DELETE' && remMemMatch) {
      const result = await store.removeGroupMember(
        currentUserId,
        decodeURIComponent(remMemMatch[1]),
        decodeURIComponent(remMemMatch[2])
      );
      return sendJson(res, 200, result);
    }

    // Expenses & Dual Settlements
    if (method === 'POST' && pathname === '/api/expenses') {
      const body = await readJsonBody(req);
      const expense = await store.createExpense(currentUserId, body);
      return sendJson(res, 201, { expense });
    }

    const expByIdMatch = pathname.match(/^\/api\/expenses\/([^/]+)$/);
    if (method === 'PATCH' && expByIdMatch) {
      const body = await readJsonBody(req);
      const expense = await store.updateExpense(currentUserId, decodeURIComponent(expByIdMatch[1]), body);
      return sendJson(res, 200, { expense });
    }

    if (method === 'DELETE' && expByIdMatch) {
      const result = await store.deleteExpense(currentUserId, decodeURIComponent(expByIdMatch[1]));
      return sendJson(res, 200, result);
    }

    if (method === 'POST' && pathname === '/api/settlements') {
      const body = await readJsonBody(req);
      const settlement = await store.createSettlement(currentUserId, body);
      return sendJson(res, 201, { settlement });
    }

    const delStlMatch = pathname.match(/^\/api\/settlements\/([^/]+)$/);
    if (method === 'DELETE' && delStlMatch) {
      const result = await store.deleteSettlement(currentUserId, decodeURIComponent(delStlMatch[1]));
      return sendJson(res, 200, result);
    }

    // Admin-Only Endpoints
    if (method === 'POST' && pathname === '/api/fx/refresh') {
      const me = await store.getUserById(currentUserId);
      if (!me || me.role !== 'admin') return sendJson(res, 403, { error: 'Admin privileges required.' });
      const exchangeRates = await store.refreshFxRates(currentUserId);
      return sendJson(res, 200, { exchangeRates });
    }

    if (method === 'PATCH' && pathname === '/api/admin/settings') {
      const body = await readJsonBody(req);
      const settings = await store.updateAdminSettings(currentUserId, body);
      return sendJson(res, 200, { settings });
    }

    const resetPwMatch = pathname.match(/^\/api\/admin\/members\/([^/]+)\/reset-password$/);
    if (method === 'POST' && resetPwMatch) {
      const body = await readJsonBody(req);
      const result = await store.adminResetPassword(currentUserId, decodeURIComponent(resetPwMatch[1]), body.newPassword);
      return sendJson(res, 200, result);
    }

    const toggleMemMatch = pathname.match(/^\/api\/admin\/members\/([^/]+)$/);
    if (method === 'PATCH' && toggleMemMatch) {
      const body = await readJsonBody(req);
      const member = await store.toggleMemberActive(currentUserId, decodeURIComponent(toggleMemMatch[1]), body.isActive);
      return sendJson(res, 200, { member });
    }

    if (method === 'GET' && pathname === '/api/admin/export') {
      const data = await store.getFullExportData(currentUserId);
      const format = urlObj.searchParams.get('format') || 'csv';
      const usersById = Object.fromEntries(data.users.map((u) => [u.id, u]));
      const groupsById = Object.fromEntries(data.groups.map((g) => [g.id, g]));

      if (format === 'json') {
        const payload = JSON.stringify({ exportedAt: new Date().toISOString(), defaultCurrency: 'HKD', ...data }, null, 2);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="splitsquad-hkd-backup-${new Date().toISOString().slice(0, 10)}.json"`,
          'Cache-Control': 'no-store',
        });
        return res.end(payload);
      }

      const csv = exportLedgerCsv({
        expenses: data.expenses,
        settlements: data.settlements,
        usersById,
        groupsById,
      });
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="splitsquad-hkd-ledger-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'no-store',
      });
      return res.end(csv);
    }

    return sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
  } catch (err) {
    const status = err.status || (err.message?.includes('must') || err.message?.includes('Invalid') ? 400 : 500);
    return sendJson(res, status, { error: err.message || 'Internal server error' });
  }
}
