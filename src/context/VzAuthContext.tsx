import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  buildAuthorizeUrl,
  consumePkceTransaction,
  decodeJwtPayload,
  deriveCodeChallengeS256,
  generateCodeVerifier,
  generateRandomBase64Url,
  getVzOidcConfig,
  savePkceTransaction,
} from '../lib/vzOidc';

export interface VzAuthUser {
  sub: string;
  name: string;
  email: string;
  vzMail?: string;
  preferredUsername?: string;
  legacyAuth0Sub?: string | null;
}

interface VzAuthLoginOptions {
  uiLocales?: string;
  returnTo?: string;
}

interface VzAuthContextValue {
  isLoading: boolean;
  isAuthenticated: boolean;
  user: VzAuthUser | null;
  error: string | null;
  accountPortalUrl: string;
  loginWithRedirect: (options?: VzAuthLoginOptions) => Promise<void>;
  logout: () => Promise<void>;
  getAccessTokenSilently: () => Promise<string>;
}

const VzAuthContext = createContext<VzAuthContextValue | null>(null);

function normalizeReturnPath(raw: string | undefined): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  if (raw === '/auth/callback' || raw.startsWith('/auth/callback?')) return '/';
  return raw;
}

function buildUserFromClaims(
  userInfo: Record<string, unknown> | null,
  idTokenClaims: Record<string, unknown> | null
): VzAuthUser | null {
  const source = { ...(idTokenClaims || {}), ...(userInfo || {}) };
  const sub = typeof source.sub === 'string' ? source.sub.trim() : '';
  if (!sub) return null;

  const preferredUsername =
    typeof source.preferred_username === 'string' ? source.preferred_username.trim() : undefined;
  const email =
    typeof source.email === 'string' && source.email.trim()
      ? source.email.trim()
      : typeof source.vz_mail === 'string'
        ? source.vz_mail.trim()
        : '';
  const vzMail =
    typeof source.vz_mail === 'string' && source.vz_mail.trim() ? source.vz_mail.trim() : undefined;
  const name =
    (typeof source.name === 'string' && source.name.trim()) ||
    preferredUsername ||
    email ||
    'Anggota VZ';
  const legacyAuth0Sub =
    (typeof source.legacy_auth0_sub === 'string' && source.legacy_auth0_sub.trim()) ||
    (typeof source.legacyAuth0Sub === 'string' && source.legacyAuth0Sub.trim()) ||
    null;

  return {
    sub,
    name,
    email,
    vzMail,
    preferredUsername,
    legacyAuth0Sub,
  };
}

