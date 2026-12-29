import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  decryptField,
  encryptField,
  generateGroupCode,
  hashPassword,
  signSession,
  verifyPassword,
  verifySession,
} from '../lib/crypto.js';

const KEY_A = crypto.randomBytes(32).toString('hex');
const KEY_B = crypto.randomBytes(32).toString('hex');

test('AES-256-GCM encrypts with unique IV and round-trips plaintext', () => {
  const secretNote = 'FPS Ref #994821 — Paid for Shinjuku Airbnb';
  const enc1 = encryptField(secretNote, KEY_A);
  const enc2 = encryptField(secretNote, KEY_A);

  assert.ok(enc1.startsWith('v1:'));
  assert.notEqual(enc1, enc2);
  assert.equal(decryptField(enc1, KEY_A), secretNote);
  assert.equal(decryptField(enc2, KEY_A), secretNote);
});

test('AES-256-GCM rejects tampered ciphertext or wrong key', () => {
  const enc = encryptField('Discord ID: 123456789012345678', KEY_A);
  const parts = enc.split(':');
  const flipped = parts[3].slice(0, -1) + (parts[3].endsWith('A') ? 'B' : 'A');
  const tampered = [parts[0], parts[1], parts[2], flipped].join(':');

  assert.throws(() => decryptField(tampered, KEY_A));
  assert.throws(() => decryptField(enc, KEY_B));
});

test('scrypt password hashing supports short passwords like "123" with unique random salt', () => {
  const h1 = hashPassword('123');
  const h2 = hashPassword('123');
  assert.ok(h1.startsWith('scrypt:'));
  assert.notEqual(h1, h2, 'Each hash must have a unique salt');
  assert.equal(verifyPassword('123', h1), true);
  assert.equal(verifyPassword('123', h2), true);
  assert.equal(verifyPassword('124', h1), false);
  assert.equal(verifyPassword('', h1), false);
  assert.throws(() => hashPassword(''));
});

test('HMAC-SHA256 session cookie signs, verifies, and rejects tampering or expiry', () => {
  const secret = 'test-session-secret-64-chars-1234567890';
  const token = signSession({ uid: 'usr_harry', role: 'admin' }, 3600, secret);
  const decoded = verifySession(token, secret);
  assert.equal(decoded.uid, 'usr_harry');
  assert.equal(decoded.role, 'admin');

  assert.equal(verifySession(`${token}x`, secret), null);
  assert.equal(verifySession(token, 'other-secret'), null);
  assert.equal(verifySession(signSession({ uid: 'usr_harry' }, -10, secret), secret), null);
});

test('generateGroupCode creates readable uppercase shareable join codes', () => {
  const code = generateGroupCode('Tokyo Trip 2026');
  assert.match(code, /^TOKYO-[A-Z2-9]{4}$/);
});
