import { constantTimeEqual, jsonResponse } from '../../lib/auth';
import type { PagesFunction } from '../../types';

/**
 * STRICTLY READ-ONLY Internal RPC Endpoint for Service Binding from vzdashboard (myaccount.vz.gay).
 *
 * Security Guarantees:
 * 1. Verifies X-VZ-Internal-Secret in constant time against env.INTERNAL_RPC_SECRET (fails closed).
 * 2. Executes ONLY parameterized SELECT queries scoped strictly to the caller's user identity headers.
 * 3. NEVER writes, alters, or creates rows/tables in D1, KV, or R2.
 */

interface VaultSummaryRow {
  sub: string;
  profiles_json: string | null;
  updated_at: string | null;
}

interface HistoryAggregateRow {
  active_count: number | null;
  total_bytes: number | null;
  last_created_at: string | null;
}

function normalizeHeader(value: string | null, maxLen = 255): string {
  if (!value) return '';
  return value.trim().slice(0, maxLen);
}

function normalizeEmailHeader(value: string | null): string {
  const s = normalizeHeader(value, 255).toLowerCase();
  return s && s.includes('@') ? s : '';
}

function formatReadableBytes(bytes: number): string {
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

function normalizeIsoTimestamp(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function pickLatestIso(a: string | null | undefined, b: string | null | undefined): string | null {
  const isoA = normalizeIsoTimestamp(a);
  const isoB = normalizeIsoTimestamp(b);
  if (isoA && isoB) return isoA >= isoB ? isoA : isoB;
  return isoA || isoB || null;
}

function countUniqueProfiles(rows: VaultSummaryRow[]): { count: number; lastUpdatedAt: string | null } {
  const seen = new Set<string>();
  let latest: string | null = null;

  for (const row of rows) {
    latest = pickLatestIso(latest, row.updated_at);
    if (!row.profiles_json) continue;
    try {
      const parsed = JSON.parse(row.profiles_json);
      if (!Array.isArray(parsed)) continue;
      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue;
        const obj = entry as Record<string, unknown>;
        const key =
          (typeof obj.id === 'string' && obj.id) ||
          (typeof obj.userHash === 'string' && obj.userHash) ||
          '';
        if (key) seen.add(key);
      }
    } catch {
      // ignore malformed JSON
    }
  }

  return { count: seen.size, lastUpdatedAt: latest };
}

export const onRequestGet: PagesFunction = async (context) => {
  const expectedSecret = (context.env.INTERNAL_RPC_SECRET || '').trim();
  if (!expectedSecret) {
    return jsonResponse({ ok: false, error: 'INTERNAL_RPC_NOT_CONFIGURED' }, 503);
  }

  const providedSecret = context.request.headers.get('X-VZ-Internal-Secret') || '';
  if (!providedSecret || !constantTimeEqual(providedSecret, expectedSecret)) {
    return jsonResponse({ ok: false, error: 'UNAUTHORIZED' }, 401);
  }

  const userSub = normalizeHeader(context.request.headers.get('X-VZ-User-Sub'), 200);
  const legacySub = normalizeHeader(context.request.headers.get('X-VZ-Legacy-Sub'), 200);
  const userEmail = normalizeEmailHeader(context.request.headers.get('X-VZ-User-Email'));
  const vzMail = normalizeEmailHeader(
    context.request.headers.get('X-VZ-Mail') || context.request.headers.get('X-VZ-User-VzMail')
  );

  const subCandidates = Array.from(new Set([userSub, legacySub].filter(Boolean)));
  const emailCandidates = Array.from(new Set([userEmail, vzMail].filter(Boolean)));

  if (subCandidates.length === 0 && emailCandidates.length === 0) {
    return jsonResponse({ ok: false, error: 'USER_IDENTITY_REQUIRED' }, 400);
  }

  const sub0 = subCandidates[0] || '';
  const sub1 = subCandidates[1] || sub0;
  const email0 = emailCandidates[0] || '';
  const email1 = emailCandidates[1] || email0;

  let activeFileCount = 0;
  let totalBytes = 0;
  let vaultProfileCount = 0;
  let lastActivityAt: string | null = null;

  if (context.env.DB) {
    // 1. STRICTLY READ-ONLY SELECT on user_vaults (dual-identity sub / legacy_auth0_sub / email)
    let vaultRows: VaultSummaryRow[] = [];
    try {
      if (sub0 && email0) {
        const res = await context.env.DB.prepare(
          `SELECT sub, profiles_json, updated_at
           FROM user_vaults
           WHERE sub IN (?, ?)
              OR legacy_auth0_sub IN (?, ?)
              OR LOWER(user_email) IN (?, ?)`
        )
          .bind(sub0, sub1, sub0, sub1, email0, email1)
          .all<VaultSummaryRow>();
        vaultRows = res.results || [];
      } else if (sub0) {
        const res = await context.env.DB.prepare(
          `SELECT sub, profiles_json, updated_at
           FROM user_vaults
           WHERE sub IN (?, ?)
              OR legacy_auth0_sub IN (?, ?)`
        )
          .bind(sub0, sub1, sub0, sub1)
          .all<VaultSummaryRow>();
        vaultRows = res.results || [];
      } else if (email0) {
        const res = await context.env.DB.prepare(
          `SELECT sub, profiles_json, updated_at
           FROM user_vaults
           WHERE LOWER(user_email) IN (?, ?)`
        )
          .bind(email0, email1)
          .all<VaultSummaryRow>();
        vaultRows = res.results || [];
      }
    } catch {
      // Fallback for unmigrated user_vaults tables without legacy_auth0_sub / user_email columns
      if (sub0) {
        try {
          const res = await context.env.DB.prepare(
            `SELECT sub, profiles_json, updated_at
             FROM user_vaults
             WHERE sub IN (?, ?)`
          )
            .bind(sub0, sub1)
            .all<VaultSummaryRow>();
          vaultRows = res.results || [];
        } catch {
          vaultRows = [];
        }
      }
    }

    const vaultStats = countUniqueProfiles(vaultRows);
    vaultProfileCount = vaultStats.count;
    lastActivityAt = pickLatestIso(lastActivityAt, vaultStats.lastUpdatedAt);

    // 2. STRICTLY READ-ONLY SELECT on user_transfer_history (active non-deleted files + storage size)
    if (sub0) {
      let histRow: HistoryAggregateRow | null = null;
      try {
        histRow = await context.env.DB.prepare(
          `SELECT COUNT(DISTINCT hash) AS active_count,
                  COALESCE(SUM(size), 0) AS total_bytes,
                  MAX(created_at) AS last_created_at
           FROM user_transfer_history
           WHERE sub IN (?, ?)
             AND deleted_at IS NULL`
        )
          .bind(sub0, sub1)
          .first<HistoryAggregateRow>();
      } catch {
        try {
          histRow = await context.env.DB.prepare(
            `SELECT COUNT(DISTINCT hash) AS active_count,
                    COALESCE(SUM(size), 0) AS total_bytes,
                    MAX(created_at) AS last_created_at
             FROM user_transfer_history
             WHERE sub IN (?, ?)`
          )
            .bind(sub0, sub1)
            .first<HistoryAggregateRow>();
        } catch {
          histRow = null;
        }
      }

      if (histRow) {
        activeFileCount = Math.max(0, Number(histRow.active_count) || 0);
        totalBytes = Math.max(0, Number(histRow.total_bytes) || 0);
        lastActivityAt = pickLatestIso(lastActivityAt, histRow.last_created_at);
      }
    }
  } else if (context.env.PORTAL_KV && subCandidates.length > 0) {
    // STRICTLY READ-ONLY KV fallback
    const seenHashes = new Set<string>();
    const seenProfiles = new Set<string>();

    for (const candidateSub of subCandidates) {
      try {
        const vault = (await context.env.PORTAL_KV.get(`vault:${candidateSub}`, 'json')) as {
          profiles?: Array<{ id?: string; userHash?: string }>;
          updatedAt?: string;
        } | null;
        if (vault) {
          lastActivityAt = pickLatestIso(lastActivityAt, vault.updatedAt);
          if (Array.isArray(vault.profiles)) {
            for (const p of vault.profiles) {
              const key = p?.id || p?.userHash;
              if (key) seenProfiles.add(key);
            }
          }
        }
      } catch {
        // ignore read error
      }

      try {
        const history = (await context.env.PORTAL_KV.get(`history:${candidateSub}`, 'json')) as {
          items?: Array<{ hash?: string; size?: number; createdAt?: string }>;
          updatedAt?: string;
        } | null;
        if (history) {
          lastActivityAt = pickLatestIso(lastActivityAt, history.updatedAt);
          if (Array.isArray(history.items)) {
            for (const item of history.items) {
              if (!item?.hash || seenHashes.has(item.hash)) continue;
              seenHashes.add(item.hash);
              activeFileCount += 1;
              totalBytes += Math.max(0, Number(item.size) || 0);
              lastActivityAt = pickLatestIso(lastActivityAt, item.createdAt);
            }
          }
        }
      } catch {
        // ignore read error
      }
    }

    vaultProfileCount = seenProfiles.size;
  }

  const itemCount = activeFileCount > 0 ? activeFileCount : vaultProfileCount;
  const hasActivity = activeFileCount > 0 || vaultProfileCount > 0;
  const formattedSize = formatReadableBytes(totalBytes);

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

  return jsonResponse({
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
};
