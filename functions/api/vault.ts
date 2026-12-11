import {
  buildIdentityCandidateEmails,
  buildIdentityCandidateSubs,
  jsonResponse,
  resolveVerifiedIdentity,
} from '../lib/auth';
import type { D1Database, PagesFunction } from '../types';

interface VaultRow {
  sub: string;
  legacy_auth0_sub?: string | null;
  user_email?: string | null;
  profiles_json: string;
  active_profile_id: string | null;
  updated_at: string | null;
}

interface TableInfoRow {
  name: string;
}

let vaultTableReady = false;

async function ensureVaultTable(db: D1Database): Promise<void> {
  if (vaultTableReady) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS user_vaults (
        sub TEXT PRIMARY KEY,
        legacy_auth0_sub TEXT DEFAULT NULL,
        user_email TEXT DEFAULT NULL COLLATE NOCASE,
        profiles_json TEXT NOT NULL DEFAULT '[]',
        active_profile_id TEXT DEFAULT NULL,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`
    )
    .run();

  try {
    const info = await db.prepare('PRAGMA table_info(user_vaults)').all<TableInfoRow>();
    const cols = new Set((info.results || []).map((c) => c.name));
    if (!cols.has('legacy_auth0_sub')) {
      await db
        .prepare('ALTER TABLE user_vaults ADD COLUMN legacy_auth0_sub TEXT DEFAULT NULL')
        .run();
    }
    if (!cols.has('user_email')) {
      await db
        .prepare('ALTER TABLE user_vaults ADD COLUMN user_email TEXT DEFAULT NULL')
        .run();
    }
  } catch {
    // Ignore concurrent ALTER race
  }

  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_user_vaults_legacy_sub ON user_vaults (legacy_auth0_sub)'
    )
    .run()
    .catch(() => {});
  await db
    .prepare(
      'CREATE INDEX IF NOT EXISTS idx_user_vaults_user_email ON user_vaults (user_email)'
    )
    .run()
    .catch(() => {});

  vaultTableReady = true;
}

function parseProfilesJson(raw: string | null | undefined): unknown[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function mergeProfileLists(rows: VaultRow[]): {
  profiles: unknown[];
  activeProfileId: string | null;
  updatedAt: string | null;
} {
  const sorted = [...rows].sort((a, b) =>
    String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
  );
  const seenKeys = new Set<string>();
  const merged: unknown[] = [];

  for (const row of sorted) {
    for (const item of parseProfilesJson(row.profiles_json)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === 'string' ? obj.id : '';
      const userHash = typeof obj.userHash === 'string' ? obj.userHash : '';
      const dedupeKey = id || userHash;
      if (dedupeKey && seenKeys.has(dedupeKey)) continue;
      if (dedupeKey) seenKeys.add(dedupeKey);
      merged.push(item);
      if (merged.length >= 50) break;
    }
    if (merged.length >= 50) break;
  }

  const newest = sorted[0];
  return {
    profiles: merged,
    activeProfileId: newest?.active_profile_id ?? null,
    updatedAt: newest?.updated_at ?? null,
  };
}

export const onRequestGet: PagesFunction = async (context) => {
  const identity = await resolveVerifiedIdentity(context);
  if (!identity) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  const candidateSubs = buildIdentityCandidateSubs(identity);
  const candidateEmails = buildIdentityCandidateEmails(identity);

  if (context.env.DB) {
    try {
      await ensureVaultTable(context.env.DB);
      const sub0 = candidateSubs[0];
      const sub1 = candidateSubs[1] || sub0;
      const email0 = candidateEmails[0] || '';
      const email1 = candidateEmails[1] || email0;

      const query = email0
        ? context.env.DB.prepare(
            `SELECT sub, legacy_auth0_sub, user_email, profiles_json, active_profile_id, updated_at
             FROM user_vaults
             WHERE sub IN (?, ?)
                OR legacy_auth0_sub IN (?, ?)
                OR LOWER(user_email) IN (?, ?)`
          ).bind(sub0, sub1, sub0, sub1, email0, email1)
        : context.env.DB.prepare(
            `SELECT sub, legacy_auth0_sub, user_email, profiles_json, active_profile_id, updated_at
             FROM user_vaults
             WHERE sub IN (?, ?)
                OR legacy_auth0_sub IN (?, ?)`
          ).bind(sub0, sub1, sub0, sub1);

      const res = await query.all<VaultRow>();
      const rows = res.results || [];

      // If the user already has a migrated row under their new Akun VZ sub, treat it as authoritative
      const primaryRow = rows.find((r) => r.sub === identity.sub);
      if (primaryRow) {
        return jsonResponse({
          synced: true,
          backend: 'd1',
          profiles: parseProfilesJson(primaryRow.profiles_json),
          activeProfileId: primaryRow.active_profile_id ?? null,
          updatedAt: primaryRow.updated_at ?? null,
          migratedFromLegacy: false,
        });
      }

      // Dual-identity lookup: surface legacy Auth0 / email-matched vault seamlessly
      if (rows.length > 0) {
        const merged = mergeProfileLists(rows);
        return jsonResponse({
          synced: true,
          backend: 'd1',
          profiles: merged.profiles,
          activeProfileId: merged.activeProfileId,
          updatedAt: merged.updatedAt,
          migratedFromLegacy: true,
        });
      }

      return jsonResponse({
        synced: true,
        backend: 'd1',
        profiles: [],
        activeProfileId: null,
        updatedAt: null,
      });
    } catch {
      // Fallback to KV if D1 is unavailable
    }
  }

  if (context.env.PORTAL_KV) {
    try {
      for (const candidateSub of candidateSubs) {
        const stored = (await context.env.PORTAL_KV.get(`vault:${candidateSub}`, 'json')) as {
          profiles?: unknown[];
          activeProfileId?: string | null;
          updatedAt?: string;
        } | null;

        if (stored && (Array.isArray(stored.profiles) || stored.updatedAt)) {
          return jsonResponse({
            synced: true,
            backend: 'kv',
            profiles: Array.isArray(stored.profiles) ? stored.profiles : [],
            activeProfileId: stored.activeProfileId ?? null,
            updatedAt: stored.updatedAt ?? null,
            migratedFromLegacy: candidateSub !== identity.sub,
          });
        }
      }

      return jsonResponse({
        synced: true,
        backend: 'kv',
        profiles: [],
        activeProfileId: null,
        updatedAt: null,
      });
    } catch {
      // Fall through
    }
  }

  return jsonResponse({
    synced: false,
    reason: 'no-binding',
    profiles: [],
    activeProfileId: null,
  });
};

export const onRequestPut: PagesFunction = async (context) => {
  const identity = await resolveVerifiedIdentity(context);
  if (!identity) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  const body = (await context.request.json().catch(() => ({}))) as {
    profiles?: unknown[];
    activeProfileId?: string | null;
  };
  const profiles = Array.isArray(body.profiles) ? body.profiles.slice(0, 50) : [];
  const activeProfileId =
    typeof body.activeProfileId === 'string' ? body.activeProfileId : null;
  const updatedAt = new Date().toISOString();
  const primaryEmail = identity.email || identity.vzMail || null;

  if (context.env.DB) {
    try {
      await ensureVaultTable(context.env.DB);
      await context.env.DB.prepare(
        `INSERT INTO user_vaults (sub, legacy_auth0_sub, user_email, profiles_json, active_profile_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(sub) DO UPDATE SET
           legacy_auth0_sub = COALESCE(excluded.legacy_auth0_sub, user_vaults.legacy_auth0_sub),
           user_email = COALESCE(excluded.user_email, user_vaults.user_email),
           profiles_json = excluded.profiles_json,
           active_profile_id = excluded.active_profile_id,
           updated_at = excluded.updated_at`
      )
        .bind(
          identity.sub,
          identity.legacyAuth0Sub,
          primaryEmail,
          JSON.stringify(profiles),
          activeProfileId,
          updatedAt
        )
        .run();

      return jsonResponse({ synced: true, backend: 'd1', updatedAt });
    } catch {
      // Fallback to KV if D1 table isn't migrated
    }
  }

  if (context.env.PORTAL_KV) {
    try {
      await context.env.PORTAL_KV.put(
        `vault:${identity.sub}`,
        JSON.stringify({
          profiles,
          activeProfileId,
          updatedAt,
          legacyAuth0Sub: identity.legacyAuth0Sub,
          userEmail: primaryEmail,
        })
      );
      return jsonResponse({ synced: true, backend: 'kv', updatedAt });
    } catch {
      // Fall through
    }
  }

  return jsonResponse({
    synced: false,
    reason: 'no-binding',
  });
};
