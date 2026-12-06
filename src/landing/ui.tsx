/** Presentational primitives shared by the landing sections. */
import { useEffect, useRef, useState, type AnchorHTMLAttributes, type ReactNode } from 'react';
import type { AgentState } from '../../shared/protocol.ts';
import { useT } from '../i18n/index.ts';
import { commandsFromLines, copyToClipboard } from './clipboard.ts';
import { useNearViewport } from './hooks.ts';
import { IconArrowUpRight, IconCheck, IconCopy } from './icons.tsx';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export const CONTAINER = 'mx-auto w-full max-w-6xl px-5 sm:px-8';

/* ------------------------------- Section --------------------------------- */

interface SectionProps {
  id: string;
  index: string;
  kicker: string;
  title: ReactNode;
  lead?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Section({ id, index, kicker, title, lead, children, className }: SectionProps) {
  const headingId = `${id}-title`;
  return (
    <section id={id} aria-labelledby={headingId} className={cx('scroll-mt-16 border-t border-ink-800', className)}>
      <div className={cx(CONTAINER, 'py-20 sm:py-28')}>
        <Reveal>
          <p className="font-mono text-xs tracking-wide text-ink-400">
            <span className="text-brand">{'//'}</span> {index} <span className="text-ink-600">·</span> {kicker}
          </p>
          <h2 id={headingId} className="mt-3 max-w-3xl text-3xl font-semibold tracking-tight text-balance text-ink-100 sm:text-4xl">
            {title}
          </h2>
          {lead && <p className="mt-4 max-w-2xl text-base leading-relaxed text-pretty text-ink-300 sm:text-lg">{lead}</p>}
        </Reveal>
        <div className="mt-12">{children}</div>
      </div>
    </section>
  );
}

/* ------------------------------- Reveal ---------------------------------- */

/** Subtle fade/rise when the block first scrolls into view. Content is visible if IntersectionObserver is missing. */
export function Reveal({ children, className, delay = 0 }: { children: ReactNode; className?: string; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const visible = useNearViewport(ref, { rootMargin: '0px 0px -8% 0px', once: true, fallback: true });
  return (
    <div
      ref={ref}
      className={cx('ao-reveal', className)}
      data-visible={visible ? 'true' : 'false'}
      style={delay ? { transitionDelay: `${delay}ms` } : undefined}
    >
      {children}
    </div>
  );
}

/* -------------------------------- Tags ----------------------------------- */

/** Terminal-style bracket tag: [ label ] */
export function Tag({ children, tone = 'brand', className }: { children: ReactNode; tone?: 'brand' | 'muted' | 'warn'; className?: string }) {
  const color = tone === 'brand' ? 'text-brand' : tone === 'warn' ? 'text-state-waiting' : 'text-ink-200';
  return (
    <span className={cx('inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-wider text-ink-500', className)}>
      [<span className={cx('px-0.5', color)}>{children}</span>]
    </span>
  );
}

const STATE_STYLE: Record<AgentState, string> = {
  available: 'text-state-available border-state-available/40',
  working: 'text-state-working border-state-working/40',
  waiting: 'text-state-waiting border-state-waiting/40',
  done: 'text-state-done border-state-done/40',
  error: 'text-state-error border-state-error/50',
  disconnected: 'text-state-disconnected border-state-disconnected/50',
  unknown: 'text-state-unknown border-state-unknown/40',
};
const STATE_DOT: Record<AgentState, string> = {
  available: 'bg-state-available',
  working: 'bg-state-working',
  waiting: 'bg-state-waiting',
  done: 'bg-state-done',
  error: 'bg-state-error',
  disconnected: 'bg-state-disconnected',
  unknown: 'bg-state-unknown',
};

/** State pill: color AND text, never color alone. */
export function StatePill({ state }: { state: AgentState }) {
  const t = useT();
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded border px-1.5 py-0.5 font-mono text-[11px] leading-none whitespace-nowrap uppercase tracking-wide',
        STATE_STYLE[state],
      )}
    >
      <span className={cx('size-1.5 rounded-full', STATE_DOT[state])} aria-hidden="true" />
      {t(`state.${state}`)}
    </span>
  );
}

