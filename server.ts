import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VIKING_API_BASE = 'https://vikingfile.com/api';

function isAllowedVikingUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'vikingfile.com' || parsed.hostname.endsWith('.vikingfile.com'))
    );
  } catch {
    return false;
  }
}

function isAllowedPartUploadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      host === '[::1]'
    ) {
      return false;
    }
    if (host === 'vikingfile.com' || host.endsWith('.vikingfile.com') || host.endsWith('.io.cloud.ovh.net')) {
      return true;
    }
    return (
      parsed.searchParams.has('X-Amz-Signature') &&
      parsed.searchParams.has('uploadId') &&
      parsed.searchParams.has('partNumber')
    );
  } catch {
    return false;
  }
}

async function postVikingForm(
  endpoint: string,
  params: URLSearchParams
): Promise<{ status: number; data: unknown }> {
  const upstream = await fetch(`${VIKING_API_BASE}/${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      Accept: 'application/json',
    },
    body: params.toString(),
  });

  const text = await upstream.text();
  try {
    return { status: upstream.status, data: JSON.parse(text) };
  } catch {
    return { status: upstream.status, data: { raw: text, error: text || 'Invalid upstream response' } };
  }
}

async function getVikingServer(): Promise<string> {
  const res = await fetch(`${VIKING_API_BASE}/get-server`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Failed to get upload server (${res.status})`);
  }
  const data = (await res.json()) as { server?: string };
  if (!data.server || !isAllowedVikingUrl(data.server)) {
    throw new Error('Invalid upload server returned by VikingFile');
  }
  return data.server.replace(/\/+$/, '');
}

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'vz-files', domain: 'files.vz.gay' });
  });

  // Chunk relay fallback for presigned PUT URLs if browser CORS blocks ETag header
  app.put(
    '/api/viking/upload-part',
    express.raw({ type: '*/*', limit: '2gb' }),
    async (req: Request, res: Response) => {
      try {
        const targetUrl = String(req.headers['x-target-url'] || '');
        if (!targetUrl || !isAllowedPartUploadUrl(targetUrl)) {
          res.status(400).json({ error: 'Invalid or disallowed VikingFile part URL' });
          return;
        }

        const bodyBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
        const upstream = await fetch(targetUrl, {
          method: 'PUT',
          headers: {
            'Content-Length': String(bodyBuffer.length),
          },
          body: new Uint8Array(bodyBuffer),
        });

        const rawEtag = upstream.headers.get('etag') || upstream.headers.get('ETag') || '';
        const etag = rawEtag.replace(/^"|"$/g, '');

        if (!upstream.ok) {
          const errText = await upstream.text().catch(() => '');
          res.status(upstream.status).json({
            error: errText || `Part upload failed with status ${upstream.status}`,
          });
          return;
        }

        res.json({ etag });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to relay upload part',
        });
      }
    }
  );

  // Legacy single-request file upload relay (fallback when multipart/CORS is constrained)
  app.post(
    '/api/viking/legacy-upload',
    express.raw({ type: '*/*', limit: '250mb' }),
    async (req: Request, res: Response) => {
      try {
        const filenameHeader = String(req.headers['x-file-name'] || 'upload.bin');
        const filename = decodeURIComponent(filenameHeader);
        const userHash = String(req.headers['x-user-hash'] || '');
        const folderPath = String(req.headers['x-file-path'] || '');
        const contentType = String(req.headers['content-type'] || 'application/octet-stream');

        const serverUrl = await getVikingServer();
        const form = new FormData();
        const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
        form.append('file', new Blob([new Uint8Array(bytes)], { type: contentType }), filename);
        form.append('user', userHash);
        if (folderPath) form.append('path', folderPath);

        const upstream = await fetch(serverUrl, {
          method: 'POST',
          body: form,
        });

        const text = await upstream.text();
        try {
          res.status(upstream.status).json(JSON.parse(text));
        } catch {
          res.status(upstream.status).json({ raw: text, error: 'Unexpected upload response' });
        }
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Legacy upload failed',
        });
      }
    }
  );

  app.use(express.json({ limit: '2mb' }));

  interface DevVerifiedIdentity {
    sub: string;
    legacyAuth0Sub: string | null;
    email: string | null;
    vzMail: string | null;
    name: string | null;
  }

  interface DevVaultRecord {
    sub: string;
    legacyAuth0Sub: string | null;
    userEmail: string | null;
    profiles: unknown[];
    activeProfileId: string | null;
    updatedAt: string;
  }

  const devVaultStore = new Map<string, DevVaultRecord>();
  const devAuthCache = new Map<string, { identity: DevVerifiedIdentity; expiresAt: number }>();
  let devJwksCache: { issuer: string; keys: Array<JsonWebKey & { kid?: string; alg?: string }>; expiresAt: number } | null = null;

  function resolveDevAccountsIssuer(): string {
    const raw = (
      process.env.VZ_ACCOUNTS_ISSUER ||
      process.env.VITE_VZ_ACCOUNTS_ISSUER ||
      process.env.AUTH0_DOMAIN ||
      'https://accounts.vz.gay'
    ).trim();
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

  function constantTimeEqualSecret(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length === 0 || bufA.length !== bufB.length) {
      // Compare dummy buffer of equal length to avoid short-circuit timing leakage
      const dummy = Buffer.alloc(Math.max(1, bufB.length));
      if (bufB.length > 0) crypto.timingSafeEqual(dummy, bufB);
      return false;
    }
    return crypto.timingSafeEqual(bufA, bufB);
  }

  function decodeDevJwtPart<T>(part: string): T | null {
    try {
      const json = Buffer.from(part, 'base64url').toString('utf8');
      return JSON.parse(json) as T;
    } catch {
      return null;
    }
  }

  async function loadDevJwksKeys(issuer: string, forceRefresh = false) {
    if (!forceRefresh && devJwksCache && devJwksCache.issuer === issuer && devJwksCache.expiresAt > Date.now()) {
      return devJwksCache.keys;
    }
    const res = await fetch(`${issuer}/.well-known/jwks.json`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`JWKS_${res.status}`);
    const payload = (await res.json()) as { keys?: Array<JsonWebKey & { kid?: string; alg?: string }> };
    const keys = Array.isArray(payload.keys) ? payload.keys : [];
    devJwksCache = { issuer, keys, expiresAt: Date.now() + 5 * 60_000 };
    return keys;
  }

  async function verifyDevJwtAgainstJwks(token: string, issuer: string): Promise<{
    valid: boolean;
    claims?: Record<string, unknown>;
    jwksUnavailable?: boolean;
  }> {
    const parts = token.split('.');
    if (parts.length !== 3) return { valid: false };
    const header = decodeDevJwtPart<{ alg?: string; kid?: string }>(parts[0]);
    const payload = decodeDevJwtPart<Record<string, unknown>>(parts[1]);
    if (!header || !payload) return { valid: false };
    const alg = header.alg || '';
    if (alg !== 'ES256' && alg !== 'RS256') return { valid: false };

    const tokenIss = typeof payload.iss === 'string' ? payload.iss.trim().replace(/\/+$/, '') : '';
    if (!tokenIss || tokenIss !== issuer) return { valid: false };

    const nowSec = Math.floor(Date.now() / 1000);
    const exp = Number(payload.exp);
    if (!Number.isFinite(exp) || exp <= nowSec - 30) return { valid: false };
    if (payload.nbf !== undefined && Number(payload.nbf) > nowSec + 30) return { valid: false };
    if (typeof payload.sub !== 'string' || !payload.sub.trim()) return { valid: false };

    let keys: Array<JsonWebKey & { kid?: string; alg?: string }>;
    try {
      keys = await loadDevJwksKeys(issuer, false);
    } catch {
      return { valid: false, jwksUnavailable: true };
    }

    if (header.kid && !keys.some((k) => k.kid === header.kid)) {
      try {
        keys = await loadDevJwksKeys(issuer, true);
      } catch {
        // ignore
      }
    }

    const candidates = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
    const pool = candidates.length > 0 ? candidates : keys;
    const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const sigBytes = new Uint8Array(Buffer.from(parts[2], 'base64url'));
    const subtle = crypto.webcrypto.subtle;

    for (const jwk of pool) {
      try {
        if (alg === 'ES256' && jwk.kty === 'EC') {
          const key = await subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
          if (await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sigBytes, signingInput)) {
            return { valid: true, claims: payload };
          }
        } else if (alg === 'RS256' && jwk.kty === 'RSA') {
          const key = await subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
          if (await subtle.verify('RSASSA-PKCS1-v1_5', key, sigBytes, signingInput)) {
            return { valid: true, claims: payload };
          }
        }
      } catch {
        // try next key
      }
    }
    return { valid: false };
  }

  function extractDevIdentity(claims: Record<string, unknown>): DevVerifiedIdentity | null {
    const sub = typeof claims.sub === 'string' ? claims.sub.trim() : '';
    if (!sub) return null;
    const legacy =
      (typeof claims.legacy_auth0_sub === 'string' && claims.legacy_auth0_sub.trim()) ||
      (typeof claims.legacyAuth0Sub === 'string' && claims.legacyAuth0Sub.trim()) ||
      null;
    const email =
      typeof claims.email === 'string' && claims.email.includes('@')
        ? claims.email.trim().toLowerCase()
        : null;
    const vzMail =
      typeof claims.vz_mail === 'string' && claims.vz_mail.includes('@')
        ? claims.vz_mail.trim().toLowerCase()
        : null;
    const name =
      (typeof claims.name === 'string' && claims.name.trim()) ||
      (typeof claims.preferred_username === 'string' && claims.preferred_username.trim()) ||
      null;
    return {
      sub,
      legacyAuth0Sub: legacy && legacy !== sub ? legacy : null,
      email,
      vzMail,
      name,
    };
  }

  async function resolveVerifiedIdentity(req: Request): Promise<DevVerifiedIdentity | null> {
    const authHeader = String(req.headers.authorization || '');
    if (!authHeader.toLowerCase().startsWith('bearer ')) return null;
    const token = authHeader.slice(7).trim();
    if (!token) return null;

    const issuer = resolveDevAccountsIssuer();
    const cacheKey = crypto.createHash('sha256').update(`${issuer}:v2:${token}`).digest('hex');
    const cached = devAuthCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.identity;
    }

    const fetchUserinfo = async (): Promise<Record<string, unknown> | null> => {
      try {
        const upstream = await fetch(`${issuer}/oauth/userinfo`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        });
        if (!upstream.ok) return null;
        return (await upstream.json()) as Record<string, unknown>;
      } catch {
        return null;
      }
    };

    let identity: DevVerifiedIdentity | null = null;
    if (token.split('.').length === 3) {
      const check = await verifyDevJwtAgainstJwks(token, issuer);
      if (check.valid && check.claims) {
        identity = extractDevIdentity(check.claims);
        if (identity && (!identity.email || !identity.legacyAuth0Sub)) {
          const ui = await fetchUserinfo();
          const enriched = ui ? extractDevIdentity(ui) : null;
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
      } else if (check.jwksUnavailable) {
        const ui = await fetchUserinfo();
        if (ui) identity = extractDevIdentity(ui);
      } else {
        return null;
      }
    } else {
      const ui = await fetchUserinfo();
      if (ui) identity = extractDevIdentity(ui);
    }

    if (identity) {
      if (devAuthCache.size >= 500) {
        const firstKey = devAuthCache.keys().next().value;
        if (firstKey) devAuthCache.delete(firstKey);
      }
      devAuthCache.set(cacheKey, { identity, expiresAt: Date.now() + 120_000 });
    }
    return identity;
  }

  async function resolveAuth0Sub(req: Request): Promise<string | null> {
    const id = await resolveVerifiedIdentity(req);
    return id ? id.sub : null;
  }

  app.post('/api/auth/token', async (req: Request, res: Response) => {
    try {
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      const codeVerifier =
        typeof req.body?.code_verifier === 'string' ? req.body.code_verifier.trim() : '';
      const redirectUri =
        typeof req.body?.redirect_uri === 'string' ? req.body.redirect_uri.trim() : '';
      const clientId =
        (typeof req.body?.client_id === 'string' && req.body.client_id.trim()) ||
        process.env.VZ_OIDC_CLIENT_ID ||
        'vzfiles';

      if (!code || !codeVerifier || !redirectUri) {
        res.status(400).json({ error: 'code, code_verifier, and redirect_uri are required' });
        return;
      }

      const issuer = resolveDevAccountsIssuer();
      const tokenRes = await fetch(`${issuer}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }),
      });
      const tokenPayload = (await tokenRes.json().catch(() => ({}))) as {
        access_token?: string;
        id_token?: string;
        expires_in?: number;
        token_type?: string;
        scope?: string;
        error?: string;
      };
      if (!tokenRes.ok || !tokenPayload.access_token) {
        res.status(tokenRes.status >= 400 ? tokenRes.status : 400).json({
          error: tokenPayload.error || 'token_exchange_failed',
        });
        return;
      }

      let user: Record<string, unknown> | null = null;
      try {
        const uiRes = await fetch(`${issuer}/oauth/userinfo`, {
          headers: { Authorization: `Bearer ${tokenPayload.access_token}`, Accept: 'application/json' },
        });
        if (uiRes.ok) {
          user = (await uiRes.json().catch(() => null)) as Record<string, unknown> | null;
        }
      } catch {
        // ignore transient userinfo failure
      }

      res.json({
        access_token: tokenPayload.access_token,
        id_token: tokenPayload.id_token || null,
        token_type: tokenPayload.token_type || 'Bearer',
        expires_in: Number(tokenPayload.expires_in) || 3600,
        scope: tokenPayload.scope || 'openid profile email',
        user,
      });
    } catch {
      res.status(502).json({ error: 'auth_upstream_unavailable' });
    }
  });

  app.get('/api/vault', async (req: Request, res: Response) => {
    try {
      const identity = await resolveVerifiedIdentity(req);
      if (!identity) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const primary = devVaultStore.get(identity.sub);
      if (primary) {
        res.json({
          synced: true,
          backend: 'dev-memory',
          profiles: primary.profiles,
          activeProfileId: primary.activeProfileId,
          updatedAt: primary.updatedAt,
          migratedFromLegacy: false,
        });
        return;
      }

      // Dual-identity lookup via legacy_auth0_sub or email
      let legacyMatch: DevVaultRecord | undefined;
      if (identity.legacyAuth0Sub) {
        legacyMatch = devVaultStore.get(identity.legacyAuth0Sub);
      }
      if (!legacyMatch && (identity.email || identity.vzMail)) {
        for (const rec of devVaultStore.values()) {
          if (
            rec.userEmail &&
            (rec.userEmail === identity.email || rec.userEmail === identity.vzMail)
          ) {
            legacyMatch = rec;
            break;
          }
        }
      }

      res.json({
        synced: true,
        backend: 'dev-memory',
        profiles: legacyMatch?.profiles ?? [],
        activeProfileId: legacyMatch?.activeProfileId ?? null,
        updatedAt: legacyMatch?.updatedAt ?? null,
        migratedFromLegacy: Boolean(legacyMatch),
      });
    } catch {
      res.status(502).json({ error: 'Failed to verify Akun VZ session' });
    }
  });

  app.put('/api/vault', async (req: Request, res: Response) => {
    try {
      const identity = await resolveVerifiedIdentity(req);
      if (!identity) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const profiles = Array.isArray(req.body?.profiles) ? req.body.profiles.slice(0, 50) : [];
      const activeProfileId =
        typeof req.body?.activeProfileId === 'string' ? req.body.activeProfileId : null;
      const updatedAt = new Date().toISOString();
      devVaultStore.set(identity.sub, {
        sub: identity.sub,
        legacyAuth0Sub: identity.legacyAuth0Sub,
        userEmail: identity.email || identity.vzMail || null,
        profiles,
        activeProfileId,
        updatedAt,
      });
      res.json({ synced: true, backend: 'dev-memory', updatedAt });
    } catch {
      res.status(502).json({ error: 'Failed to sync vault' });
    }
  });

  const MAX_VAULT_FOLDERS_PER_PROFILE = 256;
  const VAULT_PROFILE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;
  const devVaultFoldersStore = new Map<string, Record<string, string[]>>();

  function sanitizeDevFolderPath(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    const cleaned = raw
      .replace(/\\/g, '/')
      .replace(/[\x00-\x1f\x7f]/g, '')
      .trim()
      .replace(/^\/+|\/+$/g, '')
      .replace(/\/{2,}/g, '/');
    if (!cleaned || cleaned.length > 255) return '';
    const segments = cleaned.split('/').map((seg) => seg.trim());
    if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return '';
    return segments.join('/');
  }

  app.get('/api/vault-folders', async (req: Request, res: Response) => {
    try {
      const sub = await resolveAuth0Sub(req);
      if (!sub) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const rawPid = typeof req.query.profileId === 'string' ? req.query.profileId.trim() : '';
      const pid = VAULT_PROFILE_ID_PATTERN.test(rawPid) ? rawPid : '';
      const allMap = devVaultFoldersStore.get(sub) || {};
      const foldersByProfile = pid ? { [pid]: allMap[pid] || [] } : allMap;
      res.json({
        synced: true,
        backend: 'dev-memory',
        foldersByProfile,
        maxPerProfile: MAX_VAULT_FOLDERS_PER_PROFILE,
      });
    } catch {
      res.status(502).json({ error: 'Failed to load vault folders' });
    }
  });

  app.post('/api/vault-folders', async (req: Request, res: Response) => {
    try {
      const sub = await resolveAuth0Sub(req);
      if (!sub) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const rawPid = typeof req.body?.profileId === 'string' ? req.body.profileId.trim() : '';
      if (!VAULT_PROFILE_ID_PATTERN.test(rawPid)) {
        res.status(400).json({ error: 'Valid profileId is required' });
        return;
      }
      const rawList: unknown[] = Array.isArray(req.body?.paths)
        ? req.body.paths
        : req.body?.path !== undefined
          ? [req.body.path]
          : [];
      const cleanPaths = Array.from(
        new Set(rawList.map(sanitizeDevFolderPath).filter(Boolean))
      ).slice(0, MAX_VAULT_FOLDERS_PER_PROFILE);

      if (cleanPaths.length === 0) {
        res.status(400).json({ error: 'At least one valid folder path is required' });
        return;
      }

      const allMap = { ...(devVaultFoldersStore.get(sub) || {}) };
      const merged = Array.from(new Set([...(allMap[rawPid] || []), ...cleanPaths]))
        .sort((a, b) => a.localeCompare(b))
        .slice(0, MAX_VAULT_FOLDERS_PER_PROFILE);
      allMap[rawPid] = merged;
      devVaultFoldersStore.set(sub, allMap);

      res.json({
        synced: true,
        backend: 'dev-memory',
        profileId: rawPid,
        folders: merged,
        updatedAt: new Date().toISOString(),
      });
    } catch {
      res.status(502).json({ error: 'Failed to save vault folder' });
    }
  });

  app.delete('/api/vault-folders', async (req: Request, res: Response) => {
    try {
      const sub = await resolveAuth0Sub(req);
      if (!sub) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const rawPid = typeof req.query.profileId === 'string' ? req.query.profileId.trim() : '';
      const folderPath = sanitizeDevFolderPath(req.query.path);
      const clearAll = req.query.all === '1' || req.query.all === 'true';

      if (!VAULT_PROFILE_ID_PATTERN.test(rawPid) || (!clearAll && !folderPath)) {
        res.status(400).json({ error: 'Valid profileId and path (or all=1) are required' });
        return;
      }

      const allMap = { ...(devVaultFoldersStore.get(sub) || {}) };
      const current = allMap[rawPid] || [];
      const next = clearAll
        ? []
        : current.filter((p) => p !== folderPath && !p.startsWith(`${folderPath}/`));
      allMap[rawPid] = next;
      devVaultFoldersStore.set(sub, allMap);

      res.json({
        synced: true,
        backend: 'dev-memory',
        profileId: rawPid,
        folders: next,
        updatedAt: new Date().toISOString(),
      });
    } catch {
      res.status(502).json({ error: 'Failed to delete vault folder' });
    }
  });

  interface DevHistoryItem {
    hash: string;
    name: string;
    size: number;
    url: string;
    sourceType: 'file' | 'remote';
    isAnonymous: boolean;
    profileId: string | null;
    profileLabel: string;
    path?: string;
    createdAt: string;
    deletedAt?: string | null;
  }

  const MAX_HISTORY_ITEMS = 1024;
  const RECYCLE_BIN_RETENTION_DAYS = 14;
  const RECYCLE_BIN_RETENTION_MS = RECYCLE_BIN_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const HISTORY_HASH_PATTERN = /^[a-zA-Z0-9_-]{2,128}$/;
  const devHistoryStore = new Map<
    string,
    { items: DevHistoryItem[]; trash: DevHistoryItem[]; updatedAt: string }
  >();

  function isDevTrashExpired(deletedAt: string | null | undefined): boolean {
    if (!deletedAt) return false;
    const ms = Date.parse(deletedAt);
    if (!Number.isFinite(ms)) return true;
    return Date.now() - ms >= RECYCLE_BIN_RETENTION_MS;
  }

  function sanitizeDevHistoryItem(raw: unknown): DevHistoryItem | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    const hash = typeof obj.hash === 'string' ? obj.hash.trim() : '';
    if (!HISTORY_HASH_PATTERN.test(hash)) return null;

    const fallbackUrl = `https://vikingfile.com/f/${encodeURIComponent(hash)}`;
    let safeUrl = fallbackUrl;
    if (typeof obj.url === 'string') {
      try {
        const parsed = new URL(obj.url.trim());
        if (parsed.protocol === 'https:') {
          safeUrl = parsed.toString().slice(0, 500);
        }
      } catch {
        safeUrl = fallbackUrl;
      }
    }

    const rawDate = typeof obj.createdAt === 'string' ? Date.parse(obj.createdAt) : NaN;
    const createdAt = Number.isFinite(rawDate)
      ? new Date(rawDate).toISOString()
      : new Date().toISOString();

    const rawDeletedAt = typeof obj.deletedAt === 'string' ? Date.parse(obj.deletedAt) : NaN;
    const deletedAt = Number.isFinite(rawDeletedAt) ? new Date(rawDeletedAt).toISOString() : null;

    const profileId =
      typeof obj.profileId === 'string' && obj.profileId.trim()
        ? obj.profileId.trim().slice(0, 80)
        : null;
    const isAnonymous =
      typeof obj.isAnonymous === 'boolean' ? obj.isAnonymous : profileId === null;
    const rawSize = Number(obj.size);

    return {
      hash,
      name: (typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : hash).slice(0, 255),
      size: Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 0,
      url: safeUrl,
      sourceType: obj.sourceType === 'remote' ? 'remote' : 'file',
      isAnonymous,
      profileId: isAnonymous ? null : profileId,
      profileLabel:
        typeof obj.profileLabel === 'string' ? obj.profileLabel.trim().slice(0, 120) : '',
      path:
        typeof obj.path === 'string' && obj.path.trim()
          ? obj.path.trim().slice(0, 255)
          : undefined,
      createdAt,
      deletedAt,
    };
  }

  function getDevBuckets(sub: string): { items: DevHistoryItem[]; trash: DevHistoryItem[]; updatedAt: string | null } {
    const existing = devHistoryStore.get(sub);
    if (!existing) return { items: [], trash: [], updatedAt: null };
    const cleanTrash = existing.trash.filter((item) => !isDevTrashExpired(item.deletedAt));
    if (cleanTrash.length !== existing.trash.length) {
      devHistoryStore.set(sub, { ...existing, trash: cleanTrash });
    }
    return { items: existing.items, trash: cleanTrash, updatedAt: existing.updatedAt };
  }

  app.get('/api/history', async (req: Request, res: Response) => {
    try {
      const sub = await resolveAuth0Sub(req);
      if (!sub) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const buckets = getDevBuckets(sub);
      res.json({
        synced: true,
        backend: 'dev-memory',
        items: buckets.items,
        trash: buckets.trash,
        maxItems: MAX_HISTORY_ITEMS,
        retentionDays: RECYCLE_BIN_RETENTION_DAYS,
        updatedAt: buckets.updatedAt,
      });
    } catch {
      res.status(502).json({ error: 'Failed to load transfer history' });
    }
  });

  app.post('/api/history', async (req: Request, res: Response) => {
    try {
      const sub = await resolveAuth0Sub(req);
      if (!sub) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const rawActive: unknown[] = Array.isArray(req.body?.items)
        ? req.body.items
        : req.body?.item
          ? [req.body.item]
          : [];
      const rawTrash: unknown[] = Array.isArray(req.body?.trashItems) ? req.body.trashItems : [];

      const sanitizedActive = rawActive
        .map(sanitizeDevHistoryItem)
        .filter((x: DevHistoryItem | null): x is DevHistoryItem => x !== null)
        .map((x) => ({ ...x, deletedAt: null }))
        .slice(0, MAX_HISTORY_ITEMS);

      const sanitizedTrash = rawTrash
        .map(sanitizeDevHistoryItem)
        .filter(
          (x: DevHistoryItem | null): x is DevHistoryItem =>
            x !== null && Boolean(x.deletedAt) && !isDevTrashExpired(x.deletedAt)
        )
        .slice(0, MAX_HISTORY_ITEMS);

      if (sanitizedActive.length === 0 && sanitizedTrash.length === 0) {
        res.status(400).json({ error: 'At least one valid history item is required' });
        return;
      }

      const current = getDevBuckets(sub);
      const activeMap = new Map<string, DevHistoryItem>();
      const trashMap = new Map<string, DevHistoryItem>();
      for (const item of current.items) activeMap.set(item.hash, item);
      for (const item of current.trash) trashMap.set(item.hash, item);

      for (const item of sanitizedActive) {
        trashMap.delete(item.hash);
        const prev = activeMap.get(item.hash);
        if (!prev || item.createdAt >= prev.createdAt) {
          activeMap.set(item.hash, { ...item, deletedAt: null });
        }
      }
      for (const item of sanitizedTrash) {
        if (!activeMap.has(item.hash) && !trashMap.has(item.hash)) {
          trashMap.set(item.hash, item);
        }
      }

      const items = Array.from(activeMap.values())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_HISTORY_ITEMS);
      const trash = Array.from(trashMap.values())
        .sort((a, b) => (b.deletedAt || '').localeCompare(a.deletedAt || ''))
        .slice(0, MAX_HISTORY_ITEMS);
      const updatedAt = new Date().toISOString();
      devHistoryStore.set(sub, { items, trash, updatedAt });
      res.json({ synced: true, backend: 'dev-memory', items, trash, updatedAt });
    } catch {
      res.status(502).json({ error: 'Failed to save transfer history' });
    }
  });

  app.patch('/api/history', async (req: Request, res: Response) => {
    try {
      const sub = await resolveAuth0Sub(req);
      if (!sub) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const action =
        req.body?.action === 'restore-all'
          ? 'restore-all'
          : req.body?.action === 'restore'
            ? 'restore'
            : '';
      const targetHash = typeof req.body?.hash === 'string' ? req.body.hash.trim() : '';

      if (!action || (action === 'restore' && !HISTORY_HASH_PATTERN.test(targetHash))) {
        res.status(400).json({ error: 'Valid restore action and hash are required' });
        return;
      }

      const current = getDevBuckets(sub);
      let nextItems = [...current.items];
      let nextTrash = [...current.trash];

      if (action === 'restore-all') {
        const restored = nextTrash.map((item) => ({ ...item, deletedAt: null }));
        const merged = new Map<string, DevHistoryItem>();
        for (const item of [...nextItems, ...restored]) merged.set(item.hash, item);
        nextItems = Array.from(merged.values())
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, MAX_HISTORY_ITEMS);
        nextTrash = [];
      } else {
        const found = nextTrash.find((item) => item.hash === targetHash);
        if (found) {
          nextTrash = nextTrash.filter((item) => item.hash !== targetHash);
          nextItems = [
            { ...found, deletedAt: null },
            ...nextItems.filter((item) => item.hash !== targetHash),
          ]
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
            .slice(0, MAX_HISTORY_ITEMS);
        }
      }

      const updatedAt = new Date().toISOString();
      devHistoryStore.set(sub, { items: nextItems, trash: nextTrash, updatedAt });
      res.json({ synced: true, backend: 'dev-memory', items: nextItems, trash: nextTrash, updatedAt });
    } catch {
      res.status(502).json({ error: 'Failed to restore transfer history' });
    }
  });

  app.delete('/api/history', async (req: Request, res: Response) => {
    try {
      const sub = await resolveAuth0Sub(req);
      if (!sub) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      const clearAll = req.query.all === '1' || req.query.all === 'true';
      const permanent = req.query.permanent === '1' || req.query.permanent === 'true';
      const targetHash = typeof req.query.hash === 'string' ? req.query.hash.trim() : '';

      if (!clearAll && !HISTORY_HASH_PATTERN.test(targetHash)) {
        res.status(400).json({ error: 'Specify a valid hash or all=1' });
        return;
      }

      const current = getDevBuckets(sub);
      let nextItems = [...current.items];
      let nextTrash = [...current.trash];
      const updatedAt = new Date().toISOString();

      if (permanent) {
        if (clearAll) {
          nextTrash = [];
        } else {
          nextItems = nextItems.filter((item) => item.hash !== targetHash);
          nextTrash = nextTrash.filter((item) => item.hash !== targetHash);
        }
      } else if (clearAll) {
        const moved = nextItems.map((item) => ({ ...item, deletedAt: updatedAt }));
        const trashMap = new Map<string, DevHistoryItem>();
        for (const item of [...moved, ...nextTrash]) {
          if (!trashMap.has(item.hash)) trashMap.set(item.hash, item);
        }
        nextItems = [];
        nextTrash = Array.from(trashMap.values())
          .sort((a, b) => (b.deletedAt || '').localeCompare(a.deletedAt || ''))
          .slice(0, MAX_HISTORY_ITEMS);
      } else {
        const found = nextItems.find((item) => item.hash === targetHash);
        if (found) {
          nextItems = nextItems.filter((item) => item.hash !== targetHash);
          nextTrash = [
            { ...found, deletedAt: updatedAt },
            ...nextTrash.filter((item) => item.hash !== targetHash),
          ].slice(0, MAX_HISTORY_ITEMS);
        }
      }

      devHistoryStore.set(sub, { items: nextItems, trash: nextTrash, updatedAt });
      res.json({ synced: true, backend: 'dev-memory', items: nextItems, trash: nextTrash, updatedAt });
    } catch {
      res.status(502).json({ error: 'Failed to delete transfer history' });
    }
  });

  function formatDevReadableBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let idx = 0;
    let val = bytes;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx += 1;
    }
    if (idx === 0) return `${Math.round(val)} B`;
    return `${val >= 10 ? Math.round(val) : Number(val.toFixed(1))} ${units[idx]}`;
  }

  // Strictly read-only internal summary endpoint (mirrors functions/internal/v1/user-summary.ts)
  app.get('/internal/v1/user-summary', (req: Request, res: Response) => {
    const expectedSecret = (process.env.INTERNAL_RPC_SECRET || '').trim();
    if (!expectedSecret) {
      res.status(503).json({ ok: false, error: 'INTERNAL_RPC_NOT_CONFIGURED' });
      return;
    }

    const providedSecret = String(req.headers['x-vz-internal-secret'] || '');
    if (!providedSecret || !constantTimeEqualSecret(providedSecret, expectedSecret)) {
      res.status(401).json({ ok: false, error: 'UNAUTHORIZED' });
      return;
    }

    const normalizeHdr = (val: unknown, maxLen = 255): string =>
      typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
    const normalizeEmailHdr = (val: unknown): string => {
      const s = normalizeHdr(val, 255).toLowerCase();
      return s && s.includes('@') ? s : '';
    };

    const userSub = normalizeHdr(req.headers['x-vz-user-sub'], 200);
    const legacySub = normalizeHdr(req.headers['x-vz-legacy-sub'], 200);
    const userEmail = normalizeEmailHdr(req.headers['x-vz-user-email']);
    const vzMail = normalizeEmailHdr(
      req.headers['x-vz-mail'] || req.headers['x-vz-user-vzmail']
    );

    const subCandidates = Array.from(new Set([userSub, legacySub].filter(Boolean)));
    const emailCandidates = Array.from(new Set([userEmail, vzMail].filter(Boolean)));

    if (subCandidates.length === 0 && emailCandidates.length === 0) {
      res.status(400).json({ ok: false, error: 'USER_IDENTITY_REQUIRED' });
      return;
    }

    let lastActivityAt: string | null = null;
    const pickLatest = (candidate: string | null | undefined) => {
      if (!candidate) return;
      const ms = Date.parse(candidate);
      if (!Number.isFinite(ms)) return;
      const iso = new Date(ms).toISOString();
      if (!lastActivityAt || iso > lastActivityAt) {
        lastActivityAt = iso;
      }
    };

    // Read-only scan of devVaultStore
    const seenProfiles = new Set<string>();
    for (const rec of devVaultStore.values()) {
      const matchesSub =
        subCandidates.includes(rec.sub) ||
        (Boolean(rec.legacyAuth0Sub) && subCandidates.includes(rec.legacyAuth0Sub!));
      const matchesEmail =
        Boolean(rec.userEmail) && emailCandidates.includes(rec.userEmail!.toLowerCase());
      if (!matchesSub && !matchesEmail) continue;

      pickLatest(rec.updatedAt);
      for (const entry of rec.profiles) {
        if (!entry || typeof entry !== 'object') continue;
        const obj = entry as Record<string, unknown>;
        const key =
          (typeof obj.id === 'string' && obj.id) ||
          (typeof obj.userHash === 'string' && obj.userHash) ||
          '';
        if (key) seenProfiles.add(key);
      }
    }

    // Read-only scan of devHistoryStore (never mutates store)
    const seenHashes = new Set<string>();
    let activeFileCount = 0;
    let totalBytes = 0;
    for (const candidateSub of subCandidates) {
      const bucket = devHistoryStore.get(candidateSub);
      if (!bucket) continue;
      pickLatest(bucket.updatedAt);
      for (const item of bucket.items) {
        if (!item.hash || item.deletedAt || seenHashes.has(item.hash)) continue;
        seenHashes.add(item.hash);
        activeFileCount += 1;
        totalBytes += Math.max(0, Number(item.size) || 0);
        pickLatest(item.createdAt);
      }
    }

    const vaultProfileCount = seenProfiles.size;
    const itemCount = activeFileCount > 0 ? activeFileCount : vaultProfileCount;
    const hasActivity = activeFileCount > 0 || vaultProfileCount > 0;
    const formattedSize = formatDevReadableBytes(totalBytes);

    const headlineId =
      activeFileCount > 0
        ? `${activeFileCount} berkas sementara aktif`
        : vaultProfileCount > 0
          ? `${vaultProfileCount} profil Brankas aktif`
          : 'Belum ada berkas sementara aktif';

    const headlineEn =
      activeFileCount > 0
        ? `${activeFileCount} active temporary ${activeFileCount === 1 ? 'file' : 'files'}`
        : vaultProfileCount > 0
          ? `${vaultProfileCount} active Vault ${vaultProfileCount === 1 ? 'profile' : 'profiles'}`
          : 'No active temporary files yet';

    const highlights = [
      {
        label: 'Berkas aktif',
        labelId: 'Berkas aktif',
        labelEn: 'Active files',
        value: String(activeFileCount),
      },
      {
        label: 'Ruang terpakai',
        labelId: 'Ruang terpakai',
        labelEn: 'Storage used',
        value: formattedSize,
      },
    ];

    if (vaultProfileCount > 0) {
      highlights.push({
        label: 'Profil Brankas',
        labelId: 'Profil Brankas',
        labelEn: 'Vault profiles',
        value: String(vaultProfileCount),
      });
    }

    res.json({
      ok: true,
      serviceId: 'vzfiles',
      status: 'active',
      hasActivity,
      headline: headlineId,
      summaryId: headlineId,
      summaryEn: headlineEn,
      itemCount,
      lastActivityAt,
      highlights,
    });
  });

  app.get('/api/viking/get-server', async (_req: Request, res: Response) => {
    try {
      const server = await getVikingServer();
      res.json({ server });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to reach VikingFile API',
      });
    }
  });

  app.post('/api/viking/get-upload-url', async (req: Request, res: Response) => {
    try {
      const size = Number(req.body?.size);
      if (!Number.isFinite(size) || size <= 0) {
        res.status(400).json({ error: 'Valid file size in bytes is required' });
        return;
      }
      const params = new URLSearchParams();
      params.set('size', String(Math.floor(size)));
      const result = await postVikingForm('get-upload-url', params);
      res.status(result.status).json(result.data);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to request upload URL',
      });
    }
  });

  app.post('/api/viking/complete-upload', async (req: Request, res: Response) => {
    try {
      const { key, uploadId, parts, name, user = '', path: folderPath, pathPublicShare } = req.body || {};
      if (!key || !uploadId || !Array.isArray(parts) || parts.length === 0 || !name) {
        res.status(400).json({ error: 'key, uploadId, parts, and name are required' });
        return;
      }

      const params = new URLSearchParams();
      params.set('key', String(key));
      params.set('uploadId', String(uploadId));
      params.set('name', String(name));
      params.set('user', String(user));
      if (folderPath) params.set('path', String(folderPath));
      if (pathPublicShare) params.set('pathPublicShare', String(pathPublicShare));

      parts.forEach((part: { PartNumber: number; ETag: string }, index: number) => {
        params.set(`parts[${index}][PartNumber]`, String(part.PartNumber));
        params.set(`parts[${index}][ETag]`, String(part.ETag).replace(/^"|"$/g, ''));
      });

      const result = await postVikingForm('complete-upload', params);
      res.status(result.status).json(result.data);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to complete upload',
      });
    }
  });

  app.post('/api/viking/remote-upload', async (req: Request, res: Response) => {
    try {
      const { link, user = '', name, path: folderPath, pathPublicShare } = req.body || {};
      if (!link || typeof link !== 'string') {
        res.status(400).json({ error: 'Remote link URL is required' });
        return;
      }

      const serverUrl = await getVikingServer();
      const params = new URLSearchParams();
      params.set('link', link.trim());
      params.set('user', String(user));
      if (name) params.set('name', String(name).trim());
      if (folderPath) params.set('path', String(folderPath).trim());
      if (pathPublicShare) params.set('pathPublicShare', String(pathPublicShare).trim());

      const upstream = await fetch(serverUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          Accept: 'application/json',
        },
        body: params.toString(),
      });

      const text = await upstream.text();
      try {
        res.status(upstream.status).json(JSON.parse(text));
      } catch {
        res.status(upstream.status).json({ raw: text, error: text || 'Remote upload failed' });
      }
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Remote upload failed',
      });
    }
  });

  app.post('/api/viking/check-file', async (req: Request, res: Response) => {
    try {
      const { hash } = req.body || {};
      const params = new URLSearchParams();

      if (Array.isArray(hash)) {
        const cleaned = hash.map((h) => String(h).trim()).filter(Boolean).slice(0, 100);
        if (cleaned.length === 0) {
          res.status(400).json({ error: 'At least one hash is required' });
          return;
        }
        cleaned.forEach((h) => params.append('hash[]', h));
      } else if (typeof hash === 'string' && hash.trim()) {
        params.set('hash', hash.trim());
      } else {
        res.status(400).json({ error: 'File hash is required' });
        return;
      }

      const result = await postVikingForm('check-file', params);
      res.status(result.status).json(result.data);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to check file',
      });
    }
  });

  app.post('/api/viking/list-files', async (req: Request, res: Response) => {
    try {
      const { user, page = 1, path: folderPath } = req.body || {};
      if (!user || typeof user !== 'string') {
        res.status(400).json({ error: 'VikingFile user hash is required' });
        return;
      }

      const params = new URLSearchParams();
      params.set('user', user.trim());
      params.set('page', String(Math.max(1, Number(page) || 1)));
      if (folderPath && typeof folderPath === 'string' && folderPath.trim()) {
        params.set('path', folderPath.trim());
      }

      const result = await postVikingForm('list-files', params);
      res.status(result.status).json(result.data);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to list files',
      });
    }
  });

  app.post('/api/viking/list-multi', async (req: Request, res: Response) => {
    try {
      const { user, paths } = req.body || {};
      if (!user || typeof user !== 'string' || !user.trim()) {
        res.status(400).json({ error: 'VikingFile user hash is required' });
        return;
      }

      const rawPaths: unknown[] = Array.isArray(paths) ? paths : [''];
      const normalizedPaths: string[] = [];
      const seenPaths = new Set<string>();
      for (const raw of rawPaths) {
        if (typeof raw !== 'string') continue;
        const clean = raw
          .replace(/\\/g, '/')
          .replace(/[\x00-\x1f\x7f]/g, '')
          .trim()
          .replace(/^\/+|\/+$/g, '')
          .replace(/\/{2,}/g, '/');
        if (clean.split('/').some((seg) => seg === '.' || seg === '..')) continue;
        if (!seenPaths.has(clean)) {
          seenPaths.add(clean);
          normalizedPaths.push(clean);
        }
        if (normalizedPaths.length >= 40) break;
      }
      if (normalizedPaths.length === 0) normalizedPaths.push('');

      const cleanUser = user.trim();
      const countsByPath: Record<string, number> = {};
      const failedPaths: string[] = [];
      const filesByHash = new Map<
        string,
        {
          hash: string;
          name: string;
          size: number;
          downloads: number;
          created: string;
          folderPath: string;
        }
      >();

      const CONCURRENCY = 6;
      for (let i = 0; i < normalizedPaths.length; i += CONCURRENCY) {
        const batch = normalizedPaths.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map(async (targetPath) => {
            try {
              const fetchPage = async (pageNum: number) => {
                const params = new URLSearchParams();
                params.set('user', cleanUser);
                params.set('page', String(pageNum));
                if (targetPath) params.set('path', targetPath);
                const r = await postVikingForm('list-files', params);
                if (r.status < 200 || r.status >= 300) return null;
                return r.data as {
                  currentPage?: number;
                  maxPages?: number;
                  files?: Array<{
                    hash?: string;
                    name?: string;
                    size?: number;
                    downloads?: number;
                    created?: string;
                  }>;
                };
              };

              const first = await fetchPage(1);
              if (!first || !Array.isArray(first.files)) {
                countsByPath[targetPath] = 0;
                return;
              }
              const collected = [...first.files];
              const maxPages = Math.min(3, Math.max(1, Number(first.maxPages) || 1));
              for (let p = 2; p <= maxPages; p++) {
                const next = await fetchPage(p);
                if (next && Array.isArray(next.files)) {
                  collected.push(...next.files);
                }
              }

              let validCount = 0;
              for (const file of collected) {
                const hash = typeof file.hash === 'string' ? file.hash.trim() : '';
                if (!hash) continue;
                validCount += 1;
                if (!filesByHash.has(hash)) {
                  filesByHash.set(hash, {
                    hash,
                    name: typeof file.name === 'string' && file.name ? file.name : hash,
                    size: Number(file.size) || 0,
                    downloads: Number(file.downloads) || 0,
                    created: typeof file.created === 'string' ? file.created : '',
                    folderPath: targetPath,
                  });
                }
              }
              countsByPath[targetPath] = validCount;
            } catch {
              failedPaths.push(targetPath);
            }
          })
        );
      }

      const files = Array.from(filesByHash.values()).sort((a, b) =>
        b.created.localeCompare(a.created)
      );

      res.json({
        files,
        countsByPath,
        scannedPaths: normalizedPaths,
        failedPaths,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to list files across folders',
      });
    }
  });

  app.post('/api/viking/rename-file', async (req: Request, res: Response) => {
    try {
      const { hash, user, filename } = req.body || {};
      if (!hash || !user || !filename) {
        res.status(400).json({ error: 'hash, user, and filename are required' });
        return;
      }

      const params = new URLSearchParams();
      params.set('hash', String(hash).trim());
      params.set('user', String(user).trim());
      params.set('filename', String(filename).trim());

      const result = await postVikingForm('rename-file', params);
      res.status(result.status).json(result.data);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to rename file',
      });
    }
  });

  app.post('/api/viking/delete-file', async (req: Request, res: Response) => {
    try {
      const { hash, user } = req.body || {};
      if (!hash || !user) {
        res.status(400).json({ error: 'hash and user are required' });
        return;
      }

      const params = new URLSearchParams();
      params.set('hash', String(hash).trim());
      params.set('user', String(user).trim());

      const result = await postVikingForm('delete-file', params);
      res.status(result.status).json(result.data);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to delete file',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`VZ Files server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
