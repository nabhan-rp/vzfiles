import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  Eye,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { UI_COPY, type Language } from '../data/i18n';
import type { VikingHashProfile } from '../hooks/useSsoVault';
import type { HistoryPageSize, LocalTransferRecord } from '../hooks/useTransferHistory';
import {
  buildVaultFolderTree,
  expandAncestorPaths,
  getParentFolderPath,
  normalizeVaultFolderPath,
  type VaultFolderTreeNode,
} from '../lib/vaultFolderTree';
import {
  buildVikingOfficialUrl,
  buildVzShareUrl,
  deleteVikingFile,
  formatBytes,
  listVikingFiles,
  listVikingFilesMulti,
  renameVikingFile,
  uploadFileToViking,
  type UploadProgressState,
  type VikingListedFile,
} from '../lib/vikingApi';
import { HistoryPaginationBar } from './HistoryPaginationBar';

const ALL_FOLDERS_KEY = '__all__';

interface VaultFileManagerProps {
  lang: Language;
  profile: VikingHashProfile;
  customFolders: string[];
  historyForProfile: LocalTransferRecord[];
  onAddFolder: (profileId: string, rawPath: string) => Promise<string | null>;
  onRemoveFolder: (profileId: string, rawPath: string) => Promise<void>;
  onAddHistory: (item: LocalTransferRecord) => void;
  onInspectHash: (hash: string) => void;
}