/* ------------------------------- Links ----------------------------------- */

type ButtonVariant = 'primary' | 'secondary' | 'ghost';

const BUTTON_BASE =
  'inline-flex items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-medium transition-colors duration-150 select-none';
const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-brand text-ink-950 hover:bg-brand-300 active:bg-brand-400',
  secondary: 'border border-ink-600 bg-ink-900 text-ink-100 hover:border-ink-400 hover:bg-ink-800',
  ghost: 'text-ink-200 hover:bg-ink-800 hover:text-ink-100',
};

export function buttonClass(variant: ButtonVariant = 'secondary', className?: string): string {
  return cx(BUTTON_BASE, BUTTON_VARIANTS[variant], className);
}

/** External link: opens in a new tab, never leaks the opener, announces the new tab to screen readers. */
export function ExternalLink({
  href,
  children,
  className,
  showIcon = false,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; showIcon?: boolean }) {
  const t = useT();
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className} {...rest}>
      {children}
      {showIcon && <IconArrowUpRight size={14} className="shrink-0 opacity-70" />}
      <span className="sr-only"> ({t('landing.a11y.newTab')})</span>
    </a>
  );
}

export function InlineCode({ children }: { children: ReactNode }) {
  return <code className="rounded bg-ink-800 px-1.5 py-0.5 font-mono text-[0.85em] [overflow-wrap:anywhere] text-ink-100">{children}</code>;
}

/* ----------------------------- Copy / code -------------------------------- */

type CopyState = 'idle' | 'copied' | 'failed';

export function CopyButton({ text, className }: { text: string; className?: string }) {
  const t = useT();
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onCopy = async () => {
    const ok = await copyToClipboard(text);
    setState(ok ? 'copied' : 'failed');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  };

  const label = state === 'copied' ? t('landing.copy.done') : state === 'failed' ? t('landing.copy.failed') : t('landing.copy.action');

  return (
    <>
      <button
        type="button"
        onClick={onCopy}
        className={cx(
          'inline-flex shrink-0 items-center gap-1.5 rounded border px-2 py-1 font-mono text-[11px] transition-colors',
          state === 'copied'
            ? 'border-brand/50 text-brand'
            : state === 'failed'
              ? 'border-state-waiting/50 text-state-waiting'
              : 'border-ink-600 text-ink-300 hover:border-ink-400 hover:text-ink-100',
          className,
        )}
        aria-label={`${t('landing.copy.action')}: ${text.split('\n')[0]}`}
        title={state === 'failed' ? t('landing.copy.failedHint') : undefined}
      >
        {state === 'copied' ? <IconCheck size={13} /> : <IconCopy size={13} />}
        <span aria-hidden="true">{label}</span>
      </button>
      <span role="status" className="sr-only">
        {state === 'idle' ? '' : label}
      </span>
    </>
  );
}

/**
 * Terminal snippet with a copy button. Lines starting with "#" are comments (greyed, not copied);
 * the "> " prompt is rendered but never copied.
 */
export function CodeBlock({ lines, title, className }: { lines: readonly string[]; title?: string; className?: string }) {
  const copyText = commandsFromLines(lines);
  return (
    <div className={cx('overflow-hidden rounded-lg border border-ink-700 bg-ink-900', className)}>
      <div className="flex items-center justify-between gap-3 border-b border-ink-800 px-3 py-1.5">
        <span className="truncate font-mono text-[11px] text-ink-400">{title ?? 'terminal'}</span>
        <CopyButton text={copyText} />
      </div>
      <pre className="overflow-x-auto px-4 py-3 font-mono text-[13px] leading-relaxed">
        <code>
          {lines.map((line, i) => {
            const comment = /^\s*#/.test(line);
            return (
              <span key={i} className="block whitespace-pre">
                {comment ? (
                  <span className="text-ink-400">{line}</span>
                ) : (
                  <>
                    <span className="text-brand select-none" aria-hidden="true">
                      {'> '}
                    </span>
                    <span className="text-ink-100">{line}</span>
                  </>
                )}
              </span>
            );
          })}
        </code>
      </pre>
    </div>
  );
}
