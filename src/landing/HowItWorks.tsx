import { Fragment } from 'react';
import { useT } from '../i18n/index.ts';
import { DOCS } from './links.ts';
import { cx, ExternalLink, Reveal, Section } from './ui.tsx';

const STAGES = [
  { id: 'hooks', code: '~/.agent-office-3d/bin/claude-code-hook.mjs' },
  { id: 'service', code: 'POST 127.0.0.1:4317/api/events/claude-code' },
  { id: 'socket', code: 'ws://127.0.0.1:4317/ws' },
  { id: 'office', code: 'http://127.0.0.1:4317/#/office' },
] as const;

/** Animated connector between two pipeline stages (horizontal on desktop, vertical on mobile). */
function Connector({ index }: { index: number }) {
  const delay = { animationDelay: `${index * 0.6}s` };
  return (
    <div className="flex h-full items-center justify-center lg:px-1" aria-hidden="true">
      {/* vertical (mobile) */}
      <div className="relative h-10 w-px bg-ink-700 lg:hidden">
        <span className="ao-packet-y absolute -left-[2.5px] size-1.5 rounded-full bg-brand" style={delay} />
      </div>
      {/* horizontal (desktop) */}
      <div className="relative hidden h-px w-full min-w-6 bg-ink-700 lg:block">
        <span className="ao-packet-x absolute -top-[2.5px] size-1.5 rounded-full bg-brand" style={delay} />
      </div>
    </div>
  );
}

export function HowItWorks() {
  const t = useT();
  return (
    <Section id="how-it-works" index="02" kicker={t('landing.how.kicker')} title={t('landing.how.title')} lead={t('landing.how.lead')}>
      <Reveal>
        <ol className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_2.5rem_minmax(0,1fr)_2.5rem_minmax(0,1fr)_2.5rem_minmax(0,1fr)]" aria-label={t('landing.how.diagramLabel')}>
          {STAGES.map((s, i) => (
            <Fragment key={s.id}>
              <li
                className={cx(
                  'flex flex-col rounded-lg border bg-ink-900 p-5',
                  i === STAGES.length - 1 ? 'border-brand/40' : 'border-ink-700',
                )}
              >
                <span className="font-mono text-[11px] text-ink-400">
                  <span className="text-brand">{String(i + 1).padStart(2, '0')}</span> / {t(`landing.how.${s.id}.where`)}
                </span>
                <h3 className="mt-3 text-base font-semibold text-ink-100">{t(`landing.how.${s.id}.title`)}</h3>
                <p className="mt-2 flex-1 text-sm leading-relaxed text-ink-300">{t(`landing.how.${s.id}.body`)}</p>
                <code className="mt-4 block truncate rounded bg-ink-950 px-2 py-1.5 font-mono text-[11px] text-ink-400" title={s.code}>
                  {s.code}
                </code>
              </li>
              {i < STAGES.length - 1 && (
                <li aria-hidden="true" className="list-none">
                  <Connector index={i} />
                </li>
              )}
            </Fragment>
          ))}
        </ol>
      </Reveal>

      <Reveal className="mt-10 grid gap-4 md:grid-cols-3">
        {(['loopback', 'engine', 'async'] as const).map((k) => (
          <div key={k} className="rounded-lg border border-ink-800 p-5">
            <p className="font-mono text-xs text-brand">{t(`landing.how.note.${k}.title`)}</p>
            <p className="mt-2 text-sm leading-relaxed text-ink-300">{t(`landing.how.note.${k}.body`)}</p>
          </div>
        ))}
      </Reveal>

      <p className="mt-8 text-sm text-ink-400">
        {t('landing.how.more')}{' '}
        <ExternalLink href={DOCS.architecture} className="font-mono text-brand underline-offset-4 hover:underline">
          docs/architecture.md
        </ExternalLink>
      </p>
    </Section>
  );
}
