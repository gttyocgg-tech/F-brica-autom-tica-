/** Shared presentational primitives for the app shell. */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { AgentState } from '../../shared/protocol.ts';
import { liveControls } from '../data/live.ts';
import { useT } from '../i18n/index.ts';
import { useOfficeStore } from '../state/store.ts';
import { formatAgo } from './format.ts';
import { copyToClipboard } from '../landing/clipboard.ts';
import { useNow } from './hooks.ts';
import { IconCheck, IconCopy, IconRefresh } from './icons.tsx';

/* Literal class maps so Tailwind can see every class. */
export const STATE_TEXT: Record<AgentState, string> = {
  available: 'text-state-available',
  working: 'text-state-working',
  waiting: 'text-state-waiting',
  done: 'text-state-done',
  error: 'text-state-error',
  disconnected: 'text-state-disconnected',
  unknown: 'text-state-unknown',
};
export const STATE_BG: Record<AgentState, string> = {
  available: 'bg-state-available',
  working: 'bg-state-working',
  waiting: 'bg-state-waiting',
  done: 'bg-state-done',
  error: 'bg-state-error',
  disconnected: 'bg-state-disconnected',
  unknown: 'bg-state-unknown',
};
const STATE_BORDER: Record<AgentState, string> = {
  available: 'border-state-available/40',
  working: 'border-state-working/40',
  waiting: 'border-state-waiting/40',
  done: 'border-state-done/40',
  error: 'border-state-error/50',
  disconnected: 'border-state-disconnected/40',
  unknown: 'border-state-unknown/40',
};

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export function StateDot({ state, className }: { state: AgentState; className?: string }) {
  const pulse = state === 'working' || state === 'waiting';
  return (
    <span className={cx('relative inline-flex size-2 shrink-0', className)} aria-hidden="true">
      {pulse && <span className={cx('absolute inset-0 animate-ping rounded-full opacity-60', STATE_BG[state])} />}
      <span className={cx('relative inline-flex size-2 rounded-full', STATE_BG[state])} />
    </span>
  );
}

/** State badge: color AND text (never color alone). */
export function StateBadge({ state, compact = false }: { state: AgentState; compact?: boolean }) {
  const t = useT();
  return (
    <span
      className={cx(
        'inline-flex shrink-0 items-center gap-1.5 rounded border px-1.5 py-0.5 font-mono text-[10px] leading-none uppercase tracking-wide',
        STATE_TEXT[state],
        STATE_BORDER[state],
        compact && 'px-1',
      )}
    >
      <StateDot state={state} />
      {t(`state.${state}`)}
    </span>
  );
}

export function Avatar({ name, color, size = 'md', dim = false }: { name: string; color: string; size?: 'sm' | 'md' | 'lg'; dim?: boolean }) {
  const dims = { sm: 'size-6 text-[11px]', md: 'size-8 text-xs', lg: 'size-11 text-base' }[size];
  return (
    <span
      className={cx('grid shrink-0 place-items-center rounded-md font-mono font-semibold text-ink-950', dims, dim && 'opacity-50')}
      style={{ backgroundColor: color }}
      aria-hidden="true"
    >
      {(name.trim()[0] ?? '?').toUpperCase()}
    </span>
  );
}

export function Tag({ children, tone = 'muted', className }: { children: ReactNode; tone?: 'muted' | 'brand' | 'demo' | 'error'; className?: string }) {
  const tones = {
    muted: 'border-ink-600 text-ink-300',
    brand: 'border-brand/40 text-brand',
    demo: 'border-state-waiting/50 text-state-waiting',
    error: 'border-state-error/50 text-state-error',
  }[tone];
  return (
    <span className={cx('inline-flex items-center rounded border px-1 py-px font-mono text-[10px] leading-none uppercase tracking-wide', tones, className)}>
      {children}
    </span>
  );
}

interface IconButtonProps {
  label: string;
  onClick: () => void;
  children: ReactNode;
  active?: boolean;
  disabled?: boolean;
  className?: string;
  /** Shown in the tooltip, e.g. "R". */
  shortcut?: string;
  pressed?: boolean;
  expanded?: boolean;
  controls?: string;
}

export function IconButton({ label, onClick, children, active, disabled, className, shortcut, pressed, expanded, controls }: IconButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-controls={controls}
      title={shortcut ? `${label} (${shortcut})` : label}
      className={cx(
        'grid size-9 shrink-0 place-items-center rounded-md border transition-colors',
        'focus-visible:outline-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40',
        active
          ? 'border-brand/60 bg-brand/10 text-brand'
          : 'border-ink-700 bg-ink-900/90 text-ink-200 hover:border-ink-500 hover:text-ink-100',
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Small "copy" button with transient confirmation. */
export function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const t = useT();
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const onClick = async () => {
    const ok = await copyToClipboard(text);
    setState(ok ? 'ok' : 'fail');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), 1600);
  };
  const shown = state === 'ok' ? t('app.copied') : state === 'fail' ? t('app.copyFailed') : label;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cx(
        'inline-grid size-6 shrink-0 place-items-center rounded border border-ink-700 text-ink-300 transition-colors hover:border-ink-500 hover:text-ink-100',
        state === 'ok' && 'border-brand/50 text-brand',
        className,
      )}
    >
      {state === 'ok' ? <IconCheck size={13} /> : <IconCopy size={13} />}
      <span className="sr-only" aria-live="polite">
        {state === 'idle' ? '' : shown}
      </span>
    </button>
  );
}

