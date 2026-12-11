import { useCallback, useEffect, useRef, useState } from 'react';
import { useVzAuth } from '../context/VzAuthContext';
import { normalizeVaultFolderPath } from '../lib/vaultFolderTree';

export type VaultFoldersSyncStatus = 'local' | 'syncing' | 'synced' | 'error';

const FOLDERS_STORAGE_KEY = 'vz_files_vault_folders_by_sub_v1';
const FOCUS_REVALIDATE_MS = 30_000;
const MAX_FOLDERS_PER_PROFILE = 256;

type FoldersBySubMap = Record<string, Record<string, string[]>>;

function normalizeProfileFoldersMap(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string[]> = {};
  for (const [profileId, list] of Object.entries(raw as Record<string, unknown>)) {
    const cleanPid = profileId.trim();
    if (!cleanPid || !Array.isArray(list)) continue;
    const unique = Array.from(
      new Set(
        list
          .map((item) => (typeof item === 'string' ? normalizeVaultFolderPath(item) : ''))
          .filter(Boolean)
      )
    )
      .sort((a, b) => a.localeCompare(b))
      .slice(0, MAX_FOLDERS_PER_PROFILE);
    if (unique.length > 0) {
      out[cleanPid] = unique;
    }
  }
  return out;
}

function readAllCachedFolders(): FoldersBySubMap {
  try {
    const raw = localStorage.getItem(FOLDERS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: FoldersBySubMap = {};
    for (const [sub, map] of Object.entries(parsed)) {
      out[sub] = normalizeProfileFoldersMap(map);
    }
    return out;
  } catch {
    return {};
  }
}

function writeCachedFoldersForSub(sub: string, foldersByProfile: Record<string, string[]>) {
  try {
    const current = readAllCachedFolders();
    current[sub] = normalizeProfileFoldersMap(foldersByProfile);
    localStorage.setItem(FOLDERS_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // ignore storage errors
  }
}

export function useVaultFolders() {
  const { isLoading: authLoading, isAuthenticated, user, getAccessTokenSilently } = useVzAuth();
  const activeSub = isAuthenticated && user?.sub ? user.sub : null;

  const [foldersByProfile, setFoldersByProfile] = useState<Record<string, string[]>>({});
  const [syncStatus, setSyncStatus] = useState<VaultFoldersSyncStatus>('local');

  const syncedSubRef = useRef<string | null>(null);
  const pullInFlightRef = useRef(false);
  const lastRevalidateRef = useRef(0);

  const pullFromCloud = useCallback(
    async (sub: string) => {
      if (pullInFlightRef.current) return;
      pullInFlightRef.current = true;
      try {
        setSyncStatus('syncing');
        const token = await getAccessTokenSilently();
        const res = await fetch('/api/vault-folders', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          setSyncStatus('error');
          return;
        }
        const data = (await res.json()) as {
          synced?: boolean;
          foldersByProfile?: Record<string, string[]>;
        };
        if (!data.synced) {
          setSyncStatus('local');
          return;
        }
        const normalized = normalizeProfileFoldersMap(data.foldersByProfile);
        writeCachedFoldersForSub(sub, normalized);
        setFoldersByProfile(normalized);
        setSyncStatus('synced');
      } catch {
        setSyncStatus('error');
      } finally {
        pullInFlightRef.current = false;
        lastRevalidateRef.current = Date.now();
      }
    },
    [getAccessTokenSilently]
  );

  useEffect(() => {
    if (authLoading) return;
    if (activeSub) {
      if (syncedSubRef.current !== activeSub) {
        syncedSubRef.current = activeSub;
        const cached = readAllCachedFolders()[activeSub] || {};
        setFoldersByProfile(cached);
        void pullFromCloud(activeSub);
      }
    } else {
      syncedSubRef.current = null;
      setFoldersByProfile({});
      setSyncStatus('local');
    }
  }, [authLoading, activeSub, pullFromCloud]);

  useEffect(() => {
    if (typeof window === 'undefined' || !activeSub) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== FOLDERS_STORAGE_KEY) return;
      const updated = readAllCachedFolders()[activeSub] || {};
      setFoldersByProfile(updated);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [activeSub]);

  useEffect(() => {
    if (typeof window === 'undefined' || !activeSub) return;
    const revalidate = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastRevalidateRef.current < FOCUS_REVALIDATE_MS) return;
      lastRevalidateRef.current = now;
      void pullFromCloud(activeSub);
    };
    window.addEventListener('focus', revalidate);
    document.addEventListener('visibilitychange', revalidate);
    return () => {
      window.removeEventListener('focus', revalidate);
      document.removeEventListener('visibilitychange', revalidate);
    };
  }, [activeSub, pullFromCloud]);

  const addFolder = useCallback(
    async (profileId: string, rawPath: string): Promise<string | null> => {
      const cleanPid = profileId.trim();
      const cleanPath = normalizeVaultFolderPath(rawPath);
      if (!activeSub || !cleanPid || !cleanPath) return null;

      setFoldersByProfile((prev) => {
        const existing = prev[cleanPid] || [];
        if (existing.includes(cleanPath)) return prev;
        const nextForProfile = [...existing, cleanPath]
          .sort((a, b) => a.localeCompare(b))
          .slice(0, MAX_FOLDERS_PER_PROFILE);
        const nextMap = { ...prev, [cleanPid]: nextForProfile };
        writeCachedFoldersForSub(activeSub, nextMap);
        return nextMap;
      });

      try {
        setSyncStatus('syncing');
        const token = await getAccessTokenSilently();
        const res = await fetch('/api/vault-folders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ profileId: cleanPid, path: cleanPath }),
        });
        if (!res.ok) {
          setSyncStatus('error');
          return cleanPath;
        }
        const data = (await res.json()) as { synced?: boolean; folders?: string[] };
        if (data.synced && Array.isArray(data.folders)) {
          setFoldersByProfile((prev) => {
            const nextMap = { ...prev, [cleanPid]: data.folders || [] };
            writeCachedFoldersForSub(activeSub, nextMap);
            return nextMap;
          });
          setSyncStatus('synced');
        } else {
          setSyncStatus('local');
        }
      } catch {
        setSyncStatus('error');
      }

      return cleanPath;
    },
    [activeSub, getAccessTokenSilently]
  );

  const removeFolder = useCallback(
    async (profileId: string, rawPath: string): Promise<void> => {
      const cleanPid = profileId.trim();
      const cleanPath = normalizeVaultFolderPath(rawPath);
      if (!activeSub || !cleanPid || !cleanPath) return;

      setFoldersByProfile((prev) => {
        const current = prev[cleanPid] || [];
        const nextForProfile = current.filter(
          (p) => p !== cleanPath && !p.startsWith(`${cleanPath}/`)
        );
        const nextMap = { ...prev, [cleanPid]: nextForProfile };
        writeCachedFoldersForSub(activeSub, nextMap);
        return nextMap;
      });

      try {
        setSyncStatus('syncing');
        const token = await getAccessTokenSilently();
        const res = await fetch(
          `/api/vault-folders?profileId=${encodeURIComponent(cleanPid)}&path=${encodeURIComponent(cleanPath)}`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          }
        );
        if (!res.ok) {
          setSyncStatus('error');
          return;
        }
        const data = (await res.json()) as { synced?: boolean; folders?: string[] };
        if (data.synced && Array.isArray(data.folders)) {
          setFoldersByProfile((prev) => {
            const nextMap = { ...prev, [cleanPid]: data.folders || [] };
            writeCachedFoldersForSub(activeSub, nextMap);
            return nextMap;
          });
          setSyncStatus('synced');
        } else {
          setSyncStatus('local');
        }
      } catch {
        setSyncStatus('error');
      }
    },
    [activeSub, getAccessTokenSilently]
  );

  const clearProfileFolders = useCallback(
    async (profileId: string): Promise<void> => {
      const cleanPid = profileId.trim();
      if (!activeSub || !cleanPid) return;

      setFoldersByProfile((prev) => {
        const nextMap = { ...prev };
        delete nextMap[cleanPid];
        writeCachedFoldersForSub(activeSub, nextMap);
        return nextMap;
      });

      try {
        const token = await getAccessTokenSilently();
        await fetch(
          `/api/vault-folders?profileId=${encodeURIComponent(cleanPid)}&all=1`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          }
        );
      } catch {
        // ignore cleanup error
      }
    },
    [activeSub, getAccessTokenSilently]
  );

  return {
    foldersByProfile,
    foldersSyncStatus: syncStatus,
    addFolder,
    removeFolder,
    clearProfileFolders,
  };
}
