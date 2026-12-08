import type { PagesFunction } from '../../types';

const VIKING_API_BASE = 'https://vikingfile.com/api';

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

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

async function postVikingForm(endpoint: string, params: URLSearchParams): Promise<Response> {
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
    return jsonResponse(JSON.parse(text), upstream.status);
  } catch {
    return jsonResponse({ raw: text, error: text || 'Invalid upstream response' }, upstream.status);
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

export const onRequestGet: PagesFunction = async (context) => {
  const action = String(context.params.action || '');
  if (action === 'get-server') {
    try {
      const server = await getVikingServer();
      return jsonResponse({ server });
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : 'Failed to reach VikingFile API' },
        502
      );
    }
  }
  return jsonResponse({ error: 'Not found' }, 404);
};

export const onRequestPut: PagesFunction = async (context) => {
  const action = String(context.params.action || '');
  if (action !== 'upload-part') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const targetUrl = context.request.headers.get('x-target-url') || '';
    if (!targetUrl || !isAllowedPartUploadUrl(targetUrl)) {
      return jsonResponse({ error: 'Invalid or disallowed VikingFile part URL' }, 400);
    }

    const contentLength = context.request.headers.get('content-length');
    const upstreamHeaders: Record<string, string> = {};
    if (contentLength && /^\d+$/.test(contentLength.trim())) {
      upstreamHeaders['Content-Length'] = contentLength.trim();
    }

    // Zero-buffer streaming relay: forward ReadableStream directly to VikingFile/OVH
    // instead of buffering large upload chunks into Worker RAM via arrayBuffer().
    let upstreamBody: ReadableStream<Uint8Array> | ArrayBuffer | null = context.request.body;
    if (!upstreamBody) {
      const fallbackBuf = await context.request.arrayBuffer();
      upstreamHeaders['Content-Length'] = String(fallbackBuf.byteLength);
      upstreamBody = fallbackBuf;
    }

    const upstream = await fetch(targetUrl, {
      method: 'PUT',
      headers: upstreamHeaders,
      body: upstreamBody,
    });

    const rawEtag = upstream.headers.get('etag') || upstream.headers.get('ETag') || '';
    const etag = rawEtag.replace(/^"|"$/g, '');

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      return jsonResponse(
        { error: errText || `Part upload failed with status ${upstream.status}` },
        upstream.status
      );
    }

    return jsonResponse({ etag });
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'Failed to relay upload part' },
      502
    );
  }
};

