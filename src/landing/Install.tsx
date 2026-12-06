import type { ReactNode } from 'react';
import { useT } from '../i18n/index.ts';
import { IconTerminal, IconWindows } from './icons.tsx';
import { DOCS, REPO_URL } from './links.ts';
import { CodeBlock, ExternalLink, InlineCode, Reveal, Section } from './ui.tsx';

const STEPS: { id: string; lines: string[] }[] = [
  {
    id: 'clone',
    lines: [`git clone ${REPO_URL}.git`, 'cd agent-office-3d', 'npm install'],
  },
  { id: 'setup', lines: ['npm run setup'] },
  { id: 'start', lines: ['npm start'] },
  { id: 'session', lines: ['# in any project folder, in another terminal', 'claude'] },
];

const COMMANDS: { cmd: string; key: string }[] = [
  { cmd: 'npm run hooks:status', key: 'landing.install.cmd.status' },
  { cmd: 'npm run hooks:install -- --scope project --project <path-to-your-project>', key: 'landing.install.cmd.install' },
  { cmd: 'npm run hooks:uninstall', key: 'landing.install.cmd.uninstallHooks' },
  { cmd: 'npm run uninstall', key: 'landing.install.cmd.uninstall' },
  { cmd: 'npm run simulate', key: 'landing.install.cmd.simulate' },
  { cmd: 'npm run dev', key: 'landing.install.cmd.dev' },
];

function Requirement({ name, children }: { name: string; children: ReactNode }) {
  return (
    <li className="flex items-baseline justify-between gap-4 border-b border-ink-800 py-2.5 last:border-b-0">
      <span className="text-sm text-ink-200">{name}</span>
      <span className="text-right font-mono text-xs text-ink-400">{children}</span>
    </li>
  );
}

export function Install() {
  const t = useT();
  return (
    <Section id="install" index="03" kicker={t('landing.install.kicker')} title={t('landing.install.title')} lead={t('landing.install.lead')}>
      <div className="grid gap-12 lg:grid-cols-[1fr_20rem] lg:gap-16">
        <ol className="min-w-0 space-y-10">
          {STEPS.map((step, i) => (
            <li key={step.id}>
              <Reveal className="grid grid-cols-[2.25rem_1fr] gap-x-4">
                <span
                  className="flex size-9 items-center justify-center rounded-md border border-ink-700 bg-ink-900 font-mono text-sm text-brand"
                  aria-hidden="true"
                >
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <h3 className="pt-1.5 text-lg font-semibold tracking-tight text-ink-100">
                    <span className="sr-only">{t('landing.install.step', { n: i + 1 })}: </span>
                    {t(`landing.install.${step.id}.title`)}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-ink-300">{t(`landing.install.${step.id}.body`)}</p>
                  <CodeBlock className="mt-4" lines={step.lines} title={step.id === 'session' ? 'claude code' : 'agent-office-3d'} />
                  {step.id === 'setup' && (
                    <ul className="mt-4 space-y-1.5 text-sm text-ink-300">
                      {(['user', 'project', 'skip'] as const).map((scope) => (
                        <li key={scope} className="flex gap-2">
                          <span className="font-mono text-brand" aria-hidden="true">
                            ›
                          </span>
                          <span>{t(`landing.install.setup.scope.${scope}`)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {step.id === 'start' && <p className="mt-3 text-xs leading-relaxed text-ink-400">{t('landing.install.start.note')}</p>}
                </div>
              </Reveal>
            </li>
          ))}
        </ol>

        <aside className="min-w-0 space-y-6" aria-label={t('landing.install.asideLabel')}>
          <Reveal className="rounded-lg border border-ink-700 bg-ink-900 p-5">
            <h3 className="font-mono text-xs tracking-wide text-ink-400 uppercase">{t('landing.install.req.title')}</h3>
            <ul className="mt-3">
              <Requirement name="Node.js">&gt;= 20.19</Requirement>
              <Requirement name="Git">{t('landing.install.req.any')}</Requirement>
              <Requirement name="Claude Code">&gt;= 2.1 · {t('landing.install.req.liveOnly')}</Requirement>
              <Requirement name={t('landing.install.req.browser')}>WebGL</Requirement>
            </ul>
          </Reveal>

          <Reveal className="rounded-lg border border-ink-700 bg-ink-900 p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-100">
              <IconWindows size={16} className="text-brand" />
              {t('landing.install.win.title')}
            </h3>
            <ul className="mt-3 space-y-3 text-sm leading-relaxed text-ink-300">
              <li>{t('landing.install.win.shells')}</li>
              <li>
                {t('landing.install.win.policy')} <InlineCode>npm.cmd run setup</InlineCode>
              </li>
              <li>{t('landing.install.win.node')}</li>
              <li>{t('landing.install.win.firewall')}</li>
            </ul>
          </Reveal>

          <Reveal className="rounded-lg border border-ink-800 p-5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-100">
              <IconTerminal size={16} className="text-brand" />
              {t('landing.install.more.title')}
            </h3>
            <dl className="mt-3 space-y-3">
              {COMMANDS.map((c) => (
                <div key={c.cmd}>
                  <dt className="font-mono text-[12px] break-all text-ink-100">{c.cmd}</dt>
                  <dd className="mt-0.5 text-xs text-ink-400">{t(c.key)}</dd>
                </div>
              ))}
            </dl>
            <ExternalLink href={DOCS.installation} className="mt-4 inline-block font-mono text-xs text-brand underline-offset-4 hover:underline">
              docs/installation.md
            </ExternalLink>
            <span className="mx-2 text-ink-600">·</span>
            <ExternalLink href={DOCS.troubleshooting} className="inline-block font-mono text-xs text-brand underline-offset-4 hover:underline">
              docs/troubleshooting.md
            </ExternalLink>
          </Reveal>
        </aside>
      </div>
    </Section>
  );
}
