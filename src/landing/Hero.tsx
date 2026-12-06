import { useEffect, useState } from 'react';
import type { AgentState } from '../../shared/protocol.ts';
import { goToOffice } from '../Router.tsx';
import { useT } from '../i18n/index.ts';
import { usePrefersReducedMotion } from './hooks.ts';
import { IconArrowRight, IconGitHub, IconPlay } from './icons.tsx';
import { REPO_URL } from './links.ts';
import { onAnchorClick } from './Nav.tsx';
import { buttonClass, CONTAINER, cx, ExternalLink, Tag } from './ui.tsx';

const STATE_TEXT: Record<AgentState, string> = {
  available: 'text-state-available',
  working: 'text-state-working',
  waiting: 'text-state-waiting',
  done: 'text-state-done',
  error: 'text-state-error',
  disconnected: 'text-state-disconnected',
  unknown: 'text-state-unknown',
};

/** Illustrative hook → state mapping shown in the hero terminal (static text, not live data). */
const TERMINAL_LINES: { hook: string; state?: AgentState; noteKey?: string }[] = [
  { hook: 'SessionStart', state: 'available' },
  { hook: 'UserPromptSubmit', state: 'working' },
  { hook: 'PreToolUse  Agent', state: 'working' },
  { hook: 'SubagentStart ×3', noteKey: 'landing.hero.terminal.subagents' },
  { hook: 'PermissionRequest', state: 'waiting' },
  { hook: 'SubagentStop ×3', state: 'done' },
  { hook: 'Stop', state: 'done' },
];

function HeroTerminal() {
  const t = useT();
  const reduced = usePrefersReducedMotion();
  const total = TERMINAL_LINES.length;
  // Number of event lines currently shown; loops with a pause at the end.
  const [shown, setShown] = useState(0);

  useEffect(() => {
    if (reduced) return;
    const delay = shown >= total ? 3200 : shown === 0 ? 900 : 750;
    const id = window.setTimeout(() => setShown((n) => (n >= total ? 0 : n + 1)), delay);
    return () => window.clearTimeout(id);
  }, [shown, total, reduced]);

  const visible = reduced ? total : shown;

  return (
    <figure
      className="w-full overflow-hidden rounded-xl border border-ink-700 bg-ink-900/80 shadow-[0_30px_80px_-40px_rgba(0,0,0,0.9)]"
      aria-label={t('landing.hero.terminal.label')}
    >
      <div className="flex items-center gap-2 border-b border-ink-800 px-3 py-2">
        <span className="size-2.5 rounded-full bg-ink-600" aria-hidden="true" />
        <span className="size-2.5 rounded-full bg-ink-600" aria-hidden="true" />
        <span className="size-2.5 rounded-full bg-brand/80" aria-hidden="true" />
        <span className="ml-2 truncate font-mono text-[11px] text-ink-400">~/agent-office-3d</span>
      </div>
      <div className="min-h-[17.5rem] overflow-hidden px-4 py-4 font-mono text-[12.5px] leading-6 sm:text-[13px]" aria-hidden="true">
        <p>
          <span className="text-brand">&gt;</span> <span className="text-ink-100">npm start</span>
        </p>
        <p className="text-ink-400">
          {t('landing.hero.terminal.listening')} <span className="text-ink-200">http://127.0.0.1:4317</span>
        </p>
        {TERMINAL_LINES.slice(0, visible).map((line, i) => (
          <p key={`${i}-${line.hook}`} className={cx('flex gap-2 whitespace-nowrap', !reduced && 'ao-line-in')}>
            <span className="text-ink-400">[hook]</span>
            <span className="w-[8.5rem] shrink-0 truncate text-ink-200 sm:w-[11.5rem]">{line.hook}</span>
            <span className="text-ink-500">→</span>
            {line.state ? (
              <span className={cx('min-w-0 truncate', STATE_TEXT[line.state])}>{t(`state.${line.state}`).toLowerCase()}</span>
            ) : (
              <span className="min-w-0 truncate text-brand">{t(line.noteKey ?? '')}</span>
            )}
          </p>
        ))}
        <p>
          <span className="text-brand">&gt;</span>
          <span className="ao-cursor" />
        </p>
      </div>
      <figcaption className="sr-only">{t('landing.hero.terminal.caption')}</figcaption>
    </figure>
  );
}

export function Hero() {
  const t = useT();
  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden">
      <div className="ao-grid-bg pointer-events-none absolute inset-0" aria-hidden="true" />
      <div className={cx(CONTAINER, 'relative grid items-center gap-12 pt-14 pb-20 sm:pt-20 lg:grid-cols-[1.1fr_1fr] lg:gap-16 lg:pt-24 lg:pb-28')}>
        <div className="min-w-0">
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            <Tag>{t('landing.hero.tagOss')}</Tag>
            <Tag tone="muted">v{__APP_VERSION__}</Tag>
            <Tag tone="muted">claude code</Tag>
          </div>
          <h1 id="hero-title" className="mt-6 text-5xl leading-[1.02] font-semibold tracking-tight text-ink-100 sm:text-6xl lg:text-7xl">
            Agent Office <span className="text-brand">3D</span>
          </h1>
          <p lang="en" className="mt-5 font-mono text-lg text-ink-200 sm:text-xl">
            {t('brand.slogan')}
          </p>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-pretty text-ink-300 sm:text-lg">{t('landing.hero.description')}</p>

          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <button type="button" onClick={() => goToOffice('demo')} className={buttonClass('primary', 'px-5 py-3')}>
              <IconPlay size={16} />
              {t('landing.hero.cta.demo')}
            </button>
            <a href="#install" onClick={(e) => onAnchorClick(e, 'install')} className={buttonClass('secondary', 'px-5 py-3')}>
              {t('landing.hero.cta.start')}
              <IconArrowRight size={16} />
            </a>
            <ExternalLink href={REPO_URL} className={buttonClass('ghost', 'px-5 py-3')}>
              <IconGitHub size={17} />
              {t('landing.hero.cta.github')}
            </ExternalLink>
          </div>

          <p className="mt-8 font-mono text-xs tracking-wide text-ink-400">
            <span className="text-brand">✓</span> {t('landing.hero.trust')}
          </p>
        </div>

        <HeroTerminal />
      </div>
    </section>
  );
}
