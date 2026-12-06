import type { AgentState } from '../../shared/protocol.ts';
import { useT } from '../i18n/index.ts';
import { IconArrowUpRight } from './icons.tsx';
import { DOCS } from './links.ts';
import { buttonClass, CodeBlock, ExternalLink, InlineCode, Reveal, Section, StatePill } from './ui.tsx';

/** Hook event → office state, mirrors docs/claude-code-integration.md and shared/engine.ts. */
const MAPPING: { events: string[]; states: AgentState[]; noteKey: string }[] = [
  { events: ['SessionStart'], states: ['available'], noteKey: 'landing.claude.map.sessionStart' },
  { events: ['UserPromptSubmit', 'PreToolUse', 'PostToolUse'], states: ['working'], noteKey: 'landing.claude.map.working' },
  { events: ['SubagentStart'], states: ['working'], noteKey: 'landing.claude.map.subagentStart' },
  { events: ['PermissionRequest', 'Notification'], states: ['waiting'], noteKey: 'landing.claude.map.waiting' },
  { events: ['Stop', 'SubagentStop'], states: ['done', 'available'], noteKey: 'landing.claude.map.stop' },
  { events: ['PostToolUseFailure'], states: ['working'], noteKey: 'landing.claude.map.toolFailure' },
  { events: ['StopFailure'], states: ['error'], noteKey: 'landing.claude.map.stopFailure' },
  { events: ['SessionEnd'], states: ['disconnected'], noteKey: 'landing.claude.map.sessionEnd' },
  { events: [], states: ['unknown'], noteKey: 'landing.claude.map.unknown' },
];

const SENT_FIELDS = [
  'hook_event_name',
  'session_id',
  'cwd',
  'agent_id',
  'agent_type',
  'tool_name',
  'tool_use_id',
  'source / reason',
  'notification_type',
  'permission_mode',
  'is_interrupt',
  'model',
  'session_title',
  'error_kind',
  'tool_detail',
];

const NEVER_SENT = ['prompts', 'toolInputs', 'outputs', 'messages', 'transcripts', 'errors'] as const;
const LIMITS = ['thinking', 'killed', 'ordering', 'titles', 'newSession', 'node'] as const;

