import { useT } from '../i18n/index.ts';
import { IconPlus } from './icons.tsx';
import { Reveal, Section } from './ui.tsx';

export const FAQ_IDS = ['cost', 'privacy', 'performance', 'windows', 'unknown', 'demo', 'providers', 'uninstall'] as const;

export function Faq() {
  const t = useT();
  return (
    <Section id="faq" index="05" kicker={t('landing.faq.kicker')} title={t('landing.faq.title')}>
      <Reveal>
        <div className="divide-y divide-ink-800 border-y border-ink-800">
          {FAQ_IDS.map((id) => (
            <details key={id} className="ao-faq group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-left text-base font-medium text-ink-100 transition-colors hover:text-brand sm:text-lg">
                <span>{t(`landing.faq.${id}.q`)}</span>
                <span className="ao-faq-icon inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-ink-700 text-ink-300 transition-transform duration-200">
                  <IconPlus size={14} />
                </span>
              </summary>
              <p className="max-w-3xl pb-6 text-sm leading-relaxed text-ink-300 sm:text-base">{t(`landing.faq.${id}.a`)}</p>
            </details>
          ))}
        </div>
      </Reveal>
    </Section>
  );
}