export function VzAuthProvider({ children }: { children: ReactNode }) {
  const config = useMemo(() => getVzOidcConfig(), []);

  // Session Bearer token is held strictly in React memory (never persisted in localStorage/sessionStorage)
  const accessTokenRef = useRef<string | null>(null);
  const expiresAtRef = useRef<number>(0);
  const callbackHandledRef = useRef(false);

  const [isLoading, setIsLoading] = useState(true);
  const [user, setUser] = useState<VzAuthUser | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || callbackHandledRef.current) {
      setIsLoading(false);
      return;
    }
    callbackHandledRef.current = true;

    const url = new URL(window.location.href);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const oauthError = url.searchParams.get('error');

    const cleanBrowserUrl = (targetPath: string) => {
      const safeTarget = normalizeReturnPath(targetPath);
      window.history.replaceState({}, document.title, safeTarget);
      window.dispatchEvent(new PopStateEvent('popstate'));
    };

    if (oauthError && state) {
      consumePkceTransaction(state);
      setError(oauthError);
      cleanBrowserUrl('/');
      setIsLoading(false);
      return;
    }

    if (!code || !state) {
      if (url.pathname === '/auth/callback') {
        cleanBrowserUrl('/');
      }
      setIsLoading(false);
      return;
    }

    const txn = consumePkceTransaction(state);
    if (!txn) {
      setError('invalid_state');
      cleanBrowserUrl('/');
      setIsLoading(false);
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        const res = await fetch('/api/auth/token', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            code,
            code_verifier: txn.codeVerifier,
            redirect_uri: txn.redirectUri,
            client_id: config.clientId,
          }),
        });

        const data = (await res.json().catch(() => ({}))) as {
          access_token?: string;
          id_token?: string | null;
          expires_in?: number;
          user?: Record<string, unknown> | null;
          error?: string;
        };

        if (!res.ok || !data.access_token) {
          throw new Error(data.error || 'token_exchange_failed');
        }

        const idClaims = data.id_token ? decodeJwtPayload<Record<string, unknown>>(data.id_token) : null;
        if (idClaims?.nonce && idClaims.nonce !== txn.nonce) {
          throw new Error('invalid_nonce');
        }

        const resolvedUser = buildUserFromClaims(data.user ?? null, idClaims);
        if (!resolvedUser) {
          throw new Error('missing_user_claims');
        }

        if (!cancelled) {
          accessTokenRef.current = data.access_token;
          const ttlSeconds = Number(data.expires_in) > 0 ? Number(data.expires_in) : 3600;
          expiresAtRef.current = Date.now() + ttlSeconds * 1000;
          setUser(resolvedUser);
          setError(null);
          cleanBrowserUrl(txn.returnTo);
        }
      } catch (err) {
        if (!cancelled) {
          accessTokenRef.current = null;
          expiresAtRef.current = 0;
          setUser(null);
          setError(err instanceof Error ? err.message : 'oidc_callback_failed');
          cleanBrowserUrl(txn.returnTo);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [config.clientId]);

  const loginWithRedirect = useCallback(
    async (options?: VzAuthLoginOptions) => {
      setError(null);
      const codeVerifier = generateCodeVerifier();
      const codeChallenge = await deriveCodeChallengeS256(codeVerifier);
      const state = generateRandomBase64Url(24);
      const nonce = generateRandomBase64Url(24);

      const currentReturnTo =
        options?.returnTo ||
        (typeof window !== 'undefined'
          ? normalizeReturnPath(`${window.location.pathname}${window.location.search}`)
          : '/');

      savePkceTransaction({
        state,
        codeVerifier,
        nonce,
        redirectUri: config.redirectUri,
        returnTo: currentReturnTo,
        createdAt: Date.now(),
      });

      const authorizeUrl = buildAuthorizeUrl({
        config,
        state,
        nonce,
        codeChallenge,
        uiLocales: options?.uiLocales,
      });

      window.location.assign(authorizeUrl);
    },
    [config]
  );

  const logout = useCallback(async () => {
    accessTokenRef.current = null;
    expiresAtRef.current = 0;
    setUser(null);
    setError(null);
  }, []);

  const getAccessTokenSilently = useCallback(async (): Promise<string> => {
    const token = accessTokenRef.current;
    if (!token || Date.now() >= expiresAtRef.current - 10_000) {
      throw new Error('session_expired');
    }
    return token;
  }, []);

  const value = useMemo<VzAuthContextValue>(
    () => ({
      isLoading,
      isAuthenticated: Boolean(user && accessTokenRef.current),
      user,
      error,
      accountPortalUrl: config.accountPortalUrl,
      loginWithRedirect,
      logout,
      getAccessTokenSilently,
    }),
    [
      isLoading,
      user,
      error,
      config.accountPortalUrl,
      loginWithRedirect,
      logout,
      getAccessTokenSilently,
    ]
  );

  return <VzAuthContext.Provider value={value}>{children}</VzAuthContext.Provider>;
}

export function useVzAuth(): VzAuthContextValue {
  const ctx = useContext(VzAuthContext);
  if (!ctx) {
    throw new Error('useVzAuth must be used inside VzAuthProvider');
  }
  return ctx;
}