/** Terminal-styled command line with copy button. */
export function CommandLine({ command }: { command: string }) {
  const t = useT();
  return (
    <div className="flex items-center gap-2 rounded-md border border-ink-700 bg-ink-950 px-2.5 py-1.5 font-mono text-xs">
      <span className="text-brand select-none" aria-hidden="true">
        &gt;
      </span>
      <code className="min-w-0 flex-1 truncate text-ink-100">{command}</code>
      <CopyButton text={command} label={t('app.copyCommand', { command })} />
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-grid min-w-5 place-items-center rounded border border-ink-600 bg-ink-850 px-1 font-mono text-[10px] text-ink-200">
      {children}
    </kbd>
  );
}

/** Accessible on/off switch. */
export function Switch({ checked, onChange, label, id }: { checked: boolean; onChange: (v: boolean) => void; label: string; id: string }) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors',
        checked ? 'border-brand/60 bg-brand/25' : 'border-ink-600 bg-ink-800',
      )}
    >
      <span
        className={cx(
          'inline-block size-3.5 rounded-full transition-transform',
          checked ? 'translate-x-[18px] bg-brand' : 'translate-x-[2px] bg-ink-400',
        )}
      />
    </button>
  );
}

/** Index of the next enabled option from `from` in direction `dir` (wrapping), or -1. */
export function nextEnabledIndex(disabled: readonly boolean[], from: number, dir: 1 | -1): number {
  const n = disabled.length;
  for (let step = 1; step <= n; step++) {
    const i = (((from + dir * step) % n) + n) % n;
    if (!disabled[i]) return i;
  }
  return -1;
}

/**
 * Segmented control with the WAI-ARIA radio group keyboard model: one tab stop (the checked
 * option), arrow keys move focus and select, Home/End jump to the ends. An option marked
 * `disabled` is announced as unavailable (aria-disabled) and skipped by the arrow keys, but a
 * click still reaches onChange so the caller can explain why (e.g. live mode on GitHub Pages).
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  describedBy,
  size = 'md',
}: {
  value: T;
  options: { value: T; label: string; title?: string; disabled?: boolean }[];
  onChange: (v: T) => void;
  label: string;
  /** id of an element that explains the group (e.g. why an option is unavailable). */
  describedBy?: string;
  size?: 'sm' | 'md';
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const disabled = options.map((o) => !!o.disabled);
  const checked = options.findIndex((o) => o.value === value);
  const tabStop = checked >= 0 ? checked : disabled.indexOf(false);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = nextEnabledIndex(disabled, index, 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = nextEnabledIndex(disabled, index, -1);
    else if (e.key === 'Home') next = nextEnabledIndex(disabled, -1, 1);
    else if (e.key === 'End') next = nextEnabledIndex(disabled, options.length, -1);
    else return;
    // The arrows belong to the radio group: never let them reach the global camera shortcuts.
    e.preventDefault();
    e.stopPropagation();
    if (next < 0 || next === index) return;
    refs.current[next]?.focus();
    onChange(options[next].value);
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-describedby={describedBy}
      className="inline-flex shrink-0 rounded-md border border-ink-700 bg-ink-900 p-0.5"
    >
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-disabled={o.disabled || undefined}
            tabIndex={i === tabStop ? 0 : -1}
            title={o.title}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cx(
              'rounded font-mono uppercase tracking-wide transition-colors',
              size === 'sm' ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-[11px]',
              on ? 'bg-brand text-ink-950' : o.disabled ? 'text-ink-400 hover:text-ink-200' : 'text-ink-300 hover:text-ink-100',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Non-blocking "stale data" notice for live mode when the connection to the local service
 * dropped while agents are on screen: the list shows the last known state, not live data.
 */
export function StaleHint({ className }: { className?: string }) {
  const t = useT();
  const lastMessageAt = useOfficeStore((s) => s.connection.lastMessageAt);
  const now = useNow(5000);
  return (
    // Not a live region: it is rendered in both the sidebar and the detail panel and its "Xs ago"
    // text keeps changing. The connection status itself is announced once by the top bar.
    <div className={cx('flex items-start gap-2 bg-state-error/10 text-xs', className)}>
      <span className="mt-1 inline-flex size-2 shrink-0 rounded-full bg-state-error" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-mono text-[11px] font-semibold text-state-error">{t('app.stale.title')}</p>
        <p className="mt-0.5 text-[11px] leading-snug text-ink-300">
          {t('app.stale.body')}
          {lastMessageAt ? <span className="text-ink-400"> ({t('app.stale.lastUpdate', { time: formatAgo(t, lastMessageAt, now) })})</span> : null}
        </p>
      </div>
      <button
        type="button"
        onClick={() => liveControls.retryNow()}
        aria-label={t('app.offline.retryNow')}
        title={t('app.offline.retryNow')}
        className="grid size-6 shrink-0 place-items-center rounded border border-ink-700 text-ink-300 hover:border-ink-500 hover:text-ink-100"
      >
        <IconRefresh size={13} />
      </button>
    </div>
  );
}
