export const DEFAULT_VZ_ACCOUNTS_ISSUER = 'https://accounts.vz.gay';
export const DEFAULT_VZ_OIDC_CLIENT_ID = 'vzfiles';
export const DEFAULT_ACCOUNT_PORTAL_URL = 'https://myaccount.vz.gay';
export const DEFAULT_VZ_OIDC_SCOPE = 'openid profile email';

const VZ_FILES_PRODUCTION_HOSTS = new Set(['files.vz.gay', 'file.vz.gay']);
const PKCE_TXN_STORAGE_KEY = 'vz_oidc_pkce_txn_v1';
const PKCE_TXN_TTL_MS = 10 * 60 * 1000;

export interface VzOidcConfig {
  issuer: string;
  clientId: string;
  redirectUri: string;
  accountPortalUrl: string;
  scope: string;
}

export interface PkceTransaction {
  state: string;
  codeVerifier: string;
  nonce: string;
  redirectUri: string;
  returnTo: string;
  createdAt: number;
}

function normalizeIssuer(raw: string | undefined): string {
  const value = (raw || DEFAULT_VZ_ACCOUNTS_ISSUER).trim();
  if (!value) return DEFAULT_VZ_ACCOUNTS_ISSUER;
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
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
  return DEFAULT_VZ_ACCOUNTS_ISSUER;
}

export function getVzOidcConfig(): VzOidcConfig {
  const issuer = normalizeIssuer(
    import.meta.env.VITE_VZ_ACCOUNTS_ISSUER || import.meta.env.VITE_AUTH0_DOMAIN
  );
  const clientId = (
    import.meta.env.VITE_VZ_OIDC_CLIENT_ID || DEFAULT_VZ_OIDC_CLIENT_ID
  ).trim();
  const accountPortalUrl = (
    import.meta.env.VITE_ACCOUNT_PORTAL_URL || DEFAULT_ACCOUNT_PORTAL_URL
  ).trim();

  let redirectUri = 'https://files.vz.gay/auth/callback';
  if (typeof window !== 'undefined') {
    const hostname = window.location.hostname.toLowerCase();
    // Pin redirectUri to active origin for files.vz.gay / file.vz.gay to keep PKCE state on the same origin
    if (VZ_FILES_PRODUCTION_HOSTS.has(hostname)) {
      redirectUri = `${window.location.origin}/auth/callback`;
    } else {
      redirectUri =
        import.meta.env.VITE_VZ_OIDC_REDIRECT_URI || `${window.location.origin}/auth/callback`;
    }
  } else if (import.meta.env.VITE_VZ_OIDC_REDIRECT_URI) {
    redirectUri = String(import.meta.env.VITE_VZ_OIDC_REDIRECT_URI);
  }

  return {
    issuer,
    clientId,
    redirectUri,
    accountPortalUrl,
    scope: DEFAULT_VZ_OIDC_SCOPE,
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function generateRandomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function generateCodeVerifier(): string {
  // 48 random bytes -> 64 URL-safe characters (within RFC 7636 43..128 bounds)
  return generateRandomBase64Url(48);
}

export async function deriveCodeChallengeS256(codeVerifier: string): Promise<string> {
  const data = new TextEncoder().encode(codeVerifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToBase64Url(new Uint8Array(digest));
}

export function decodeJwtPayload<T = Record<string, unknown>>(jwt: string): T | null {
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return null;
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
    const binary = atob(normalized + pad);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    return null;
  }
}

export function savePkceTransaction(txn: PkceTransaction): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(PKCE_TXN_STORAGE_KEY, JSON.stringify(txn));
  } catch {
    // ignore storage quota errors
  }
}

export function consumePkceTransaction(expectedState: string): PkceTransaction | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(PKCE_TXN_STORAGE_KEY);
    sessionStorage.removeItem(PKCE_TXN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PkceTransaction>;
    if (
      typeof parsed.state !== 'string' ||
      typeof parsed.codeVerifier !== 'string' ||
      typeof parsed.nonce !== 'string' ||
      typeof parsed.redirectUri !== 'string' ||
      typeof parsed.createdAt !== 'number'
    ) {
      return null;
    }
    if (Date.now() - parsed.createdAt > PKCE_TXN_TTL_MS) {
      return null;
    }
    if (parsed.state !== expectedState) {
      return null;
    }
    return {
      state: parsed.state,
      codeVerifier: parsed.codeVerifier,
      nonce: parsed.nonce,
      redirectUri: parsed.redirectUri,
      returnTo:
        typeof parsed.returnTo === 'string' && parsed.returnTo.startsWith('/')
          ? parsed.returnTo
          : '/',
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

export function buildAuthorizeUrl(params: {
  config: VzOidcConfig;
  state: string;
  nonce: string;
  codeChallenge: string;
  uiLocales?: string;
}): string {
  const url = new URL(`${params.config.issuer}/oauth/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.config.clientId);
  url.searchParams.set('redirect_uri', params.config.redirectUri);
  url.searchParams.set('scope', params.config.scope);
  url.searchParams.set('state', params.state);
  url.searchParams.set('nonce', params.nonce);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  if (params.uiLocales) {
    url.searchParams.set('ui_locales', params.uiLocales);
  }
  return url.toString();
}
