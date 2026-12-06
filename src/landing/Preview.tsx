import { Component, lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import { goToOffice } from '../Router.tsx';
import { useT } from '../i18n/index.ts';
import { detectWebGL, useHeldTrue, useNearViewport } from './hooks.ts';
import { IconAlert, IconArrowRight, IconPlay } from './icons.tsx';
import { DOCS } from './links.ts';
import { buttonClass, CONTAINER, cx, ExternalLink } from './ui.tsx';

const PreviewStage = lazy(() => import('./PreviewStage.tsx'));

/** Static isometric office drawing used as poster / loading state (pure SVG, no assets). */
function OfficePoster() {
  // Desk positions on an isometric grid (screen-space, pre-computed).
  const desks = [
    { x: 300, y: 170, c: '#77DD77' },
    { x: 380, y: 210, c: '#7FB8FF' },
    { x: 460, y: 250, c: '#FFB36B' },
    { x: 220, y: 210, c: '#E58CFF' },
    { x: 300, y: 250, c: '#6EE7D8' },
    { x: 380, y: 290, c: null },
    { x: 140, y: 250, c: '#FFE07A' },
    { x: 220, y: 290, c: null },
  ];
  return (
    <svg viewBox="0 0 600 420" className="h-full w-full" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">
      <defs>
        <pattern id="ao-floor" width="40" height="20" patternUnits="userSpaceOnUse" patternTransform="translate(0 0)">
          <path d="M0 10 20 0 40 10 20 20z" fill="none" stroke="#262a26" strokeWidth="1" />
        </pattern>
      </defs>
      {/* floor */}
      <path d="M300 60 560 190 300 320 40 190z" fill="#111311" stroke="#343934" strokeWidth="1.5" />
      <path d="M300 60 560 190 300 320 40 190z" fill="url(#ao-floor)" opacity=".8" />
      {/* back walls */}
      <path d="M40 190 40 130 300 0 300 60z" fill="#161816" stroke="#262a26" />
      <path d="M300 60 300 0 560 130 560 190z" fill="#1c1f1c" stroke="#262a26" />
      {/* desks */}
      {desks.map((d, i) => (
        <g key={i} transform={`translate(${d.x} ${d.y})`}>
          <path d="M0 0 34 -17 68 0 34 17z" fill="#343934" />
          <path d="M0 0v8l34 17V17zM68 0v8L34 25V17z" fill="#262a26" />
          <rect x="24" y="-26" width="20" height="14" rx="2" fill="#0a0b0a" stroke="#4b524b" />
          {d.c && (
            <g transform="translate(34 6)">
              <ellipse cx="0" cy="10" rx="9" ry="4" fill="#000" opacity=".35" />
              <rect x="-7" y="-10" width="14" height="18" rx="6" fill={d.c} />
              <circle cx="0" cy="-16" r="7" fill={d.c} />
            </g>
          )}
        </g>
      ))}
      {/* lounge plant */}
      <g transform="translate(470 150)">
        <rect x="-8" y="0" width="16" height="14" rx="3" fill="#343934" />
        <circle cx="0" cy="-6" r="11" fill="#3a9a3a" />
      </g>
    </svg>
  );
}

class PreviewErrorBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function Preview() {
  const t = useT();
  const frameRef = useRef<HTMLDivElement>(null);
  const [webgl] = useState(() => (typeof document === 'undefined' ? false : detectWebGL()));
  const [manual, setManual] = useState(false);
  // Mount the 3D scene only near the viewport; keep it a few seconds after leaving to avoid thrashing.
  const near = useNearViewport(frameRef, { rootMargin: '240px 0px' });
  const mounted = useHeldTrue(webgl && (near || manual), 6000);

  const unsupported = (
    <div className="absolute inset-0 grid place-items-center bg-ink-950/70 p-6 text-center">
      <div className="max-w-sm">
        <IconAlert size={22} className="mx-auto text-state-waiting" />
        <p className="mt-3 text-sm text-ink-200">{t('landing.preview.noWebgl')}</p>
        <ExternalLink href={DOCS.troubleshooting} className="mt-2 inline-block font-mono text-xs text-brand underline-offset-4 hover:underline">
          docs/troubleshooting.md
        </ExternalLink>
      </div>
    </div>
  );

  // Rendering or chunk-loading failure (e.g. GPU context lost, offline while lazy-loading).
  const failed = (
    <div className="absolute inset-0 grid place-items-center bg-ink-950/70 p-6 text-center">
      <div className="max-w-sm">
        <IconAlert size={22} className="mx-auto text-state-waiting" />
        <p className="mt-3 text-sm text-ink-200">{t('landing.preview.failed')}</p>
        <button type="button" onClick={() => window.location.reload()} className={buttonClass('secondary', 'mt-4')}>
          {t('landing.preview.reload')}
        </button>
      </div>
    </div>
  );

  const poster = (label: ReactNode) => (
    <div className="absolute inset-0">
      <div className="absolute inset-0 p-6 opacity-70 sm:p-10">
        <OfficePoster />
      </div>
      <div className="absolute inset-x-0 bottom-0 flex justify-center p-5">{label}</div>
    </div>
  );

  return (
    <section id="preview" aria-labelledby="preview-title" className="scroll-mt-16">
      <div className={cx(CONTAINER, 'pb-20 sm:pb-28')}>
        <h2 id="preview-title" className="sr-only">
          {t('landing.preview.title')}
        </h2>
        <div ref={frameRef} className="overflow-hidden rounded-xl border border-ink-700 bg-ink-900 shadow-[0_40px_120px_-60px_rgba(119,221,119,0.25)]">
          {/* Terminal-style title bar */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-ink-800 px-3 py-2">
            <div className="flex items-center gap-2" aria-hidden="true">
              <span className="size-2.5 rounded-full bg-ink-600" />
              <span className="size-2.5 rounded-full bg-ink-600" />
              <span className="size-2.5 rounded-full bg-brand/80" />
            </div>
            <span className="min-w-0 truncate font-mono text-[11px] text-ink-400">agent-office-3d — #/office?demo=1</span>
            <span className="ml-auto inline-flex items-center gap-1.5 rounded border border-state-waiting/50 bg-state-waiting/10 px-2 py-0.5 font-mono text-[10px] font-medium tracking-wide text-state-waiting uppercase">
              <span className="size-1.5 animate-pulse rounded-full bg-state-waiting" aria-hidden="true" />
              {t('demo.badge')}
            </span>
          </div>

          <div className="relative h-[380px] bg-ink-950 sm:h-[500px] lg:h-[580px]">
            {!webgl
              ? poster(null)
              : mounted
                ? (
                    <PreviewErrorBoundary fallback={failed}>
                      <Suspense
                        fallback={poster(
                          <span className="font-mono text-xs text-ink-300" role="status">
                            <span className="text-brand">&gt;</span> {t('landing.preview.loading')}
                            <span className="ao-cursor" aria-hidden="true" />
                          </span>,
                        )}
                      >
                        <PreviewStage />
                      </Suspense>
                    </PreviewErrorBoundary>
                  )
                : poster(
                    <button type="button" onClick={() => setManual(true)} className={buttonClass('secondary')}>
                      <IconPlay size={15} />
                      {t('landing.preview.load')}
                    </button>,
                  )}
            {!webgl && unsupported}
          </div>
        </div>

        <div className="mt-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-2xl text-sm leading-relaxed text-ink-400">{t('landing.preview.caption')}</p>
          <button type="button" onClick={() => goToOffice('demo')} className={buttonClass('secondary', 'shrink-0')}>
            {t('landing.preview.open')}
            <IconArrowRight size={16} />
          </button>
        </div>
      </div>
    </section>
  );
}
