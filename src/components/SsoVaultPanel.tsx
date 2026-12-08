import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  HelpCircle,
  KeyRound,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { UI_COPY, type Language } from '../data/i18n';
import type { SsoSession, VaultSyncStatus, VikingHashProfile } from '../hooks/useSsoVault';
import type { LocalTransferRecord } from '../hooks/useTransferHistory';
import { VaultFileManager } from './VaultFileManager';

interface SsoVaultPanelProps {
  lang: Language;
  session: SsoSession | null;
  syncStatus: VaultSyncStatus;
  profiles: VikingHashProfile[];
  activeProfile: VikingHashProfile | null;
  history: LocalTransferRecord[];
  foldersByProfile: Record<string, string[]>;
  onSignIn: () => void | Promise<void>;
  onAddProfile: (input: { label: string; userHash: string; defaultPath?: string }) => void;
  onRemoveProfile: (id: string) => void;
  onSetActiveProfile: (id: string | null) => void;
  onAddFolder: (profileId: string, rawPath: string) => Promise<string | null>;
  onRemoveFolder: (profileId: string, rawPath: string) => Promise<void>;
  onAddHistory: (item: LocalTransferRecord) => void;
  onInspectHash: (hash: string) => void;
}

export function SsoVaultPanel({
  lang,
  session,
  syncStatus,
  profiles,
  activeProfile,
  history,
  foldersByProfile,
  onSignIn,
  onAddProfile,
  onRemoveProfile,
  onSetActiveProfile,
  onAddFolder,
  onRemoveFolder,
  onAddHistory,
  onInspectHash,
}: SsoVaultPanelProps) {
  const t = UI_COPY[lang].vault;

  const [label, setLabel] = useState('');
  const [userHash, setUserHash] = useState('');
  const [defaultPath, setDefaultPath] = useState('vz-files');
  const [guideOpen, setGuideOpen] = useState(() => profiles.length === 0);

  useEffect(() => {
    if (profiles.length === 0) {
      setGuideOpen(true);
    }
  }, [profiles.length]);

  const activeProfileCustomFolders = useMemo(
    () => (activeProfile ? foldersByProfile[activeProfile.id] || [] : []),
    [activeProfile, foldersByProfile]
  );

  const activeProfileHistory = useMemo(() => {
    if (!activeProfile) return [];
    return history.filter(
      (item) => !item.isAnonymous && item.profileId === activeProfile.id && Boolean(item.path)
    );
  }, [activeProfile, history]);

  const handleAddProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim() || !userHash.trim()) return;
    onAddProfile({
      label: label.trim(),
      userHash: userHash.trim(),
      defaultPath: defaultPath.trim() || 'vz-files',
    });
    setLabel('');
    setUserHash('');
  };

  if (!session) {
    return (
      <div id="vault" className="space-y-6">
        <div className="rounded-2xl bg-white dark:bg-[#13161C] border border-slate-200 dark:border-[#232732] p-8 sm:p-10 text-center">
          <div className="w-12 h-12 mx-auto rounded-xl bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h2 className="mt-4 font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
            {t.signedOutTitle}
          </h2>
          <p className="mt-2 max-w-xl mx-auto text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            {t.signedOutDesc}
          </p>
          <button
            type="button"
            onClick={() => void onSignIn()}
            className="mt-6 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 rounded-lg transition-colors cursor-pointer"
          >
            {t.signInCta}
          </button>
        </div>

        <div className="rounded-2xl bg-white dark:bg-[#13161C] border border-slate-200 dark:border-[#232732] p-6 sm:p-8 space-y-5">
          <div>
            <h3 className="font-display text-base sm:text-lg font-bold text-slate-900 dark:text-white">
              {t.guideTitle}
            </h3>
            <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-3xl">
              {t.guideSubtitle}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {t.guideSteps.map((item) => (
              <div
                key={item.step}
                className="p-4 rounded-xl bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-200 dark:border-[#232732] space-y-1.5"
              >
                <div className="flex items-center gap-2">
                  <span className="w-6 h-6 rounded-md bg-blue-600 dark:bg-blue-500 text-white font-mono text-xs font-bold flex items-center justify-center shrink-0">
                    {item.step}
                  </span>
                  <h4 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    {item.title}
                  </h4>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {item.desc}
                </p>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <a
              href="https://vikingfile.com/register"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
            >
              <span>{t.createHashBtn}</span>
              <ArrowUpRight className="w-4 h-4" />
            </a>
            <a
              href="https://vikingfile.com/login"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-slate-800 dark:text-slate-100 bg-slate-100 hover:bg-slate-200 dark:bg-[#1E232F] dark:hover:bg-[#272D3C] rounded-lg transition-colors whitespace-nowrap"
            >
              <span>{t.loginVikingBtn}</span>
              <ArrowUpRight className="w-4 h-4" />
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div id="vault" className="space-y-6">
      {/* Header & Profile Manager */}
      <div className="rounded-2xl bg-white dark:bg-[#13161C] border border-slate-200 dark:border-[#232732] p-6 sm:p-8 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-slate-200 dark:border-[#232732]">
          <div>
            <h2 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
              {t.title}
            </h2>
            <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-300 max-w-2xl">
              {t.subtitle}
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs text-slate-500 dark:text-slate-400">{t.activeSessionLabel}</p>
            <p className="font-mono text-xs sm:text-sm font-medium text-slate-900 dark:text-white">
              {session.email}
            </p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {syncStatus === 'synced' && t.syncSynced}
              {syncStatus === 'syncing' && t.syncSyncing}
              {syncStatus === 'error' && t.syncError}
              {syncStatus === 'local' && t.syncLocal}
            </p>
          </div>
        </div>

        {/* Add New VikingFile User Hash */}
        <form onSubmit={handleAddProfile} className="space-y-3">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            {t.addProfileTitle}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <input
              type="text"
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t.labelPlaceholder}
              className="sm:col-span-3 px-3.5 py-2 text-sm rounded-lg bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-300 dark:border-[#2A303E] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
            />
            <input
              type="text"
              required
              value={userHash}
              onChange={(e) => setUserHash(e.target.value)}
              placeholder={t.hashPlaceholder}
              className="sm:col-span-4 px-3.5 py-2 text-sm font-mono rounded-lg bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-300 dark:border-[#2A303E] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
            />
            <input
              type="text"
              value={defaultPath}
              onChange={(e) => setDefaultPath(e.target.value)}
              placeholder={t.pathPlaceholder}
              className="sm:col-span-3 px-3.5 py-2 text-sm font-mono rounded-lg bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-300 dark:border-[#2A303E] text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500"
            />
            <button
              type="submit"
              className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{t.addProfileBtn}</span>
            </button>
          </div>
        </form>

        {/* 3-Step VikingFiles Onboarding Card */}
        <div className="rounded-xl bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-200 dark:border-[#232732] p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <HelpCircle className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                {t.guideTitle}
              </h3>
            </div>
            <button
              type="button"
              aria-expanded={guideOpen}
              onClick={() => setGuideOpen((prev) => !prev)}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              <span>{guideOpen ? t.guideToggleHide : t.guideToggleShow}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-150 ${
                  guideOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>

          {guideOpen && (
            <div className="space-y-4 pt-1">
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {t.guideSubtitle}
              </p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {t.guideSteps.map((item) => (
                  <div
                    key={item.step}
                    className="p-3.5 rounded-lg bg-white dark:bg-[#13161C] border border-slate-200/80 dark:border-[#232732] space-y-1.5"
                  >
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-md bg-blue-600 dark:bg-blue-500 text-white font-mono text-xs font-bold flex items-center justify-center shrink-0">
                        {item.step}
                      </span>
                      <h4 className="font-display text-xs sm:text-sm font-semibold text-slate-900 dark:text-white">
                        {item.title}
                      </h4>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      {item.desc}
                    </p>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <a
                  href="https://vikingfile.com/register"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                >
                  <span>{t.createHashBtn}</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </a>
                <a
                  href="https://vikingfile.com/login"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 dark:text-slate-100 bg-white dark:bg-[#191D26] border border-slate-200 dark:border-[#2B3242] hover:bg-slate-100 dark:hover:bg-[#222834] rounded-lg transition-colors whitespace-nowrap"
                >
                  <span>{t.loginVikingBtn}</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          )}
        </div>

        {/* Saved Profiles List */}
        <div className="space-y-3">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            {t.savedProfilesTitle}
          </h3>
          {profiles.length === 0 ? (
            <div className="p-6 rounded-xl bg-[#FAFAFA] dark:bg-[#0B0D11] border border-slate-200 dark:border-[#232732] text-center">
              <KeyRound className="w-6 h-6 mx-auto text-slate-400" />
              <p className="mt-2 text-sm font-medium text-slate-900 dark:text-white">
                {t.noProfilesTitle}
              </p>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                {t.noProfilesDesc}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {profiles.map((profile) => {
                const isActive = activeProfile?.id === profile.id;
                return (
                  <div
                    key={profile.id}
                    className={`p-4 rounded-xl border transition-colors flex flex-col justify-between gap-3 ${
                      isActive
                        ? 'bg-blue-50/50 dark:bg-blue-950/20 border-blue-500/60 dark:border-blue-500/50'
                        : 'bg-[#FAFAFA] dark:bg-[#0B0D11] border-slate-200 dark:border-[#232732]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="font-display text-sm font-bold text-slate-900 dark:text-white truncate">
                        {profile.label}
                      </p>
                      <p className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400 truncate">
                        {profile.userHash}
                      </p>
                      {profile.defaultPath && (
                        <p className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400 truncate">
                          path: {profile.defaultPath}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200/70 dark:border-[#232732]">
                      <button
                        type="button"
                        onClick={() => onSetActiveProfile(profile.id)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-blue-600 text-white'
                            : 'bg-white dark:bg-[#191D26] border border-slate-200 dark:border-[#2B3242] text-slate-700 dark:text-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {isActive && <Check className="w-3 h-3" />}
                        <span>{isActive ? t.activeForUpload : t.useForUpload}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onRemoveProfile(profile.id)}
                        aria-label={t.removeProfile}
                        className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded-md transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Strictly Isolated Per-Hash File Manager & Folder Tree */}
      {activeProfile && (
        <VaultFileManager
          key={activeProfile.id}
          lang={lang}
          profile={activeProfile}
          customFolders={activeProfileCustomFolders}
          historyForProfile={activeProfileHistory}
          onAddFolder={onAddFolder}
          onRemoveFolder={onRemoveFolder}
          onAddHistory={onAddHistory}
          onInspectHash={onInspectHash}
        />
      )}
    </div>
  );
}
