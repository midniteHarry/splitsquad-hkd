import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Every DOM element ID referenced via $("...") in public/app.js exists in public/index.html', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');

  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const referencedIds = [...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]);

  assert.ok(referencedIds.length > 50, 'Should verify all v2 UI element references');
  const missing = referencedIds.filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], `Missing DOM IDs in index.html: ${missing.join(', ')}`);
});

test('Supabase SQL migration enables RLS on every table, enforces unique per-group nicknames, and sets first-user admin', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '001_initial_schema.sql'), 'utf8');
  const createdTables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map((m) => m[1]);
  assert.ok(createdTables.length >= 8, 'Expected at least 8 core tables');

  for (const tbl of createdTables) {
    assert.ok(
      sql.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY;`),
      `RLS must be enabled on public.${tbl}`
    );
  }

  assert.ok(sql.includes('idx_group_members_unique_nickname'), 'Unique per-group preferred name index must exist');
  assert.ok(sql.includes('settled_by_settlement_id'), 'Per-split settlement foreign key must exist');
  assert.ok(sql.includes("NEW.role := 'admin'"), 'First registered account must automatically become admin');
});

test('vercel.json configures daily cron fallback and strict security/noindex headers', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.equal(config.crons?.[0]?.path, '/api/cron/refresh-fx');
  assert.equal(config.crons?.[0]?.schedule, '0 0 * * *');

  const headers = config.headers?.[0]?.headers || [];
  const headerMap = Object.fromEntries(headers.map((h) => [h.key, h.value]));
  assert.ok(headerMap['Strict-Transport-Security']?.includes('max-age='));
  assert.equal(headerMap['X-Frame-Options'], 'DENY');
  assert.equal(headerMap['X-Content-Type-Options'], 'nosniff');
  assert.ok(headerMap['X-Robots-Tag']?.includes('noindex'));
});

test('v3 production UI checks: standard OIDC Google redirect (zero GSI popup bug), no preview/sandbox wording, pure login gate', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const cfg = fs.readFileSync(path.join(ROOT, 'public', 'config.js'), 'utf8');
  const visibleHtml = html.replace(/<!--[\s\S]*?-->/g, '');
  assert.equal(/preview mode/i.test(visibleHtml), false, 'index.html must not contain "preview mode" text');
  assert.equal(/\bsandbox\b/i.test(visibleHtml), false, 'index.html must not contain "sandbox" text');
  assert.equal(html.includes('modal-google-signin'), false, 'Fake email-typing Google fallback modal must be removed');
  assert.equal(html.includes('accounts.google.com/gsi/client'), false, 'Must NOT load broken GSI popup script');
  assert.ok(js.includes('https://accounts.google.com/o/oauth2/v2/auth'), 'app.js must use universal OIDC redirect endpoint');
  assert.ok(/<script src="\.\/config\.js(\?[^"]*)?"><\/script>/.test(html), 'index.html must load ./config.js before app.js');
  assert.ok(cfg.includes('.apps.googleusercontent.com'), 'public/config.js must have a live Google OAuth Web Client ID');
  assert.ok(html.includes('class="auth-divider"'), 'Landing page must have clean line breaker divider');
  assert.ok(html.includes('id="btn-google-oauth"'), 'Landing page must have Continue with Google button');
  assert.equal(html.includes('demo-account-list'), false, 'Landing page must NEVER display a list of accounts');
});
