import crypto from 'node:crypto';

const EPHEMERAL_FALLBACK_KEY = crypto.createHash('sha256').update('splitsquad-local-sandbox-key-v1').digest();
const EPHEMERAL_SESSION_SECRET = crypto.createHash('sha256').update('splitsquad-local-session-secret-v1').digest('hex');

/**
 * Resolves the 32-byte AES-256 key from FIELD_ENCRYPTION_KEY (64 hex chars).
 * Falls back to a deterministic local sandbox key ONLY when running outside production.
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
 * Encrypts sensitive plaintext fields (e.g., private notes, Phase-2 Discord User IDs)
 * using AES-256-GCM with a random 96-bit IV and 128-bit authentication tag.
 * Output format: "v1:<iv_b64url>:<tag_b64url>:<ciphertext_b64url>"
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

/**
 * Decrypts and authenticates an AES-256-GCM encrypted field.
 * Throws if ciphertext, IV, or auth tag has been tampered with.
 */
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

function resolveSessionSecret(explicitSecret) {
  const s = (explicitSecret ?? process.env.SESSION_SECRET ?? '').trim();
  if (s) return s;
  if (process.env.NODE_ENV === 'production' && process.env.SUPABASE_URL) {
    throw new Error('SESSION_SECRET must be set in production.');
  }
  return EPHEMERAL_SESSION_SECRET;
}

/**
 * Creates an HMAC-SHA256 signed session cookie token with expiry.
 */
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

/**
 * Verifies an HMAC-SHA256 signed session token using constant-time comparison.
 * Returns decoded payload or null if invalid/expired.
 */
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

export function hashSecret(value) {
  return crypto.createHash('sha256').update(String(value).trim()).digest('hex');
}

export function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function generateInviteCode() {
  const bytes = crypto.randomBytes(6).toString('hex').toUpperCase();
  return `HK-${bytes.slice(0, 4)}-${bytes.slice(4, 8)}-${bytes.slice(8, 12)}`;
}

export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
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
