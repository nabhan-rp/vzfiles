import {
  buildIdentityCandidateSubs,
  jsonResponse,
  resolveVerifiedIdentity,
} from '../lib/auth';
import type { D1Database, PagesFunction } from '../types';

const MAX_FOLDERS_PER_PROFILE = 256;
const PROFILE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

interface VaultFolderRow {
  profile_id: string;
  path: string;
}

interface KvVaultFoldersPayload {
  foldersByProfile?: Record<string, string[]>;
  updatedAt?: string;
}

let vaultFoldersTableBootstrapped = false;

async function ensureVaultFoldersTable(db: D1Database): Promise<void> {
  if (vaultFoldersTableBootstrapped) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS user_vault_folders (
        sub TEXT NOT NULL,
        profile_id TEXT NOT NULL,
        path TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (sub, profile_id, path)
      )`
    )
    .run();

  await db
    .prepare(
      `CREATE INDEX IF NOT EXISTS idx_user_vault_folders_sub_profile
       ON user_vault_folders (sub, profile_id, path ASC)`
    )
    .run();

  vaultFoldersTableBootstrapped = true;
}

function sanitizeProfileId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return PROFILE_ID_PATTERN.test(trimmed) ? trimmed : '';
}

function sanitizeFolderPath(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/\\/g, '/')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/');

  if (!cleaned || cleaned.length > 255) return '';
  const segments = cleaned.split('/').map((seg) => seg.trim());
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return '';
  }
  return segments.join('/');
}

async function listD1FoldersByProfile(
  db: D1Database,
  subs: string[],
  profileId?: string
): Promise<Record<string, string[]>> {
  const sub0 = subs[0];
  const sub1 = subs[1] || sub0;

  const result = profileId
    ? await db
        .prepare(
          `SELECT DISTINCT profile_id, path FROM user_vault_folders
           WHERE sub IN (?, ?) AND profile_id = ?
           ORDER BY path ASC
           LIMIT ?`
        )
        .bind(sub0, sub1, profileId, MAX_FOLDERS_PER_PROFILE)
        .all<VaultFolderRow>()
    : await db
        .prepare(
          `SELECT DISTINCT profile_id, path FROM user_vault_folders
           WHERE sub IN (?, ?)
           ORDER BY profile_id ASC, path ASC`
        )
        .bind(sub0, sub1)
        .all<VaultFolderRow>();

  const map: Record<string, string[]> = {};
  for (const row of result.results || []) {
    const cleanPath = sanitizeFolderPath(row.path);
    const cleanPid = sanitizeProfileId(row.profile_id);
    if (!cleanPath || !cleanPid) continue;
    if (!map[cleanPid]) map[cleanPid] = [];
    if (map[cleanPid].length < MAX_FOLDERS_PER_PROFILE && !map[cleanPid].includes(cleanPath)) {
      map[cleanPid].push(cleanPath);
    }
  }
  return map;
}

function normalizeKvFoldersMap(stored: KvVaultFoldersPayload | null): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!stored || !stored.foldersByProfile || typeof stored.foldersByProfile !== 'object') {
    return out;
  }
  for (const [rawPid, rawList] of Object.entries(stored.foldersByProfile)) {
    const pid = sanitizeProfileId(rawPid);
    if (!pid || !Array.isArray(rawList)) continue;
    const unique = Array.from(
      new Set(rawList.map(sanitizeFolderPath).filter(Boolean))
    )
      .sort((a, b) => a.localeCompare(b))
      .slice(0, MAX_FOLDERS_PER_PROFILE);
    if (unique.length > 0) {
      out[pid] = unique;
    }
  }
  return out;
}

export const onRequestGet: PagesFunction = async (context) => {
  const identity = await resolveVerifiedIdentity(context);
  if (!identity) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }
  const subs = buildIdentityCandidateSubs(identity);

  const url = new URL(context.request.url);
  const profileId = sanitizeProfileId(url.searchParams.get('profileId') || '');

  if (context.env.DB) {
    try {
      await ensureVaultFoldersTable(context.env.DB);
      const foldersByProfile = await listD1FoldersByProfile(
        context.env.DB,
        subs,
        profileId || undefined
      );
      return jsonResponse({
        synced: true,
        backend: 'd1',
        foldersByProfile,
        maxPerProfile: MAX_FOLDERS_PER_PROFILE,
      });
    } catch {
      // Fallback to KV
    }
  }

  if (context.env.PORTAL_KV) {
    try {
      for (const candidateSub of subs) {
        const stored = (await context.env.PORTAL_KV.get(
          `vault_folders:${candidateSub}`,
          'json'
        )) as KvVaultFoldersPayload | null;
        if (stored) {
          const allMap = normalizeKvFoldersMap(stored);
          const foldersByProfile = profileId
            ? { [profileId]: allMap[profileId] || [] }
            : allMap;
          return jsonResponse({
            synced: true,
            backend: 'kv',
            foldersByProfile,
            maxPerProfile: MAX_FOLDERS_PER_PROFILE,
          });
        }
      }
      return jsonResponse({
        synced: true,
        backend: 'kv',
        foldersByProfile: {},
        maxPerProfile: MAX_FOLDERS_PER_PROFILE,
      });
    } catch {
      // Fall through
    }
  }

  return jsonResponse({
    synced: false,
    reason: 'no-binding',
    foldersByProfile: {},
    maxPerProfile: MAX_FOLDERS_PER_PROFILE,
  });
};

export const onRequestPost: PagesFunction = async (context) => {
  const identity = await resolveVerifiedIdentity(context);
  if (!identity) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }
  const sub = identity.sub;
  const subs = buildIdentityCandidateSubs(identity);

  const body = (await context.request.json().catch(() => ({}))) as {
    profileId?: unknown;
    path?: unknown;
    paths?: unknown[];
  };

  const profileId = sanitizeProfileId(body.profileId);
  if (!profileId) {
    return jsonResponse({ error: 'Valid profileId is required' }, 400);
  }

  const rawList = Array.isArray(body.paths)
    ? body.paths
    : body.path !== undefined
      ? [body.path]
      : [];
  const cleanPaths = Array.from(new Set(rawList.map(sanitizeFolderPath).filter(Boolean))).slice(
    0,
    MAX_FOLDERS_PER_PROFILE
  );

  if (cleanPaths.length === 0) {
    return jsonResponse({ error: 'At least one valid folder path is required' }, 400);
  }

  const updatedAt = new Date().toISOString();

  if (context.env.DB) {
    try {
      await ensureVaultFoldersTable(context.env.DB);
      for (const folderPath of cleanPaths) {
        await context.env.DB.prepare(
          `INSERT INTO user_vault_folders (sub, profile_id, path, created_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(sub, profile_id, path) DO NOTHING`
        )
          .bind(sub, profileId, folderPath, updatedAt)
          .run();
      }

      await context.env.DB.prepare(
        `DELETE FROM user_vault_folders
         WHERE sub = ? AND profile_id = ?
           AND path NOT IN (
             SELECT path FROM user_vault_folders
             WHERE sub = ? AND profile_id = ?
             ORDER BY created_at DESC, path ASC
             LIMIT ?
           )`
      )
        .bind(sub, profileId, sub, profileId, MAX_FOLDERS_PER_PROFILE)
        .run();

      const map = await listD1FoldersByProfile(context.env.DB, subs, profileId);
      return jsonResponse({
        synced: true,
        backend: 'd1',
        profileId,
        folders: map[profileId] || [],
        updatedAt,
      });
    } catch {
      // Fallback to KV
    }
  }

  if (context.env.PORTAL_KV) {
    try {
      const stored = (await context.env.PORTAL_KV.get(
        `vault_folders:${sub}`,
        'json'
      )) as KvVaultFoldersPayload | null;
      const allMap = normalizeKvFoldersMap(stored);
      const merged = Array.from(new Set([...(allMap[profileId] || []), ...cleanPaths]))
        .sort((a, b) => a.localeCompare(b))
        .slice(0, MAX_FOLDERS_PER_PROFILE);
      allMap[profileId] = merged;

      await context.env.PORTAL_KV.put(
        `vault_folders:${sub}`,
        JSON.stringify({ foldersByProfile: allMap, updatedAt })
      );
      return jsonResponse({
        synced: true,
        backend: 'kv',
        profileId,
        folders: merged,
        updatedAt,
      });
    } catch {
      // Fall through
    }
  }

  return jsonResponse({ synced: false, reason: 'no-binding' });
};

export const onRequestDelete: PagesFunction = async (context) => {
  const identity = await resolveVerifiedIdentity(context);
  if (!identity) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }
  const sub = identity.sub;
  const subs = buildIdentityCandidateSubs(identity);
  const sub0 = subs[0];
  const sub1 = subs[1] || sub0;

  const url = new URL(context.request.url);
  const profileId = sanitizeProfileId(url.searchParams.get('profileId') || '');
  const folderPath = sanitizeFolderPath(url.searchParams.get('path') || '');
  const clearProfile =
    url.searchParams.get('all') === '1' || url.searchParams.get('all') === 'true';

  if (!profileId || (!clearProfile && !folderPath)) {
    return jsonResponse({ error: 'Valid profileId and path (or all=1) are required' }, 400);
  }

  const updatedAt = new Date().toISOString();

  if (context.env.DB) {
    try {
      await ensureVaultFoldersTable(context.env.DB);
      if (clearProfile) {
        await context.env.DB.prepare(
          'DELETE FROM user_vault_folders WHERE sub IN (?, ?) AND profile_id = ?'
        )
          .bind(sub0, sub1, profileId)
          .run();
      } else {
        const prefixLike = `${folderPath}/%`;
        await context.env.DB.prepare(
          `DELETE FROM user_vault_folders
           WHERE sub IN (?, ?) AND profile_id = ? AND (path = ? OR path LIKE ?)`
        )
          .bind(sub0, sub1, profileId, folderPath, prefixLike)
          .run();
      }

      const map = await listD1FoldersByProfile(context.env.DB, subs, profileId);
      return jsonResponse({
        synced: true,
        backend: 'd1',
        profileId,
        folders: map[profileId] || [],
        updatedAt,
      });
    } catch {
      // Fallback to KV
    }
  }

  if (context.env.PORTAL_KV) {
    try {
      const stored = (await context.env.PORTAL_KV.get(
        `vault_folders:${sub}`,
        'json'
      )) as KvVaultFoldersPayload | null;
      const allMap = normalizeKvFoldersMap(stored);
      const current = allMap[profileId] || [];
      const next = clearProfile
        ? []
        : current.filter((p) => p !== folderPath && !p.startsWith(`${folderPath}/`));
      allMap[profileId] = next;

      await context.env.PORTAL_KV.put(
        `vault_folders:${sub}`,
        JSON.stringify({ foldersByProfile: allMap, updatedAt })
      );
      return jsonResponse({
        synced: true,
        backend: 'kv',
        profileId,
        folders: next,
        updatedAt,
      });
    } catch {
      // Fall through
    }
  }

  return jsonResponse({ synced: false, reason: 'no-binding' });
};
