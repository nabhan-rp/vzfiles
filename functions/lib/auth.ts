import type { CloudflareEnv, PagesContext } from '../types';

export interface VerifiedUserIdentity {
  sub: string;
  legacyAuth0Sub: string | null;
  email: string | null;
  vzMail: string | null;
  name: string | null;
}

interface JwkEntry extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

interface CachedJwks {
  issuer: string;
  keys: JwkEntry[];
  expiresAt: number;
}

const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 30;
let inMemoryJwksCache: CachedJwks | null = null;

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function resolveAccountsIssuer(env: CloudflareEnv): string {
  const raw = (env.VZ_ACCOUNTS_ISSUER || env.AUTH0_DOMAIN || 'https://accounts.vz.gay').trim();
  if (!raw) return 'https://accounts.vz.gay';
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(withScheme);
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'accounts.vz.gay' || parsed.hostname.endsWith('.vz.gay'))
    ) {
      return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    }
  } catch {
    // fallback below
  }
  return 'https://accounts.vz.gay';
}

export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const bytesA = enc.encode(a);
  const bytesB = enc.encode(b);
  const maxLen = Math.max(bytesA.length, bytesB.length);
  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < maxLen; i++) {
    const byteA = i < bytesA.length ? bytesA[i] : 0;
    const byteB = i < bytesB.length ? bytesB[i] : 0;
    diff |= byteA ^ byteB;
  }
  return diff === 0 && bytesA.length > 0;
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function base64UrlToUint8Array(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeJwtPart<T>(part: string): T | null {
  try {
    const bytes = base64UrlToUint8Array(part);
    const json = new TextDecoder().decode(bytes);
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

function normalizeOptionalString(value: unknown, maxLen = 255): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

function normalizeOptionalEmail(value: unknown): string | null {
  const s = normalizeOptionalString(value, 255);
  return s && s.includes('@') ? s.toLowerCase() : null;
}

export async function fetchAccountsResource(
  env: CloudflareEnv,
  path: string,
  init?: RequestInit
): Promise<Response> {
  const issuer = resolveAccountsIssuer(env);
  if (env.VZACCOUNTS) {
    return env.VZACCOUNTS.fetch(`https://vzaccounts.internal${path}`, init);
  }
  return fetch(`${issuer}${path}`, init);
}

async function loadJwksKeys(env: CloudflareEnv, forceRefresh = false): Promise<JwkEntry[]> {
  const issuer = resolveAccountsIssuer(env);
  if (
    !forceRefresh &&
    inMemoryJwksCache &&
    inMemoryJwksCache.issuer === issuer &&
    inMemoryJwksCache.expiresAt > Date.now()
  ) {
    return inMemoryJwksCache.keys;
  }

  const res = await fetchAccountsResource(env, '/.well-known/jwks.json', {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`JWKS_FETCH_FAILED_${res.status}`);
  }
  const payload = (await res.json()) as { keys?: unknown };
  const keys = Array.isArray(payload.keys)
    ? (payload.keys.filter((k) => k && typeof k === 'object') as JwkEntry[])
    : [];

  inMemoryJwksCache = {
    issuer,
    keys,
    expiresAt: Date.now() + JWKS_CACHE_TTL_MS,
  };
  return keys;
}

async function verifySignatureWithJwk(
  jwk: JwkEntry,
  alg: string,
  signingInput: string,
  signatureBytes: Uint8Array<ArrayBuffer>
): Promise<boolean> {
  const dataBytes = new TextEncoder().encode(signingInput);
  try {
    if (alg === 'ES256' && jwk.kty === 'EC') {
      const key = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
      return await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        signatureBytes,
        dataBytes
      );
    }

    if (alg === 'RS256' && jwk.kty === 'RSA') {
      const key = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify']
      );
      return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signatureBytes, dataBytes);
    }
  } catch {
    return false;
  }
  return false;
}

interface VerifiedJwtResult {
  valid: boolean;
  claims?: Record<string, unknown>;
  jwksUnavailable?: boolean;
}

