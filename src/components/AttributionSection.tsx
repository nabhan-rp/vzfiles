import { ArrowUpRight, Compass, Film, Share2 } from 'lucide-react';
import { UI_COPY, type Language } from '../data/i18n';

interface AttributionSectionProps {
  lang: Language;
}

export function AttributionSection({ lang }: AttributionSectionProps) {
  const t = UI_COPY[lang].attribution;

  return (
    <section className="max-w-[1200px] mx-auto px-4 sm:px-6 pb-12 sm:pb-16 space-y-8">
      {/* Infrastructure Credit & Corporate Umbrella */}
      <div>
        <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 dark:text-white mb-4">
          {t.heading}
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Subdomain-scoped VikingFiles credit & sponsor */}
          <div className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#13161C] border border-slate-200 dark:border-[#232732] flex flex-col justify-between gap-4">
            <div>
              <p className="font-mono text-xs text-blue-600 dark:text-blue-400">
                files.vz.gay · file.vz.gay
              </p>
              <h3 className="mt-1.5 font-display text-base font-bold text-slate-900 dark:text-white">
                {t.vikingTitle}
              </h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {t.vikingDesc}
              </p>
            </div>
            <div>
              <a
                href="https://vikingfiles.com"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-slate-900 dark:text-white bg-slate-100 hover:bg-slate-200 dark:bg-[#1C202B] dark:hover:bg-[#252B3B] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <span>{t.vikingCta}</span>
                <ArrowUpRight className="w-4 h-4" />
              </a>
            </div>
          </div>

          {/* Corporate umbrella: galbay (PT Galeri Langkah Bahagia Yuwana) */}
          <div className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#13161C] border border-slate-200 dark:border-[#232732] flex flex-col justify-between gap-4">
            <div>
              <p className="font-mono text-xs text-slate-500 dark:text-slate-400">
                galbay · vz.gay · jajanserver.com
              </p>
              <h3 className="mt-1.5 font-display text-base font-bold text-slate-900 dark:text-white">
                {t.globalTitle}
              </h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {t.globalDesc}
              </p>
            </div>
            <div>
              <a
                href="https://jajanserver.com"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-slate-900 dark:text-white bg-slate-100 hover:bg-slate-200 dark:bg-[#1C202B] dark:hover:bg-[#252B3B] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <span>{t.globalCta}</span>
                <ArrowUpRight className="w-4 h-4" />
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* Upcoming Ecosystem Services: VZ Shares & VZ Media */}
      <div>
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 mb-4">
          <div className="max-w-2xl">
            <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 dark:text-white">
              {t.upcomingHeading}
            </h2>
            <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t.upcomingSub}
            </p>
          </div>
          <a
            href="https://vz.gay/services/upcoming"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-500/10 border border-slate-200 dark:border-[#232732] rounded-lg transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            <Compass className="w-4 h-4 shrink-0" />
            <span>{t.upcomingDirectoryCta}</span>
            <ArrowUpRight className="w-4 h-4 shrink-0" />
          </a>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* VZ Shares — Under Development */}
          <div className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#13161C] border border-slate-200 dark:border-[#232732] flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 font-mono text-xs text-amber-700 dark:text-amber-400">
                <Share2 className="w-3.5 h-3.5 shrink-0" />
                <span>{t.vzSharesMeta}</span>
              </div>
              <h3 className="mt-1.5 font-display text-base font-bold text-slate-900 dark:text-white">
                {t.vzSharesTitle}
              </h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {t.vzSharesDesc}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="https://vz.gay/services/upcoming"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-slate-900 dark:text-white bg-slate-100 hover:bg-slate-200 dark:bg-[#1C202B] dark:hover:bg-[#252B3B] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <span>{t.vzSharesCta}</span>
                <ArrowUpRight className="w-4 h-4" />
              </a>
              <a
                href="https://shares.vz.gay"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-3 py-2 font-mono text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                <span>shares.vz.gay</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>

          {/* VZ Media — Coming Soon */}
          <div className="p-5 sm:p-6 rounded-2xl bg-white dark:bg-[#13161C] border border-slate-200 dark:border-[#232732] flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 font-mono text-xs text-blue-600 dark:text-blue-400">
                <Film className="w-3.5 h-3.5 shrink-0" />
                <span>{t.vzMediaMeta}</span>
              </div>
              <h3 className="mt-1.5 font-display text-base font-bold text-slate-900 dark:text-white">
                {t.vzMediaTitle}
              </h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {t.vzMediaDesc}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="https://vz.gay/services/upcoming"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-slate-900 dark:text-white bg-slate-100 hover:bg-slate-200 dark:bg-[#1C202B] dark:hover:bg-[#252B3B] rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <span>{t.vzMediaCta}</span>
                <ArrowUpRight className="w-4 h-4" />
              </a>
              <a
                href="https://media.vz.gay"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-3 py-2 font-mono text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                <span>media.vz.gay</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
