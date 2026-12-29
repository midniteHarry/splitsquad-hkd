import { parseCookies, serializeSessionCookie, signSession, timingSafeEqualStr, verifySession } from './crypto.js';
import { SUPPORTED_CURRENCIES } from './fx.js';
import { computeBalances, exportLedgerCsv } from './ledger.js';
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
    if (total > 1024 * 256) {
      const err = new Error('Payload too large.');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    const err = new Error('Invalid JSON request body.');
    err.status = 400;
    throw err;
  }
}

function isSecureRequest(req) {
  return req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
}

function getSessionUserId(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies[SESSION_COOKIE];
  const session = verifySession(token);
  return session?.uid || null;
}

export async function handleApiRequest(req, res, storeOverride = null) {
  const store = storeOverride || getStore();
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();

  try {
    // ------------------------------------------------------------------------
    // Public Health & Status
    // ------------------------------------------------------------------------
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, mode: store.getMode(), timestamp: new Date().toISOString() });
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
    // Auth Routes (Google OAuth via Supabase OR Sandbox Google Sign-In)
    // ------------------------------------------------------------------------
    if (method === 'POST' && pathname === '/api/auth/sandbox-login') {
      if (store.getMode() !== 'sandbox') {
        return sendJson(res, 403, { error: 'Sandbox login is disabled in production Supabase mode.' });
      }
      const body = await readJsonBody(req);
      let user;
      if (body.userId) {
        user = await store.sandboxLoginExisting(body.userId);
      } else {
        user = await store.registerOrLoginGoogleUser({
          email: body.email,
          displayName: body.displayName,
          inviteCode: body.inviteCode,
        });
      }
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
      if (!body.accessToken) {
        return sendJson(res, 400, { error: 'Missing Supabase access token.' });
      }
      const authUser = await store.verifySupabaseAccessToken(body.accessToken);
      const user = await store.registerOrLoginFromSupabaseUser(authUser, body.inviteCode);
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
      const rates = await store.refreshFxRates(null);
      return sendJson(res, 200, { ok: true, exchangeRates: rates });
    }

    // ------------------------------------------------------------------------
    // Authenticated Endpoints Below
    // ------------------------------------------------------------------------
    const currentUserId = getSessionUserId(req);
    if (!currentUserId) {
      return sendJson(res, 401, { error: 'Sign in with Google to access SplitSquad.' });
    }

    if (method === 'GET' && pathname === '/api/bootstrap') {
      const data = await store.getBootstrap(currentUserId);
      const balancesAll = computeBalances({
        users: data.users,
        expenses: data.expenses,
        settlements: data.settlements,
      });
      return sendJson(res, 200, {
        ...data,
        currencies: SUPPORTED_CURRENCIES,
        balances: balancesAll,
      });
    }

    if (method === 'POST' && pathname === '/api/groups') {
      const body = await readJsonBody(req);
      const group = await store.createGroup(currentUserId, body);
      return sendJson(res, 201, { group });
    }

    if (method === 'POST' && pathname === '/api/expenses') {
      const body = await readJsonBody(req);
      const expense = await store.createExpense(currentUserId, body);
      return sendJson(res, 201, { expense });
    }

    const deleteExpenseMatch = pathname.match(/^\/api\/expenses\/([^/]+)$/);
    if (method === 'DELETE' && deleteExpenseMatch) {
      const result = await store.deleteExpense(currentUserId, decodeURIComponent(deleteExpenseMatch[1]));
      return sendJson(res, 200, result);
    }

    if (method === 'POST' && pathname === '/api/settlements') {
      const body = await readJsonBody(req);
      const settlement = await store.createSettlement(currentUserId, body);
      return sendJson(res, 201, { settlement });
    }

    if (method === 'POST' && pathname === '/api/fx/refresh') {
      const me = await store.getUserById(currentUserId);
      if (!me || me.role !== 'admin') {
        return sendJson(res, 403, { error: 'Only the group admin can manually trigger an FX refresh.' });
      }
      const exchangeRates = await store.refreshFxRates(currentUserId);
      return sendJson(res, 200, { exchangeRates });
    }

    if (method === 'PATCH' && pathname === '/api/profile') {
      const body = await readJsonBody(req);
      const user = await store.updatePreferences(currentUserId, body);
      return sendJson(res, 200, { user });
    }

    if (method === 'PATCH' && pathname === '/api/admin/settings') {
      const body = await readJsonBody(req);
      const settings = await store.updateAdminSettings(currentUserId, body);
      return sendJson(res, 200, { settings });
    }

    const toggleMemberMatch = pathname.match(/^\/api\/admin\/members\/([^/]+)$/);
    if (method === 'PATCH' && toggleMemberMatch) {
      const body = await readJsonBody(req);
      const member = await store.toggleMemberActive(currentUserId, decodeURIComponent(toggleMemberMatch[1]), body.isActive);
      return sendJson(res, 200, { member });
    }

    if (method === 'GET' && pathname === '/api/admin/export') {
      const data = await store.getBootstrap(currentUserId);
      const format = urlObj.searchParams.get('format') || 'csv';
      const usersById = Object.fromEntries(data.users.map((u) => [u.id, u]));
      const groupsById = Object.fromEntries(data.groups.map((g) => [g.id, g]));

      if (format === 'json') {
        const payload = JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            defaultCurrency: 'HKD',
            users: data.users,
            groups: data.groups,
            expenses: data.expenses,
            settlements: data.settlements,
            exchangeRates: data.exchangeRates,
          },
          null,
          2
        );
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