export const onRequestPost: PagesFunction = async (context) => {
  const action = String(context.params.action || '');

  try {
    if (action === 'legacy-upload') {
      const filenameHeader = context.request.headers.get('x-file-name') || 'upload.bin';
      const filename = decodeURIComponent(filenameHeader);
      const userHash = context.request.headers.get('x-user-hash') || '';
      const folderPath = context.request.headers.get('x-file-path') || '';
      const contentType = context.request.headers.get('content-type') || 'application/octet-stream';

      const serverUrl = await getVikingServer();
      const buffer = await context.request.arrayBuffer();
      const form = new FormData();
      form.append('file', new Blob([buffer], { type: contentType }), filename);
      form.append('user', userHash);
      if (folderPath) form.append('path', folderPath);

      const upstream = await fetch(serverUrl, { method: 'POST', body: form });
      const text = await upstream.text();
      try {
        return jsonResponse(JSON.parse(text), upstream.status);
      } catch {
        return jsonResponse({ raw: text, error: 'Unexpected upload response' }, upstream.status);
      }
    }

    const body = (await context.request.json().catch(() => ({}))) as Record<string, unknown>;

    if (action === 'get-upload-url') {
      const size = Number(body.size);
      if (!Number.isFinite(size) || size <= 0) {
        return jsonResponse({ error: 'Valid file size in bytes is required' }, 400);
      }
      const params = new URLSearchParams();
      params.set('size', String(Math.floor(size)));
      return postVikingForm('get-upload-url', params);
    }

    if (action === 'complete-upload') {
      const { key, uploadId, parts, name, user = '', path: folderPath, pathPublicShare } = body;
      if (!key || !uploadId || !Array.isArray(parts) || parts.length === 0 || !name) {
        return jsonResponse({ error: 'key, uploadId, parts, and name are required' }, 400);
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

      return postVikingForm('complete-upload', params);
    }

    if (action === 'remote-upload') {
      const { link, user = '', name, path: folderPath, pathPublicShare } = body;
      if (!link || typeof link !== 'string') {
        return jsonResponse({ error: 'Remote link URL is required' }, 400);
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
        return jsonResponse(JSON.parse(text), upstream.status);
      } catch {
        return jsonResponse({ raw: text, error: text || 'Remote upload failed' }, upstream.status);
      }
    }

    if (action === 'check-file') {
      const { hash } = body;
      const params = new URLSearchParams();
      if (Array.isArray(hash)) {
        const cleaned = hash.map((h) => String(h).trim()).filter(Boolean).slice(0, 100);
        if (cleaned.length === 0) {
          return jsonResponse({ error: 'At least one hash is required' }, 400);
        }
        cleaned.forEach((h) => params.append('hash[]', h));
      } else if (typeof hash === 'string' && hash.trim()) {
        params.set('hash', hash.trim());
      } else {
        return jsonResponse({ error: 'File hash is required' }, 400);
      }
      return postVikingForm('check-file', params);
    }

    if (action === 'list-files') {
      const { user, page = 1, path: folderPath } = body;
      if (!user || typeof user !== 'string') {
        return jsonResponse({ error: 'VikingFile user hash is required' }, 400);
      }
      const params = new URLSearchParams();
      params.set('user', user.trim());
      params.set('page', String(Math.max(1, Number(page) || 1)));
      if (folderPath && typeof folderPath === 'string' && folderPath.trim()) {
        params.set('path', folderPath.trim());
      }
      return postVikingForm('list-files', params);
    }

    if (action === 'list-multi') {
      const { user, paths } = body;
      if (!user || typeof user !== 'string' || !user.trim()) {
        return jsonResponse({ error: 'VikingFile user hash is required' }, 400);
      }

      const rawPaths = Array.isArray(paths) ? paths : [''];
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
      if (normalizedPaths.length === 0) {
        normalizedPaths.push('');
      }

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
                const upstream = await fetch(`${VIKING_API_BASE}/list-files`, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                    Accept: 'application/json',
                  },
                  body: params.toString(),
                });
                if (!upstream.ok) return null;
                return (await upstream.json().catch(() => null)) as {
                  currentPage?: number;
                  maxPages?: number;
                  files?: Array<{
                    hash?: string;
                    name?: string;
                    size?: number;
                    downloads?: number;
                    created?: string;
                  }>;
                } | null;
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

      return jsonResponse({
        files,
        countsByPath,
        scannedPaths: normalizedPaths,
        failedPaths,
      });
    }

    if (action === 'rename-file') {
      const { hash, user, filename } = body;
      if (!hash || !user || !filename) {
        return jsonResponse({ error: 'hash, user, and filename are required' }, 400);
      }
      const params = new URLSearchParams();
      params.set('hash', String(hash).trim());
      params.set('user', String(user).trim());
      params.set('filename', String(filename).trim());
      return postVikingForm('rename-file', params);
    }

    if (action === 'delete-file') {
      const { hash, user } = body;
      if (!hash || !user) {
        return jsonResponse({ error: 'hash and user are required' }, 400);
      }
      const params = new URLSearchParams();
      params.set('hash', String(hash).trim());
      params.set('user', String(user).trim());
      return postVikingForm('delete-file', params);
    }

    return jsonResponse({ error: 'Unknown VikingFile action' }, 404);
  } catch (err) {
    return jsonResponse(
      { error: err instanceof Error ? err.message : 'Upstream VikingFile error' },
      502
    );
  }
};
