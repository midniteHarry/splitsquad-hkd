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

  assert.ok(referencedIds.length > 30, 'Should verify all UI element references');
  const missing = referencedIds.filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], `Missing DOM IDs in index.html: ${missing.join(', ')}`);
});

test('Supabase SQL migration enables Row-Level Security on every table and installs 20-user cap trigger', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', '001_initial_schema.sql'), 'utf8');
  const createdTables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map((m) => m[1]);
  assert.ok(createdTables.length >= 8, 'Expected at least 8 core tables');

  for (const tbl of createdTables) {
    assert.ok(
      sql.includes(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY;`),
      `RLS must be enabled on public.${tbl}`
    );
  }

  assert.ok(sql.includes('pg_advisory_xact_lock'), 'Registration guard must serialize concurrent signups');
  assert.ok(sql.includes('MAX_USERS_REACHED'), 'Trigger must enforce 20-user cap');
  assert.ok(sql.includes('create_expense_atomic'), 'Atomic ACID expense RPC must be defined');
});

test('vercel.json configures weekly Monday cron and strict security/noindex headers', () => {
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.equal(config.crons?.[0]?.path, '/api/cron/refresh-fx');
  assert.equal(config.crons?.[0]?.schedule, '0 0 * * 1');

  const headers = config.headers?.[0]?.headers || [];
  const headerMap = Object.fromEntries(headers.map((h) => [h.key, h.value]));
  assert.ok(headerMap['Strict-Transport-Security']?.includes('max-age='));
  assert.equal(headerMap['X-Frame-Options'], 'DENY');
  assert.equal(headerMap['X-Content-Type-Options'], 'nosniff');
  assert.ok(headerMap['X-Robots-Tag']?.includes('noindex'));
  assert.ok(headerMap['Content-Security-Policy']?.includes("frame-ancestors 'none'"));
});
