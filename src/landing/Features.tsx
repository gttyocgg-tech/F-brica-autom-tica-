import type { ReactNode } from 'react';
import { useT } from '../i18n/index.ts';
import { IconBolt, IconCamera, IconCode, IconLanguages, IconLayers, IconPlay, IconShield, IconSignal, IconUsers } from './icons.tsx';
import { Reveal, Section } from './ui.tsx';

const FEATURES: { id: string; icon: ReactNode }[] = [
  { id: 'realtime', icon: <IconBolt /> },
  { id: 'characters', icon: <IconUsers /> },
  { id: 'states', icon: <IconSignal /> },
  { id: 'sessions', icon: <IconLayers /> },
  { id: 'privacy', icon: <IconShield /> },
  { id: 'demo', icon: <IconPlay /> },
  { id: 'camera', icon: <IconCamera /> },
  { id: 'i18n', icon: <IconLanguages /> },
  { id: 'open', icon: <IconCode /> },
];

export function Features() {
  const t = useT();
  return (
    <Section id="features" index="01" kicker={t('landing.features.kicker')} title={t('landing.features.title')} lead={t('landing.features.lead')}>
      <ul className="grid gap-px overflow-hidden rounded-xl border border-ink-800 bg-ink-800 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((f, i) => (
          <li key={f.id} className="bg-ink-950">
            <Reveal className="h-full" delay={(i % 3) * 60}>
              <article className="group h-full p-6 transition-colors hover:bg-ink-900 sm:p-7">
                <div className="flex items-center justify-between">
                  <span className="inline-flex size-9 items-center justify-center rounded-md border border-ink-700 text-brand transition-colors group-hover:border-brand/40">
                    {f.icon}
                  </span>
                  <span className="font-mono text-[11px] text-ink-400">{String(i + 1).padStart(2, '0')}</span>
                </div>
                <h3 className="mt-5 text-lg font-semibold tracking-tight text-ink-100">{t(`landing.features.${f.id}.title`)}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-300">{t(`landing.features.${f.id}.body`)}</p>
              </article>
            </Reveal>
          </li>
        ))}
      </ul>
    </Section>
  );
}