async function verifyJwtAgainstJwks(
  token: string,
  env: CloudflareEnv
): Promise<VerifiedJwtResult> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { valid: false };
  }

  const header = decodeJwtPart<{ alg?: string; kid?: string; typ?: string }>(parts[0]);
  const payload = decodeJwtPart<Record<string, unknown>>(parts[1]);
  if (!header || !payload) {
    return { valid: false };
  }

  const alg = typeof header.alg === 'string' ? header.alg : '';
  if (alg !== 'ES256' && alg !== 'RS256') {
    return { valid: false };
  }

  const expectedIssuer = resolveAccountsIssuer(env);
  const tokenIss =
    typeof payload.iss === 'string' ? payload.iss.trim().replace(/\/+$/, '') : '';
  if (!tokenIss || tokenIss !== expectedIssuer) {
    return { valid: false };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = typeof payload.exp === 'number' ? payload.exp : Number(payload.exp);
  if (!Number.isFinite(exp) || exp <= nowSec - CLOCK_SKEW_SECONDS) {
    return { valid: false };
  }

  if (payload.nbf !== undefined) {
    const nbf = typeof payload.nbf === 'number' ? payload.nbf : Number(payload.nbf);
    if (!Number.isFinite(nbf) || nbf > nowSec + CLOCK_SKEW_SECONDS) {
      return { valid: false };
    }
  }

  const expectedClientId = (env.VZ_OIDC_CLIENT_ID || '').trim();
  if (expectedClientId && payload.aud !== undefined) {
    const audList = Array.isArray(payload.aud)
      ? payload.aud.map((v) => String(v))
      : [String(payload.aud)];
    if (!audList.includes(expectedClientId)) {
      return { valid: false };
    }
  }

  const sub = normalizeOptionalString(payload.sub, 200);
  if (!sub) {
    return { valid: false };
  }

  let keys: JwkEntry[];
  try {
    keys = await loadJwksKeys(env, false);
  } catch {
    return { valid: false, jwksUnavailable: true };
  }

  const selectCandidates = (pool: JwkEntry[]) => {
    if (header.kid) {
      const matched = pool.filter((k) => k.kid === header.kid);
      if (matched.length > 0) return matched;
    }
    return pool;
  };

  let candidates = selectCandidates(keys);
  if (header.kid && !keys.some((k) => k.kid === header.kid)) {
    try {
      keys = await loadJwksKeys(env, true);
      candidates = selectCandidates(keys);
    } catch {
      // keep existing pool
    }
  }

  const signingInput = `${parts[0]}.${parts[1]}`;
  let sigBytes: Uint8Array<ArrayBuffer>;
  try {
    sigBytes = base64UrlToUint8Array(parts[2]);
  } catch {
    return { valid: false };
  }

  for (const jwk of candidates) {
    const ok = await verifySignatureWithJwk(jwk, alg, signingInput, sigBytes);
    if (ok) {
      return { valid: true, claims: payload };
    }
  }

  return { valid: false };
}

function extractIdentityFromClaims(claims: Record<string, unknown>): VerifiedUserIdentity | null {
  const sub = normalizeOptionalString(claims.sub, 200);
  if (!sub) return null;

  const legacyAuth0Sub =
    normalizeOptionalString(claims.legacy_auth0_sub, 200) ||
    normalizeOptionalString(claims.legacyAuth0Sub, 200) ||
    normalizeOptionalString(claims.auth0_sub, 200);

  const email =
    normalizeOptionalEmail(claims.email) ||
    normalizeOptionalEmail(claims.primary_email);

  const vzMail =
    normalizeOptionalEmail(claims.vz_mail) ||
    normalizeOptionalEmail(claims.vzMail);

  const name =
    normalizeOptionalString(claims.name, 160) ||
    normalizeOptionalString(claims.preferred_username, 120);

  return {
    sub,
    legacyAuth0Sub: legacyAuth0Sub && legacyAuth0Sub !== sub ? legacyAuth0Sub : null,
    email,
    vzMail,
    name,
  };
}