export function VaultFileManager({
  lang,
  profile,
  customFolders,
  historyForProfile,
  onAddFolder,
  onRemoveFolder,
  onAddHistory,
  onInspectHash,
}: VaultFileManagerProps) {
  const t = UI_COPY[lang].vault;
  const tf = UI_COPY[lang].vaultManager;
  const tt = UI_COPY[lang].transfer;

  // Strictly scoped folder tree for ONLY this single profile
  const historyPaths = useMemo(
    () => historyForProfile.map((item) => item.path || '').filter(Boolean),
    [historyForProfile]
  );

  const builtTree = useMemo(
    () =>
      buildVaultFolderTree({
        defaultPath: profile.defaultPath,
        customPaths: customFolders,
        historyPaths,
      }),
    [profile.defaultPath, customFolders, historyPaths]
  );

  const [selectedFolder, setSelectedFolder] = useState<string>(ALL_FOLDERS_KEY);
  const [expandedPaths, setExpandedPaths] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    for (const p of builtTree.allFolderPaths) {
      for (const anc of expandAncestorPaths(p)) {
        initial[anc] = true;
      }
    }
    return initial;
  });

  // Auto-expand newly added or discovered folder ancestors
  useEffect(() => {
    if (builtTree.allFolderPaths.length === 0) return;
    setExpandedPaths((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const p of builtTree.allFolderPaths) {
        for (const anc of expandAncestorPaths(p)) {
          if (next[anc] === undefined) {
            next[anc] = true;
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
  }, [builtTree.allFolderPaths]);

  const [files, setFiles] = useState<VikingListedFile[]>([]);
  const [countsByPath, setCountsByPath] = useState<Record<string, number>>({});
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [maxPages, setMaxPages] = useState(1);
  const [allPageSize, setAllPageSize] = useState<HistoryPageSize>(25);
  const [allCurrentPage, setAllCurrentPage] = useState(1);

  const [searchQuery, setSearchQuery] = useState('');
  const [copiedHash, setCopiedHash] = useState<string | null>(null);
  const [renamingHash, setRenamingHash] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirmDeleteHash, setConfirmDeleteHash] = useState<string | null>(null);
  const [busyHash, setBusyHash] = useState<string | null>(null);

  // Create folder controls
  const [createOpen, setCreateOpen] = useState(false);
  const [newFolderParent, setNewFolderParent] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const [folderActionError, setFolderActionError] = useState<string | null>(null);
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState<string | null>(null);

  // Manual path input
  const [manualPathInput, setManualPathInput] = useState('');

  // Inline direct upload into active folder
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadDragging, setUploadDragging] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccessName, setUploadSuccessName] = useState<string | null>(null);

  const fetchAbortRef = useRef<AbortController | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestSeqRef = useRef(0);

  // Cleanup any in-flight requests on unmount (e.g. when switching active hash profile)
  useEffect(() => {
    return () => {
      fetchAbortRef.current?.abort();
      uploadAbortRef.current?.abort();
    };
  }, []);

  const pathsToScanKey = useMemo(
    () => ['', ...builtTree.allFolderPaths].join('\n'),
    [builtTree.allFolderPaths]
  );

  const loadFiles = useCallback(
    async (targetFolder: string, targetPage = 1) => {
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      const reqId = ++requestSeqRef.current;

      setLoadingFiles(true);
      setVaultError(null);
      setConfirmDeleteHash(null);

      try {
        if (targetFolder === ALL_FOLDERS_KEY) {
          const scanPaths = pathsToScanKey ? pathsToScanKey.split('\n') : [''];
          const res = await listVikingFilesMulti(
            {
              userHash: profile.userHash,
              paths: scanPaths,
            },
            controller.signal
          );
          if (reqId !== requestSeqRef.current) return;
          setFiles(Array.isArray(res.files) ? res.files : []);
          setCountsByPath(res.countsByPath || {});
          setPage(1);
          setMaxPages(1);
          setAllCurrentPage(1);
        } else {
          const res = await listVikingFiles(
            {
              userHash: profile.userHash,
              page: targetPage,
              path: targetFolder || undefined,
            },
            controller.signal
          );
          if (reqId !== requestSeqRef.current) return;
          const listed = Array.isArray(res.files)
            ? res.files.map((f) => ({ ...f, folderPath: targetFolder }))
            : [];
          setFiles(listed);
          setCountsByPath((prev) => ({ ...prev, [targetFolder]: listed.length }));
          setPage(res.currentPage || targetPage);
          setMaxPages(res.maxPages || 1);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (reqId !== requestSeqRef.current) return;
        setVaultError(err instanceof Error ? err.message : 'Failed to load files');
        setFiles([]);
      } finally {
        if (reqId === requestSeqRef.current) {
          setLoadingFiles(false);
        }
      }
    },
    [profile.userHash, pathsToScanKey]
  );

  useEffect(() => {
    void loadFiles(selectedFolder, 1);
  }, [selectedFolder, loadFiles]);

  const selectFolder = (folderKey: string) => {
    setSelectedFolder(folderKey);
    setPage(1);
    setAllCurrentPage(1);
    setRenamingHash(null);
    setConfirmDeleteHash(null);
    if (folderKey !== ALL_FOLDERS_KEY && folderKey !== '') {
      setExpandedPaths((prev) => {
        const next = { ...prev };
        for (const anc of expandAncestorPaths(folderKey)) {
          next[anc] = true;
        }
        return next;
      });
    }
  };

  const handleOpenCreateFolder = () => {
    setFolderActionError(null);
    setNewFolderName('');
    setNewFolderParent(selectedFolder === ALL_FOLDERS_KEY ? '' : selectedFolder);
    setCreateOpen((prev) => !prev);
  };

  const handleCreateFolderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFolderActionError(null);
    const combined = newFolderParent
      ? `${newFolderParent}/${newFolderName}`
      : newFolderName;
    const normalized = normalizeVaultFolderPath(combined);
    if (!normalized) {
      setFolderActionError(tf.invalidFolderName);
      return;
    }

    const saved = await onAddFolder(profile.id, normalized);
    if (!saved) {
      setFolderActionError(tf.invalidFolderName);
      return;
    }
    setCreateOpen(false);
    setNewFolderName('');
    selectFolder(saved);
  };

  const handleManualPathSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFolderActionError(null);
    const raw = manualPathInput.trim();
    if (!raw || raw === '/') {
      setManualPathInput('');
      selectFolder('');
      return;
    }
    const normalized = normalizeVaultFolderPath(raw);
    if (!normalized) {
      setFolderActionError(tf.invalidFolderName);
      return;
    }
    await onAddFolder(profile.id, normalized);
    setManualPathInput('');
    selectFolder(normalized);
  };

  const handleConfirmRemoveFolder = async (folderPath: string) => {
    await onRemoveFolder(profile.id, folderPath);
    setConfirmDeleteFolder(null);
    if (
      selectedFolder === folderPath ||
      (selectedFolder !== ALL_FOLDERS_KEY && selectedFolder.startsWith(`${folderPath}/`))
    ) {
      const parent = getParentFolderPath(folderPath);
      selectFolder(parent || ALL_FOLDERS_KEY);
    }
  };

  const effectiveUploadPath =
    selectedFolder === ALL_FOLDERS_KEY ? builtTree.normalizedDefaultPath : selectedFolder;

  const handleDirectUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile || uploadBusy) return;

    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setUploadBusy(true);
    setUploadError(null);
    setUploadSuccessName(null);

    try {
      const res = await uploadFileToViking(
        uploadFile,
        {
          userHash: profile.userHash,
          path: effectiveUploadPath || undefined,
        },
        (state) => setUploadProgress(state),
        controller.signal
      );

      if (effectiveUploadPath) {
        await onAddFolder(profile.id, effectiveUploadPath);
      }

      onAddHistory({
        hash: res.hash,
        name: res.name || uploadFile.name,
        size: res.size || uploadFile.size,
        url: res.url || buildVikingOfficialUrl(res.hash),
        sourceType: 'file',
        isAnonymous: false,
        profileId: profile.id,
        profileLabel: profile.label,
        path: effectiveUploadPath || undefined,
        createdAt: new Date().toISOString(),
      });

      setUploadSuccessName(res.name || uploadFile.name);
      setUploadFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await loadFiles(selectedFolder, 1);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setUploadError(err instanceof Error ? err.message : 'Upload failed');
      }
    } finally {
      uploadAbortRef.current = null;
      setUploadBusy(false);
      setUploadProgress(null);
    }
  };

  const handleRenameSubmit = async (hash: string) => {
    if (!renameValue.trim()) return;
    setBusyHash(hash);
    setVaultError(null);
    try {
      const res = await renameVikingFile({
        hash,
        userHash: profile.userHash,
        filename: renameValue.trim(),
      });
      if (res.error && res.error !== 'success') {
        throw new Error(res.error);
      }
      setRenamingHash(null);
      await loadFiles(selectedFolder, page);
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Rename failed');
    } finally {
      setBusyHash(null);
    }
  };

  const handleDeleteFile = async (hash: string) => {
    setBusyHash(hash);
    setVaultError(null);
    try {
      const res = await deleteVikingFile({
        hash,
        userHash: profile.userHash,
      });
      if (res.error && res.error !== 'success') {
        throw new Error(res.error);
      }
      setConfirmDeleteHash(null);
      await loadFiles(selectedFolder, page);
    } catch (err) {
      setVaultError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusyHash(null);
    }
  };

  const handleCopyShareLink = async (hash: string) => {
    try {
      await navigator.clipboard.writeText(buildVzShareUrl(hash));
      setCopiedHash(hash);
      setTimeout(() => setCopiedHash(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return files;
    return files.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        f.hash.toLowerCase().includes(q) ||
        (f.folderPath || '').toLowerCase().includes(q)
    );
  }, [files, searchQuery]);

  const visibleFiles = useMemo(() => {
    if (selectedFolder !== ALL_FOLDERS_KEY) return filteredFiles;
    if (allPageSize === 'all') return filteredFiles;
    const totalPages = Math.max(1, Math.ceil(filteredFiles.length / allPageSize));
    const safePage = Math.min(allCurrentPage, totalPages);
    const start = (safePage - 1) * allPageSize;
    return filteredFiles.slice(start, start + allPageSize);
  }, [filteredFiles, selectedFolder, allPageSize, allCurrentPage]);

  const directSubfolders = useMemo(() => {
    if (selectedFolder === ALL_FOLDERS_KEY) return [];
    return builtTree.directChildrenByPath[selectedFolder] || [];
  }, [builtTree.directChildrenByPath, selectedFolder]);

  const breadcrumbSegments = useMemo(() => {
    if (selectedFolder === ALL_FOLDERS_KEY || selectedFolder === '') return [];
    const parts = selectedFolder.split('/');
    return parts.map((name, idx) => ({
      name,
      path: parts.slice(0, idx + 1).join('/'),
    }));
  }, [selectedFolder]);

  const totalKnownFilesCount = useMemo(() => {
    if (selectedFolder === ALL_FOLDERS_KEY) return files.length;
    return Object.values(countsByPath).reduce((sum, n) => sum + (Number(n) || 0), 0);
  }, [selectedFolder, files.length, countsByPath]);

  const renderTreeNode = (node: VaultFolderTreeNode) => {
    const isSelected = selectedFolder === node.path;
    const hasChildren = node.children.length > 0;
    const isExpanded = Boolean(expandedPaths[node.path]);
    const directCount = countsByPath[node.path];
    const canRemoveShortcut = node.isCustom && !node.isDefault && !node.isFromHistory;
    const isConfirmingRemove = confirmDeleteFolder === node.path;

    return (
      <div key={node.path}>
        <div
          className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
            isSelected
              ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 font-semibold'
              : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202B]'
          }`}
          style={{ paddingLeft: `${8 + node.depth * 14}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() =>
                setExpandedPaths((prev) => ({ ...prev, [node.path]: !prev[node.path] }))
              }
              aria-label={isExpanded ? 'Collapse' : 'Expand'}
              className="p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0 cursor-pointer"
            >
              {isExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}

          <button
            type="button"
            onClick={() => selectFolder(node.path)}
            className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
          >
            {isSelected ? (
              <FolderOpen className="w-3.5 h-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
            ) : (
              <Folder className="w-3.5 h-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
            )}
            <span className="truncate">{node.name}</span>
            {node.isDefault && (
              <span className="font-mono text-[10px] text-slate-400 dark:text-slate-500 shrink-0">
                · {tf.defaultMarker}
              </span>
            )}
          </button>

          {isConfirmingRemove ? (
            <div className="inline-flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => void handleConfirmRemoveFolder(node.path)}
                className="px-1.5 py-0.5 text-[10px] font-semibold bg-red-600 text-white rounded cursor-pointer"
              >
                {tf.confirmRemoveShort}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteFolder(null)}
                className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label={t.cancelRename}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1 shrink-0">
              {typeof directCount === 'number' && directCount > 0 && (
                <span className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                  {directCount}
                </span>
              )}
              {canRemoveShortcut && (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteFolder(node.path)}
                  aria-label={tf.removeFolderShortcut}
                  title={tf.removeFolderShortcut}
                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-opacity cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>

        {hasChildren && isExpanded && (
          <div className="mt-0.5 space-y-0.5">
            {node.children.map((child) => renderTreeNode(child))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="rounded-2xl bg-white dark:bg-[#13161C] border border-slate-200 dark:border-[#232732] overflow-hidden">
      {/* Top Manager Header */}
      <div className="px-6 py-4 border-b border-slate-200 dark:border-[#232732] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="font-display text-base sm:text-lg font-bold text-slate-900 dark:text-white truncate">
              {t.filesTitle}: {profile.label}
            </h3>
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
              {profile.userHash}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {tf.isolationNote}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {builtTree.normalizedDefaultPath &&
            selectedFolder !== builtTree.normalizedDefaultPath && (
              <button
                type="button"
                onClick={() => selectFolder(builtTree.normalizedDefaultPath)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-[#1D222D] dark:hover:bg-[#262C3B] text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{tf.openDefaultFolder}</span>
              </button>
            )}
          <button
            type="button"
            onClick={() => {
              setUploadError(null);
              setUploadSuccessName(null);
              setUploadOpen((prev) => !prev);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              uploadOpen
                ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                : 'bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 text-white'
            }`}
          >
            <UploadCloud className="w-3.5 h-3.5" />
            <span>{tf.uploadHereBtn}</span>
          </button>
          <button
            type="button"
            onClick={() => void loadFiles(selectedFolder, selectedFolder === ALL_FOLDERS_KEY ? 1 : page)}
            disabled={loadingFiles}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-[#1E232F] dark:hover:bg-[#272D3C] text-slate-900 dark:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
            <span>{t.refreshFiles}</span>
          </button>
        </div>
      </div>

      {/* Two-Pane File Manager Body */}
      <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* Left Sidebar: Isolated Per-Hash Folder Tree */}
        <aside className="border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-[#232732] bg-[#FAFAFA]/70 dark:bg-[#0E1117] p-4 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-display text-xs font-bold text-slate-700 dark:text-slate-200">
                {tf.sidebarTitle}
              </span>
              <button
                type="button"
                onClick={handleOpenCreateFolder}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>{tf.newFolderBtn}</span>
              </button>
            </div>

            {/* Inline Create Folder Form */}
            {createOpen && (
              <form
                onSubmit={(e) => void handleCreateFolderSubmit(e)}
                className="p-3 rounded-xl bg-white dark:bg-[#13161C] border border-slate-200 dark:border-[#262C3A] space-y-2.5"
              >
                <div className="space-y-1">
                  <label
                    htmlFor="vault-new-folder-parent"
                    className="block text-[11px] font-medium text-slate-500 dark:text-slate-400"
                  >
                    {tf.parentFolderLabel}
                  </label>
                  <select
                    id="vault-new-folder-parent"
                    value={newFolderParent}
                    onChange={(e) => setNewFolderParent(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-200 dark:border-[#2A303E] text-slate-900 dark:text-white focus:outline-none focus:border-blue-600"
                  >
                    <option value="">{tf.rootFolderName}</option>
                    {builtTree.allFolderPaths.map((p) => (
                      <option key={p} value={p}>
                        /{p}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="vault-new-folder-name"
                    className="block text-[11px] font-medium text-slate-500 dark:text-slate-400"
                  >
                    {tf.folderNameLabel}
                  </label>
                  <input
                    id="vault-new-folder-name"
                    type="text"
                    required
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    placeholder={tf.folderNamePlaceholder}
                    className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-200 dark:border-[#2A303E] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                  />
                </div>

                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {tf.createFolderHint}
                </p>

                {folderActionError && (
                  <p className="text-[11px] text-red-600 dark:text-red-400">{folderActionError}</p>
                )}

                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCreateOpen(false);
                      setFolderActionError(null);
                    }}
                    className="px-2.5 py-1 text-xs font-medium rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1E232F] cursor-pointer"
                  >
                    {t.cancelRename}
                  </button>
                  <button
                    type="submit"
                    className="px-2.5 py-1 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
                  >
                    {tf.createFolderSubmit}
                  </button>
                </div>
              </form>
            )}

            {/* Primary Views: All Known Folders + Root */}
            <nav aria-label={tf.sidebarTitle} className="space-y-1">
              <button
                type="button"
                onClick={() => selectFolder(ALL_FOLDERS_KEY)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 text-xs rounded-lg transition-colors cursor-pointer ${
                  selectedFolder === ALL_FOLDERS_KEY
                    ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 font-semibold'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202B]'
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <Layers className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{tf.allFoldersLabel}</span>
                </span>
                <span className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                  {totalKnownFilesCount}
                </span>
              </button>

              <button
                type="button"
                onClick={() => selectFolder('')}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 text-xs rounded-lg transition-colors cursor-pointer ${
                  selectedFolder === ''
                    ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 font-semibold'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1B202B]'
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <HardDrive className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{tf.rootFolderName}</span>
                </span>
                {typeof countsByPath[''] === 'number' && countsByPath[''] > 0 && (
                  <span className="font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">
                    {countsByPath['']}
                  </span>
                )}
              </button>

              {/* Hierarchical Nested Folders */}
              {builtTree.roots.length > 0 && (
                <div className="pt-2 mt-2 border-t border-slate-200/80 dark:border-[#1E232D] space-y-0.5">
                  {builtTree.roots.map((node) => renderTreeNode(node))}
                </div>
              )}
            </nav>
          </div>

          {/* Manual Path Open / Register Form */}
          <form
            onSubmit={(e) => void handleManualPathSubmit(e)}
            className="pt-3 border-t border-slate-200 dark:border-[#232732] space-y-1.5"
          >
            <label
              htmlFor="vault-manual-path-input"
              className="block text-[11px] font-medium text-slate-500 dark:text-slate-400"
            >
              {tf.manualPathLabel}
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="vault-manual-path-input"
                type="text"
                value={manualPathInput}
                onChange={(e) => setManualPathInput(e.target.value)}
                placeholder={tf.manualPathPlaceholder}
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono rounded-lg bg-white dark:bg-[#13161C] border border-slate-200 dark:border-[#2A303E] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
              <button
                type="submit"
                className="px-2.5 py-1.5 text-xs font-medium rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {tf.manualPathOpenBtn}
              </button>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
              {tf.manualPathHint}
            </p>
          </form>
        </aside>

        {/* Right Workspace: Breadcrumb, Inline Upload, Subfolders & File Table */}
        <div className="p-5 sm:p-6 space-y-4 min-w-0">
          {/* Breadcrumb + Search Row */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <nav
              aria-label="Breadcrumb"
              className="flex flex-wrap items-center gap-1 text-xs sm:text-sm min-w-0"
            >
              <button
                type="button"
                onClick={() =>
                  selectFolder(selectedFolder === ALL_FOLDERS_KEY ? ALL_FOLDERS_KEY : '')
                }
                className={`font-medium transition-colors cursor-pointer ${
                  selectedFolder === ALL_FOLDERS_KEY || selectedFolder === ''
                    ? 'text-slate-900 dark:text-white font-semibold'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {selectedFolder === ALL_FOLDERS_KEY ? tf.allFoldersLabel : tf.rootFolderName}
              </button>

              {selectedFolder !== ALL_FOLDERS_KEY && (
                <>
                  {breadcrumbSegments.map((seg, idx) => {
                    const isLast = idx === breadcrumbSegments.length - 1;
                    return (
                      <span key={seg.path} className="inline-flex items-center gap-1 min-w-0">
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <button
                          type="button"
                          onClick={() => selectFolder(seg.path)}
                          className={`font-mono text-xs sm:text-sm truncate max-w-[200px] cursor-pointer ${
                            isLast
                              ? 'text-slate-900 dark:text-white font-semibold'
                              : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {seg.name}
                        </button>
                      </span>
                    );
                  })}
                </>
              )}
            </nav>

            <div className="relative w-full md:w-64 shrink-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setAllCurrentPage(1);
                }}
                placeholder={tf.searchPlaceholder}
                aria-label={tf.searchPlaceholder}
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-200 dark:border-[#262C3A] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          {/* Collapsible Inline Upload Panel */}
          {uploadOpen && (
            <form
              onSubmit={(e) => void handleDirectUploadSubmit(e)}
              className="p-4 rounded-xl bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-200 dark:border-[#262C3A] space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {tf.uploadDrawerTitle}
                  </span>
                  <span className="mx-1.5 text-slate-400">·</span>
                  <span className="font-mono text-slate-600 dark:text-slate-300">
                    {effectiveUploadPath ? `/${effectiveUploadPath}` : tf.rootFolderName}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={uploadBusy}
                  onClick={() => setUploadOpen(false)}
                  aria-label={t.cancelRename}
                  className="p-1 text-slate-400 hover:text-slate-800 dark:hover:text-white rounded-md cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                disabled={uploadBusy}
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  setUploadFile(f);
                  setUploadError(null);
                  setUploadSuccessName(null);
                }}
                className="sr-only"
              />

              <div
                role="button"
                tabIndex={0}
                onClick={() => !uploadBusy && fileInputRef.current?.click()}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && !uploadBusy) {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!uploadBusy) setUploadDragging(true);
                }}
                onDragLeave={() => setUploadDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setUploadDragging(false);
                  if (!uploadBusy && e.dataTransfer.files?.[0]) {
                    setUploadFile(e.dataTransfer.files[0]);
                    setUploadError(null);
                    setUploadSuccessName(null);
                  }
                }}
                className={`rounded-lg border border-dashed px-4 py-5 text-center transition-colors cursor-pointer ${
                  uploadDragging
                    ? 'border-blue-600 bg-blue-50/50 dark:border-blue-400 dark:bg-blue-950/20'
                    : 'border-slate-300 dark:border-[#2B3242] bg-white dark:bg-[#13161C] hover:border-blue-500'
                }`}
              >
                {uploadFile ? (
                  <p className="text-xs font-medium text-slate-900 dark:text-white break-all">
                    {uploadFile.name}{' '}
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      ({formatBytes(uploadFile.size)})
                    </span>
                  </p>
                ) : (
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {tf.uploadDropHint}
                  </p>
                )}
              </div>

              {uploadBusy && uploadProgress && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    <span>
                      {uploadProgress.phase === 'uploading'
                        ? `${tt.uploadingStatus} ${uploadProgress.currentPart}/${uploadProgress.totalParts}`
                        : uploadProgress.phase === 'completing'
                          ? tt.completingStatus
                          : tt.preparingStatus}
                    </span>
                    <span>
                      {formatBytes(uploadProgress.loadedBytes)} /{' '}
                      {formatBytes(uploadProgress.totalBytes)} · {uploadProgress.percent}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-[#232732] overflow-hidden">
                    <div
                      className="h-full bg-blue-600 dark:bg-blue-500 transition-all duration-150"
                      style={{ width: `${uploadProgress.percent}%` }}
                    />
                  </div>
                </div>
              )}

              {uploadError && (
                <p className="text-xs text-red-600 dark:text-red-400 flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{uploadError}</span>
                </p>
              )}

              {uploadSuccessName && (
                <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {tf.uploadSuccessPrefix} {uploadSuccessName}
                  </span>
                </p>
              )}

              <div className="flex items-center justify-end gap-2">
                {uploadBusy && (
                  <button
                    type="button"
                    onClick={() => uploadAbortRef.current?.abort()}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-200 hover:bg-slate-300 dark:bg-[#1E232F] dark:hover:bg-[#272D3C] text-slate-800 dark:text-slate-200 cursor-pointer"
                  >
                    {tt.cancelUpload}
                  </button>
                )}
                <button
                  type="submit"
                  disabled={!uploadFile || uploadBusy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed text-white transition-colors cursor-pointer"
                >
                  {uploadBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{tt.startUpload}</span>
                </button>
              </div>
            </form>
          )}

          {vaultError && (
            <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 flex items-start gap-2.5 text-xs sm:text-sm text-red-700 dark:text-red-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{vaultError}</span>
            </div>
          )}

          {/* Direct Subfolder List (shown when browsing Root or a parent folder with subfolders) */}
          {directSubfolders.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {tf.subfoldersHeading} ({directSubfolders.length})
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
                {directSubfolders.map((sub) => {
                  const cnt = countsByPath[sub.path];
                  return (
                    <button
                      key={sub.path}
                      type="button"
                      onClick={() => selectFolder(sub.path)}
                      className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-200 dark:border-[#232732] hover:border-blue-500/60 dark:hover:border-blue-500/50 text-left transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <Folder className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                        <span className="font-mono text-xs font-medium text-slate-900 dark:text-white truncate">
                          {sub.name}
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1 shrink-0 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                        {typeof cnt === 'number' ? cnt : ''}
                        <ChevronRight className="w-3.5 h-3.5" />
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* File Table / Loading / Empty States */}
          {loadingFiles ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{t.loadingFiles}</span>
            </div>
          ) : visibleFiles.length === 0 ? (
            <div className="py-10 text-center space-y-2.5">
              <p className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                {searchQuery.trim()
                  ? tf.noSearchMatch
                  : directSubfolders.length > 0
                    ? tf.noDirectFilesOnlySubfolders
                    : t.emptyFiles}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                {searchQuery.trim()
                  ? tf.noSearchMatchHint
                  : directSubfolders.length > 0
                    ? tf.openSubfolderHint
                    : tf.emptyFolderActionHint}
              </p>
              {!searchQuery.trim() && (
                <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setUploadOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors cursor-pointer"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    <span>{tf.uploadHereBtn}</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#232732] text-xs font-medium text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 pr-4">{t.colName}</th>
                      <th className="py-2.5 px-3 text-right">{t.colSize}</th>
                      <th className="py-2.5 px-3 text-right">{t.colDownloads}</th>
                      <th className="py-2.5 px-3">{t.colCreated}</th>
                      <th className="py-2.5 pl-3 text-right">{t.colActions}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#1E232D]">
                    {visibleFiles.map((file) => {
                      const isRenaming = renamingHash === file.hash;
                      const isConfirmingDelete = confirmDeleteHash === file.hash;
                      const isBusy = busyHash === file.hash;

                      return (
                        <tr
                          key={file.hash}
                          className="hover:bg-slate-50/70 dark:hover:bg-[#181C24] transition-colors"
                        >
                          <td className="py-3 pr-4 max-w-[280px]">
                            {isRenaming ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={renameValue}
                                  onChange={(e) => setRenameValue(e.target.value)}
                                  className="w-full px-2 py-1 text-xs rounded-md bg-white dark:bg-[#0B0D11] border border-blue-500 text-slate-900 dark:text-white focus:outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleRenameSubmit(file.hash)}
                                  className="px-2 py-1 text-xs font-medium bg-blue-600 text-white rounded-md cursor-pointer"
                                >
                                  {t.saveRename}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRenamingHash(null)}
                                  className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                                  aria-label={t.cancelRename}
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <>
                                <p className="font-medium text-slate-900 dark:text-white truncate">
                                  {file.name}
                                </p>
                                <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                                  <span>{file.hash}</span>
                                  {selectedFolder === ALL_FOLDERS_KEY && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <button
                                        type="button"
                                        onClick={() => selectFolder(file.folderPath || '')}
                                        className="hover:text-blue-600 dark:hover:text-blue-400 hover:underline truncate max-w-[180px] cursor-pointer"
                                      >
                                        {file.folderPath || tf.rootFolderName}
                                      </button>
                                    </>
                                  )}
                                </div>
                              </>
                            )}
                          </td>
                          <td className="py-3 px-3 text-right font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                            {formatBytes(file.size)}
                          </td>
                          <td className="py-3 px-3 text-right font-mono text-xs text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                            {file.downloads}
                          </td>
                          <td className="py-3 px-3 font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                            {file.created}
                          </td>
                          <td className="py-3 pl-3 text-right whitespace-nowrap">
                            {isConfirmingDelete ? (
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDeleteFile(file.hash)}
                                  className="px-2.5 py-1 text-xs font-semibold rounded-md bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white transition-colors cursor-pointer"
                                >
                                  {isBusy ? tf.deletingShort : tf.confirmDeleteFileBtn}
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => setConfirmDeleteHash(null)}
                                  className="px-2 py-1 text-xs font-medium rounded-md bg-slate-100 hover:bg-slate-200 dark:bg-[#1D222D] dark:hover:bg-[#262C3B] text-slate-700 dark:text-slate-200 cursor-pointer"
                                >
                                  {t.cancelRename}
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => onInspectHash(file.hash)}
                                  aria-label="Info"
                                  className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1D222D] transition-colors cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyShareLink(file.hash)}
                                  aria-label={tt.copy}
                                  className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1D222D] transition-colors cursor-pointer"
                                >
                                  {copiedHash === file.hash ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <a
                                  href={buildVikingOfficialUrl(file.hash)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label="VikingFile"
                                  className="p-1.5 rounded-md text-slate-500 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-[#1D222D] transition-colors"
                                >
                                  <ArrowUpRight className="w-3.5 h-3.5" />
                                </a>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setConfirmDeleteHash(null);
                                    setRenamingHash(file.hash);
                                    setRenameValue(file.name);
                                  }}
                                  aria-label={t.renameAction}
                                  className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1D222D] transition-colors cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setRenamingHash(null);
                                    setConfirmDeleteHash(file.hash);
                                  }}
                                  aria-label={t.deleteAction}
                                  className="p-1.5 rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-100 dark:hover:bg-[#1D222D] transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {selectedFolder === ALL_FOLDERS_KEY ? (
                <HistoryPaginationBar
                  lang={lang}
                  totalItems={filteredFiles.length}
                  currentPage={allCurrentPage}
                  pageSize={allPageSize}
                  onChangePage={setAllCurrentPage}
                  onChangePageSize={(nextSize) => {
                    setAllPageSize(nextSize);
                    setAllCurrentPage(1);
                  }}
                />
              ) : (
                maxPages > 1 && (
                  <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-[#1E232D] text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono tabular-nums">
                      {t.pageInfo} {page} / {maxPages}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={page <= 1 || loadingFiles}
                        onClick={() => void loadFiles(selectedFolder, page - 1)}
                        className="px-3 py-1.5 rounded-md bg-slate-100 hover:bg-slate-200 dark:bg-[#1D222D] dark:hover:bg-[#262C3B] disabled:opacity-50 text-slate-800 dark:text-slate-200 cursor-pointer"
                      >
                        {t.prevPage}
                      </button>
                      <button
                        type="button"
                        disabled={page >= maxPages || loadingFiles}
                        onClick={() => void loadFiles(selectedFolder, page + 1)}
                        className="px-3 py-1.5 rounded-md bg-slate-100 hover:bg-slate-200 dark:bg-[#1D222D] dark:hover:bg-[#262C3B] disabled:opacity-50 text-slate-800 dark:text-slate-200 cursor-pointer"
                      >
                        {t.nextPage}
                      </button>
                    </div>
                  </div>
                )
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
