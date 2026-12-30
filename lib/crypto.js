import crypto from 'node:crypto';

const EPHEMERAL_FALLBACK_KEY = crypto.createHash('sha256').update('splitsquad-local-sandbox-key-v2').digest();
const EPHEMERAL_SESSION_SECRET = crypto.createHash('sha256').update('splitsquad-local-session-secret-v2').digest('hex');

/**
 * Resolves the 32-byte AES-256 key from FIELD_ENCRYPTION_KEY (64 hex chars).
 */
export function resolveEncryptionKey(explicitHex) {
  const raw = (explicitHex ?? process.env.FIELD_ENCRYPTION_KEY ?? '').trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
  }
  if (process.env.NODE_ENV === 'production' && process.env.SUPABASE_URL) {
    throw new Error('FIELD_ENCRYPTION_KEY must be set in production.');
  }
  return EPHEMERAL_FALLBACK_KEY;
}

/**
 * AES-256-GCM authenticated encryption for sensitive fields
 * (private notes, Phase-2 Discord User IDs, mobile push endpoints).
 * Output: "v1:<iv_b64url>:<tag_b64url>:<ciphertext_b64url>"
 */
export function encryptField(plaintext, explicitKeyHex) {
  if (plaintext === null || plaintext === undefined || plaintext === '') {
    return null;
  }
  const key = resolveEncryptionKey(explicitKeyHex);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptField(payload, explicitKeyHex) {
  if (payload === null || payload === undefined || payload === '') {
    return '';
  }
  if (typeof payload !== 'string' || !payload.startsWith('v1:')) {
    return String(payload);
  }
  const parts = payload.split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted payload.');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const key = resolveEncryptionKey(explicitKeyHex);
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const ciphertext = Buffer.from(dataB64, 'base64url');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Password hashing using Node's native scrypt + 16-byte random salt.
 * Supports ANY non-empty password length (e.g. "123") safely with zero plaintext storage.
 * Output: "scrypt:<salt_hex>:<derived_key_hex>"
 */
export function hashPassword(password) {
  const pw = String(password ?? '');
  if (pw.length === 0) {
    throw new Error('Password cannot be empty.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

/**
 * Constant-time verification of a password against a stored scrypt hash.
 */
export function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.startsWith('scrypt:')) {
    return false;
  }
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  const pw = String(password ?? '');
  if (pw.length === 0) return false;

  const derived = crypto.scryptSync(pw, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function resolveSessionSecret(explicitSecret) {
  const s = (explicitSecret ?? process.env.SESSION_SECRET ?? '').trim();
  if (s) return s;
  if (process.env.NODE_ENV === 'production' && process.env.SUPABASE_URL) {
    throw new Error('SESSION_SECRET must be set in production.');
  }
  return EPHEMERAL_SESSION_SECRET;
}

export function signSession(payload, ttlSeconds = 60 * 60 * 24 * 14, explicitSecret) {
  const secret = resolveSessionSecret(explicitSecret);
  const body = {
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySession(token, explicitSecret) {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return null;
  }
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;

  const secret = resolveSessionSecret(explicitSecret);
  const expected = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Generates a readable shareable Group Join Code (e.g. "TOKYO-7K2M").
 */
export function generateGroupCode(groupName = 'GRP') {
  const prefix =
    String(groupName)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 5) || 'GROUP';
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(4);
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `${prefix}-${suffix}`;
}

export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function serializeSessionCookie(name, value, { maxAge = 60 * 60 * 24 * 14, secure = false } = {}) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