async function fetchUserInfoClaims(
  env: CloudflareEnv,
  token: string
): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetchAccountsResource(env, '/oauth/userinfo', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function buildIdentityCandidateSubs(identity: VerifiedUserIdentity): string[] {
  const list = [identity.sub];
  if (identity.legacyAuth0Sub && identity.legacyAuth0Sub !== identity.sub) {
    list.push(identity.legacyAuth0Sub);
  }
  return list;
}

export function buildIdentityCandidateEmails(identity: VerifiedUserIdentity): string[] {
  const set = new Set<string>();
  if (identity.email) set.add(identity.email.toLowerCase());
  if (identity.vzMail) set.add(identity.vzMail.toLowerCase());
  return Array.from(set);
}

export async function resolveVerifiedIdentity(
  context: PagesContext
): Promise<VerifiedUserIdentity | null> {
  const authHeader = context.request.headers.get('authorization') || '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const issuer = resolveAccountsIssuer(context.env);
  const edgeCache =
    typeof caches !== 'undefined'
      ? (caches as unknown as { default?: Cache }).default
      : undefined;
  let cacheKey: Request | null = null;

  if (edgeCache) {
    try {
      const tokenHash = await sha256Hex(`${issuer}:v2:${token}`);
      cacheKey = new Request(`https://vault-auth-cache.vz.internal/v2/${tokenHash}`);
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const parsed = (await cached.json()) as Partial<VerifiedUserIdentity>;
        if (typeof parsed.sub === 'string' && parsed.sub.trim()) {
          return {
            sub: parsed.sub.trim(),
            legacyAuth0Sub: normalizeOptionalString(parsed.legacyAuth0Sub, 200),
            email: normalizeOptionalEmail(parsed.email),
            vzMail: normalizeOptionalEmail(parsed.vzMail),
            name: normalizeOptionalString(parsed.name, 160),
          };
        }
      }
    } catch {
      cacheKey = null;
    }
  }

  let identity: VerifiedUserIdentity | null = null;
  const isJwtFormat = token.split('.').length === 3;

  if (isJwtFormat) {
    const jwtCheck = await verifyJwtAgainstJwks(token, context.env);
    if (jwtCheck.valid && jwtCheck.claims) {
      identity = extractIdentityFromClaims(jwtCheck.claims);
      // Access tokens from accounts.vz.gay are lean JWTs; enrich email/legacy_auth0_sub via /oauth/userinfo once
      if (identity && (!identity.email || !identity.legacyAuth0Sub)) {
        const ui = await fetchUserInfoClaims(context.env, token);
        if (ui) {
          const enriched = extractIdentityFromClaims(ui);
          if (enriched && enriched.sub === identity.sub) {
            identity = {
              sub: identity.sub,
              legacyAuth0Sub: identity.legacyAuth0Sub || enriched.legacyAuth0Sub,
              email: identity.email || enriched.email,
              vzMail: identity.vzMail || enriched.vzMail,
              name: identity.name || enriched.name,
            };
          }
        }
      }
    } else if (jwtCheck.jwksUnavailable) {
      // Only fall back to Service Binding / userinfo if JWKS endpoint was transiently unreachable
      const ui = await fetchUserInfoClaims(context.env, token);
      if (ui) identity = extractIdentityFromClaims(ui);
    } else {
      // Cryptographically invalid or expired JWT — reject immediately
      return null;
    }
  } else {
    // Opaque Bearer token fallback verified strictly against accounts.vz.gay /oauth/userinfo
    const ui = await fetchUserInfoClaims(context.env, token);
    if (ui) identity = extractIdentityFromClaims(ui);
  }

  if (!identity) return null;

  if (edgeCache && cacheKey) {
    const cacheRes = new Response(JSON.stringify(identity), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'private, max-age=120',
      },
    });
    const writePromise = edgeCache.put(cacheKey, cacheRes).catch(() => {});
    if (typeof context.waitUntil === 'function') {
      context.waitUntil(writePromise);
    } else {
      await writePromise;
    }
  }

  return identity;
}

export async function resolveVerifiedSub(context: PagesContext): Promise<string | null> {
  const identity = await resolveVerifiedIdentity(context);
  return identity ? identity.sub : null;
}
