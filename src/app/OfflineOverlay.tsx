import { goToOffice } from '../Router.tsx';
import { liveControls } from '../data/useDataSource.ts';
import { useT } from '../i18n/index.ts';
import { useOfficeStore } from '../state/store.ts';
import { secondsUntil } from './format.ts';
import { useNow } from './hooks.ts';
import { IconClose, IconPlay, IconRefresh } from './icons.tsx';
import { CommandLine } from './ui.tsx';

/** Live mode, service unreachable and nothing to show: explain how to start it. */
export function OfflineOverlay({ onDismiss }: { onDismiss: () => void }) {
  const t = useT();
  const connection = useOfficeStore((s) => s.connection);
  const now = useNow(500);
  const secs = secondsUntil(connection.nextRetryAt, now);
  const retrying = !connection.nextRetryAt || secs === 0;

  return (
    <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center p-4">
      {/* Non-modal card (the office stays usable), so a labelled region rather than an
          alertdialog; its title is announced once through the alert below. */}
      <section
        role="region"
        aria-labelledby="offline-title"
        aria-describedby="offline-body"
        className="pointer-events-auto w-full max-w-md rounded-xl border border-ink-700 bg-ink-900/95 p-5 shadow-2xl shadow-black/70"
      >
        <p role="alert" className="sr-only">
          {t('app.offline.title')}
        </p>
        <div className="flex items-start justify-between gap-3">
          <p className="font-mono text-xs text-state-error">
            [{t('app.conn.offlineTag')}] <span className="text-ink-400">{t('app.offline.service')}</span>
          </p>
          <button
            type="button"
            onClick={onDismiss}
            aria-label={t('app.offline.dismiss')}
            title={t('app.offline.dismiss')}
            className="-mt-1 -mr-1 rounded p-1 text-ink-300 hover:text-ink-100"
          >
            <IconClose size={16} />
          </button>
        </div>
        <h2 id="offline-title" className="mt-2 text-lg font-semibold text-ink-100">
          {t('app.offline.title')}
        </h2>
        <p id="offline-body" className="mt-1.5 text-sm text-ink-300">
          {t('app.offline.body')}
        </p>
        <div className="mt-4">
          <CommandLine command="npm start" />
        </div>
        {/* Countdown re-renders every 500ms: deliberately not a live region. */}
        <p className="mt-3 font-mono text-[11px] text-ink-400">
          <span className="text-brand">&gt;</span>{' '}
          {retrying ? t('app.offline.retrying') : t('app.offline.retryIn', { s: secs })}
          <span className="animate-pulse">_</span>
          {connection.attempts > 0 && <span className="ml-2 text-ink-400">({t('app.offline.attempts', { n: connection.attempts })})</span>}
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => liveControls.retryNow()}
            className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-ink-950 hover:bg-brand-300"
          >
            <IconRefresh size={15} />
            {t('app.offline.retryNow')}
          </button>
          <button
            type="button"
            onClick={() => goToOffice('demo')}
            className="inline-flex items-center gap-1.5 rounded-md border border-ink-600 px-3 py-1.5 text-sm text-ink-100 hover:border-ink-400"
          >
            <IconPlay size={14} />
            {t('app.offline.openDemo')}
          </button>
        </div>
      </section>
    </div>
  );
}