export function ClaudeCode() {
  const t = useT();
  return (
    <Section id="claude-code" index="04" kicker={t('landing.claude.kicker')} title={t('landing.claude.title')} lead={t('landing.claude.lead')}>
      <div className="grid gap-10 lg:grid-cols-2 lg:gap-14">
        {/* What gets installed + scopes */}
        <Reveal className="min-w-0">
          <h3 className="text-lg font-semibold tracking-tight text-ink-100">{t('landing.claude.installed.title')}</h3>
          <ul className="mt-4 space-y-3 text-sm leading-relaxed text-ink-300">
            <li className="flex gap-2">
              <span className="font-mono text-brand" aria-hidden="true">›</span>
              <span>
                {t('landing.claude.installed.script')} <InlineCode>~/.agent-office-3d/bin/claude-code-hook.mjs</InlineCode>
              </span>
            </li>
            <li className="flex gap-2">
              <span className="font-mono text-brand" aria-hidden="true">›</span>
              <span>{t('landing.claude.installed.entries')}</span>
            </li>
            <li className="flex gap-2">
              <span className="font-mono text-brand" aria-hidden="true">›</span>
              <span>
                {t('landing.claude.installed.config')} <InlineCode>~/.agent-office-3d/config.json</InlineCode>
              </span>
            </li>
            <li className="flex gap-2">
              <span className="font-mono text-brand" aria-hidden="true">›</span>
              <span>{t('landing.claude.installed.backups')}</span>
            </li>
          </ul>

          <div className="mt-8 overflow-x-auto rounded-lg border border-ink-700">
            <table className="w-full min-w-[26rem] text-left text-sm">
              <caption className="sr-only">{t('landing.claude.scopes.caption')}</caption>
              <thead className="bg-ink-900 font-mono text-[11px] tracking-wide text-ink-400 uppercase">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">{t('landing.claude.scopes.scope')}</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">{t('landing.claude.scopes.file')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-800">
                <tr>
                  <th scope="row" className="px-4 py-3 font-normal text-ink-100">{t('landing.claude.scopes.user')}</th>
                  <td className="px-4 py-3 font-mono text-xs text-ink-300">~/.claude/settings.json</td>
                </tr>
                <tr>
                  <th scope="row" className="px-4 py-3 font-normal text-ink-100">{t('landing.claude.scopes.project')}</th>
                  <td className="px-4 py-3 font-mono text-xs text-ink-300">&lt;project&gt;/.claude/settings.local.json</td>
                </tr>
                <tr>
                  <th scope="row" className="px-4 py-3 font-normal text-ink-100">{t('landing.claude.scopes.skip')}</th>
                  <td className="px-4 py-3 font-mono text-xs text-ink-400">{t('landing.claude.scopes.skipFile')}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <h3 className="mt-10 text-lg font-semibold tracking-tight text-ink-100">{t('landing.claude.uninstall.title')}</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-300">{t('landing.claude.uninstall.body')}</p>
          <CodeBlock
            className="mt-4"
            title="agent-office-3d"
            lines={['npm run hooks:uninstall', '# or remove everything Agent Office 3D installed:', 'npm run uninstall']}
          />
        </Reveal>

        {/* State mapping */}
        <Reveal className="min-w-0">
          <h3 className="text-lg font-semibold tracking-tight text-ink-100">{t('landing.claude.map.title')}</h3>
          <div className="mt-4 overflow-x-auto rounded-lg border border-ink-700">
            <table className="w-full min-w-[30rem] text-left text-sm">
              <caption className="sr-only">{t('landing.claude.map.caption')}</caption>
              <thead className="bg-ink-900 font-mono text-[11px] tracking-wide text-ink-400 uppercase">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">{t('landing.claude.map.event')}</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">{t('landing.claude.map.state')}</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">{t('landing.claude.map.effect')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-800">
                {MAPPING.map((row) => (
                  <tr key={row.noteKey} className="align-top">
                    <th scope="row" className="px-4 py-3 font-normal">
                      {row.events.length ? (
                        <span className="flex flex-col gap-1 font-mono text-xs text-ink-100">
                          {row.events.map((e) => (
                            <span key={e}>{e}</span>
                          ))}
                        </span>
                      ) : (
                        <span className="font-mono text-xs text-ink-400">{t('landing.claude.map.noEvents')}</span>
                      )}
                    </th>
                    <td className="px-4 py-3">
                      <span className="flex flex-col items-start gap-1">
                        {row.states.map((s) => (
                          <StatePill key={s} state={s} />
                        ))}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs leading-relaxed text-ink-300">{t(row.noteKey)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Reveal>
      </div>

      {/* Privacy */}
      <Reveal className="mt-14 grid gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-brand/30 bg-ink-900 p-6">
          <h3 className="text-base font-semibold text-ink-100">{t('landing.claude.privacy.sentTitle')}</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-300">{t('landing.claude.privacy.sentBody')}</p>
          <ul className="mt-4 flex flex-wrap gap-1.5" aria-label={t('landing.claude.privacy.sentTitle')}>
            {SENT_FIELDS.map((f) => (
              <li key={f} className="rounded border border-ink-700 bg-ink-950 px-1.5 py-0.5 font-mono text-[11px] text-ink-200">
                {f}
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs leading-relaxed text-ink-400">{t('landing.claude.privacy.detailNote')}</p>
        </div>
        <div className="rounded-lg border border-ink-700 p-6">
          <h3 className="text-base font-semibold text-ink-100">{t('landing.claude.privacy.neverTitle')}</h3>
          <ul className="mt-4 space-y-2 text-sm text-ink-300">
            {NEVER_SENT.map((k) => (
              <li key={k} className="flex gap-2">
                <span className="font-mono text-state-error" aria-hidden="true">✕</span>
                <span>{t(`landing.claude.privacy.never.${k}`)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs leading-relaxed text-ink-400">{t('landing.claude.privacy.transport')}</p>
        </div>
      </Reveal>

      {/* Limitations */}
      <Reveal className="mt-14">
        <h3 className="text-lg font-semibold tracking-tight text-ink-100">{t('landing.claude.limits.title')}</h3>
        <ul className="mt-4 grid gap-x-10 gap-y-3 text-sm leading-relaxed text-ink-300 md:grid-cols-2">
          {LIMITS.map((k) => (
            <li key={k} className="flex gap-2">
              <span className="font-mono text-ink-500" aria-hidden="true">—</span>
              <span>{t(`landing.claude.limits.${k}`)}</span>
            </li>
          ))}
        </ul>
      </Reveal>

      <div className="mt-10">
        <ExternalLink href={DOCS.claudeCode} className={buttonClass('secondary')}>
          {t('landing.claude.docs')}
          <IconArrowUpRight size={15} />
        </ExternalLink>
      </div>
    </Section>
  );
}
