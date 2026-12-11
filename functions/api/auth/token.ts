import { fetchAccountsResource, jsonResponse } from '../../lib/auth';
import type { PagesFunction } from '../../types';

function isAllowedRedirectUri(rawUri: string, requestUrl: string): boolean {
  try {
    const parsed = new URL(rawUri);
    const reqOrigin = new URL(requestUrl).origin;
    if (parsed.origin === reqOrigin) return true;
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'files.vz.gay' || parsed.hostname === 'file.vz.gay')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export const onRequestPost: PagesFunction = async (context) => {
  const body = (await context.request.json().catch(() => ({}))) as {
    code?: unknown;
    code_verifier?: unknown;
    redirect_uri?: unknown;
    client_id?: unknown;
  };

  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const codeVerifier = typeof body.code_verifier === 'string' ? body.code_verifier.trim() : '';
  const redirectUri = typeof body.redirect_uri === 'string' ? body.redirect_uri.trim() : '';
  const clientId =
    (typeof body.client_id === 'string' && body.client_id.trim()) ||
    context.env.VZ_OIDC_CLIENT_ID ||
    'vzfiles';

  if (!code || !codeVerifier || !redirectUri) {
    return jsonResponse({ error: 'code, code_verifier, and redirect_uri are required' }, 400);
  }

  if (!isAllowedRedirectUri(redirectUri, context.request.url)) {
    return jsonResponse({ error: 'Invalid redirect_uri' }, 400);
  }

  try {
    const tokenRes = await fetchAccountsResource(context.env, '/oauth/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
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
      error_description?: string;
    };

    if (!tokenRes.ok || !tokenPayload.access_token) {
      return jsonResponse(
        {
          error: tokenPayload.error || 'token_exchange_failed',
          error_description: tokenPayload.error_description || 'Failed to exchange authorization code',
        },
        tokenRes.status >= 400 ? tokenRes.status : 400
      );
    }

    let user: Record<string, unknown> | null = null;
    try {
      const uiRes = await fetchAccountsResource(context.env, '/oauth/userinfo', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${tokenPayload.access_token}`,
          Accept: 'application/json',
        },
      });
      if (uiRes.ok) {
        user = (await uiRes.json().catch(() => null)) as Record<string, unknown> | null;
      }
    } catch {
      // Allow client to fall back to verified ID token claims if userinfo is transiently unavailable
    }

    return jsonResponse({
      access_token: tokenPayload.access_token,
      id_token: tokenPayload.id_token || null,
      token_type: tokenPayload.token_type || 'Bearer',
      expires_in: Number(tokenPayload.expires_in) || 3600,
      scope: tokenPayload.scope || 'openid profile email',
      user,
    });
  } catch {
    return jsonResponse({ error: 'auth_upstream_unavailable' }, 502);
  }
};
