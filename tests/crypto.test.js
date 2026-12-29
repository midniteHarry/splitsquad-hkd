import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { decryptField, encryptField, signSession, verifySession } from '../lib/crypto.js';

const KEY_A = crypto.randomBytes(32).toString('hex');
const KEY_B = crypto.randomBytes(32).toString('hex');

test('AES-256-GCM encrypts with unique IV and round-trips plaintext', () => {
  const secretNote = 'FPS Ref #994821 — Paid for Shinjuku Airbnb';
  const enc1 = encryptField(secretNote, KEY_A);
  const enc2 = encryptField(secretNote, KEY_A);

  assert.ok(enc1.startsWith('v1:'));
  assert.notEqual(enc1, enc2, 'Each encryption must use a fresh random 96-bit IV');
  assert.equal(decryptField(enc1, KEY_A), secretNote);
  assert.equal(decryptField(enc2, KEY_A), secretNote);
});

test('AES-256-GCM rejects tampered ciphertext or wrong key', () => {
  const enc = encryptField('Discord ID: 123456789012345678', KEY_A);
  const parts = enc.split(':');
  // Flip one char in ciphertext
  const flipped = parts[3].slice(0, -1) + (parts[3].endsWith('A') ? 'B' : 'A');
  const tampered = [parts[0], parts[1], parts[2], flipped].join(':');

  assert.throws(() => decryptField(tampered, KEY_A), 'Tampered ciphertext must fail authentication');
  assert.throws(() => decryptField(enc, KEY_B), 'Wrong key must fail decryption');
});

test('HMAC-SHA256 session cookie signs, verifies, and rejects tampering or expiry', () => {
  const secret = 'test-session-secret-64-chars-1234567890';
  const token = signSession({ uid: 'usr_harry', role: 'admin' }, 3600, secret);
  const decoded = verifySession(token, secret);
  assert.equal(decoded.uid, 'usr_harry');
  assert.equal(decoded.role, 'admin');

  // Tampered signature
  assert.equal(verifySession(`${token}x`, secret), null);
  // Wrong secret
  assert.equal(verifySession(token, 'other-secret'), null);
  // Expired token
  const expired = signSession({ uid: 'usr_harry' }, -10, secret);
  assert.equal(verifySession(expired, secret), null);
});
