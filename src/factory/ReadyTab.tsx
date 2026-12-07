import { useMemo, useState } from 'react';
import { cx } from '../app/ui.tsx';
import { channelColor } from './roles.ts';
import { useChannels } from './channelStore.ts';
import { DEMO_CHANNELS } from './roles.ts';
import { clearSchedule, formatSchedule, setSchedule, uploadAt, useSchedules, DEFAULT_PREMIERE, type Schedule, type Visibility } from './schedule.ts';
import { AUDIT_PASS, DEMO_VIDEOS, isApproved, type DemoVideo, type ReadyState } from './videos.ts';

type Filter = 'todos' | ReadyState;
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'todos', label: 'Todos' },
  { id: 'programado', label: 'Programados' },
  { id: 'aguardando', label: 'Aguardando você' },
  { id: 'publicado', label: 'Publicados' },
];

const STATE_LABEL: Record<ReadyState, string> = {
  programado: 'Programado',
  aguardando: 'Aguardando você',
  publicado: 'Publicado',
};

const fmt = (n: number) => n.toFixed(1).replace('.', ',');

export function ReadyTab() {
  const [filter, setFilter] = useState<Filter>('todos');
  const [open, setOpen] = useState<string | null>(null);

  const groups = useMemo(() => {
    const m = new Map<string, DemoVideo[]>();
    for (const v of DEMO_VIDEOS) {
      if (filter !== 'todos' && v.state !== filter) continue;
      m.set(v.channel, [...(m.get(v.channel) ?? []), v]);
    }
    return [...m.entries()];
  }, [filter]);

  return (
    <div className="py-2">
      <p className="mx-3 mb-2 rounded border border-dashed border-state-waiting/60 px-2 py-1 font-mono text-[10px] text-state-waiting">
        SIMULADO · exemplos de como os vídeos prontos aparecem
      </p>
      <div className="flex flex-wrap gap-1.5 px-3 pb-2" role="group" aria-label="Filtro de vídeos">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            aria-pressed={filter === f.id}
            className={cx(
              'rounded-full border px-2.5 py-1 text-[11px]',
              filter === f.id ? 'border-brand/60 bg-brand/10 text-brand' : 'border-ink-700 text-ink-300 hover:text-ink-100',
            )}
          >
            {f.label}
          </button>
        ))}
      </div>
      {groups.length === 0 && <p className="px-3 py-4 text-sm text-ink-400">Nenhum vídeo neste filtro.</p>}
      {groups.map(([channel, videos]) => (
        <section key={channel} className="mb-2 px-2" aria-label={channel}>
          <div
            className="flex items-center gap-2 rounded-t-md border border-b-0 border-ink-800 bg-ink-850 px-3 py-1.5"
            style={{ borderLeft: `3px solid ${channelColor(channel)}` }}
          >
            <h3 className="truncate text-xs font-semibold text-ink-100">{channel}</h3>
            <span className="ml-auto font-mono text-[10px] text-ink-400">{videos.length} prontos</span>
          </div>
          <ul className="divide-y divide-ink-800 rounded-b-md border border-ink-800 bg-ink-850/60">
            {videos.map((v) => (
              <VideoRow key={v.id} v={v} open={open === v.id} onToggle={() => setOpen(open === v.id ? null : v.id)} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function VideoRow({ v, open, onToggle }: { v: DemoVideo; open: boolean; onToggle: () => void }) {
  const ok = isApproved(v);
  const schedules = useSchedules();
  const sched = schedules[v.id];
  const [menu, setMenu] = useState(false);
  const [form, setForm] = useState(false);
  return (
    <li className="relative">
      <button
        type="button"
        onClick={() => setMenu((m) => !m)}
        aria-label={`Opções de ${v.title}`}
        aria-expanded={menu}
        className="absolute top-2 right-1.5 z-10 grid size-8 place-items-center rounded text-lg leading-none text-ink-300 hover:bg-ink-800 hover:text-ink-100"
      >
        ⋮
      </button>
      {menu && (
        <div role="menu" className="absolute top-10 right-2 z-20 rounded-md border border-ink-700 bg-ink-900 py-1 shadow-xl shadow-black/60">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(false);
              setForm(true);
            }}
            className="block w-full px-3 py-2 text-left text-sm text-ink-100 hover:bg-ink-800"
          >
            Programar postagem
          </button>
          {sched && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(false);
                clearSchedule(v.id);
              }}
              className="block w-full px-3 py-2 text-left text-sm text-state-error hover:bg-ink-800"
            >
              Cancelar programação
            </button>
          )}
        </div>
      )}
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-2.5 py-2.5 pr-10 pl-3 text-left hover:bg-ink-800">
        <span
          aria-hidden="true"
          className="mt-0.5 grid size-10 shrink-0 place-items-center rounded bg-ink-700 font-mono text-[10px] text-ink-300"
        >
          CAPA
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-ink-100">{v.title}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px]">
            <span className={ok ? 'text-state-available' : 'text-state-waiting'}>
              {ok ? '✓' : '⚠'} {fmt(v.score)}
            </span>
            <span className="text-ink-400">{sched ? 'Programado' : STATE_LABEL[v.state]}</span>
            <span className="text-ink-400">
              {sched ? `${sched.visibility === 'publico' ? 'Estreia' : 'Privado, envio'}: ${formatSchedule(sched)}${sched.channelName ? ` · ${sched.channelName}` : ''}` : v.publishAt ? `Postagem: ${v.publishAt}` : 'Sem data'}
            </span>
          </span>
        </span>
      </button>
      {form && <ScheduleForm v={v} initial={sched} onClose={() => setForm(false)} />}
      {open && <VideoDetail v={v} ok={ok} />}
    </li>
  );
}

function ScheduleForm({ v, initial, onClose }: { v: DemoVideo; initial?: Schedule; onClose: () => void }) {
  const [date, setDate] = useState(initial?.date ?? '');
  const [time, setTime] = useState(initial?.time ?? DEFAULT_PREMIERE);
  const [vis, setVis] = useState<Visibility>(initial?.visibility ?? 'publico');
  const userChannels = useChannels();
  const options = [...DEMO_CHANNELS.map((c) => ({ id: c.id, name: c.name })), ...userChannels.map((c) => ({ id: c.id, name: c.name }))];
  const [channelId, setChannelId] = useState(initial?.channelId ?? options.find((o) => o.name === v.channel)?.id ?? '');
  const [error, setError] = useState('');
  const blocked = v.issues.some((i) => i.sev === 'grave');
  const input = 'w-full rounded-md border border-ink-700 bg-ink-850 px-2.5 py-2 text-sm text-ink-100 focus:border-brand focus:outline-none';
  const lab = 'mb-1 block font-mono text-[10px] tracking-wide text-ink-400 uppercase';
  const save = () => {
    if (!date) return setError('Escolha a data.');
    if (!time) return setError('Escolha o horário.');
    if (!channelId) return setError('Escolha o canal do YouTube.');
    const r = setSchedule(v.id, { date, time, visibility: vis, channelId, channelName: options.find((o) => o.id === channelId)?.name }, {
      hasGraveIssue: blocked,
      channelConnected: (id) => !id.startsWith('demo:'),
    });
    if (!r.ok) return setError(r.error ?? 'Não foi possível programar.');
    onClose();
  };
  return (
    <form
      className="space-y-3 border-t border-ink-800 bg-ink-900/80 px-3 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <p className="font-mono text-xs text-brand">&gt; programar postagem</p>
      {blocked && <p className="text-[11px] text-state-waiting">Este vídeo tem erro grave pendente do Auditor. Revise antes de postar.</p>}
      <fieldset>
        <legend className={lab}>Canal que vai receber o vídeo</legend>
        <div className="flex flex-wrap gap-1.5">
          {options.map((o) => (
            <label key={o.id} className={cx('cursor-pointer rounded-full border px-3 py-1.5 text-xs', channelId === o.id ? 'border-brand/60 bg-brand/10 text-brand' : 'border-ink-700 text-ink-300')}>
              <input type="radio" name={`canal-${v.id}`} className="sr-only" checked={channelId === o.id} onChange={() => setChannelId(o.id)} />
              {o.name}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className={lab}>Visibilidade</legend>
        <div className="flex gap-2">
          {(['publico', 'privado'] as const).map((o) => (
            <label key={o} className={cx('flex-1 cursor-pointer rounded-md border px-2.5 py-2 text-center text-sm', vis === o ? 'border-brand/60 bg-brand/10 text-brand' : 'border-ink-700 text-ink-300')}>
              <input type="radio" name={`vis-${v.id}`} className="sr-only" checked={vis === o} onChange={() => setVis(o)} />
              {o === 'publico' ? 'Público (estreia programada)' : 'Privado'}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className={lab}>Data da estreia</span>
          <input type="date" className={input} value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          <span className={lab}>Estreia (horário)</span>
          <input type="time" className={input} value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      </div>
      {date && time && (
        <p className="rounded-md border border-ink-700 bg-ink-850 px-2.5 py-2 text-[11px] leading-snug text-ink-300">
          {vis === 'publico' ? (
            <>
              O Publicador envia o vídeo ao YouTube às <b className="text-ink-100">{uploadAt({ date, time }).time}</b>
              {uploadAt({ date, time }).date !== date ? ' (um dia antes)' : ''}, 1 hora antes, e usa a opção <b className="text-ink-100">Programar</b> do YouTube. O vídeo fica privado e vira público sozinho às <b className="text-ink-100">{time}</b>.
            </>
          ) : (
            <>O Publicador envia o vídeo e ele <b className="text-ink-100">fica privado</b>. Você libera quando quiser.</>
          )}
        </p>
      )}
      <p className="text-[11px] leading-snug text-ink-400">
        Por enquanto a programação fica salva só neste aparelho; o envio ao YouTube vem depois.
      </p>
      {error && (
        <p role="alert" className="text-xs text-state-error">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button type="button" onClick={onClose} className="rounded-md border border-ink-700 px-3 py-2 text-sm text-ink-300 hover:text-ink-100">
          Cancelar
        </button>
        <button type="submit" className="flex-1 rounded-md border border-brand/60 bg-brand/10 px-3 py-2 text-sm font-medium text-brand hover:bg-brand/20">
          Salvar programação
        </button>
      </div>
    </form>
  );
}

function copy(text: string) {
  try {
    void navigator.clipboard?.writeText(text);
  } catch {
    /* sem permissão: ignora */
  }
}

function VideoDetail({ v, ok }: { v: DemoVideo; ok: boolean }) {
  const sev = { grave: 'text-state-error', medio: 'text-state-waiting', leve: 'text-ink-300' } as const;
  return (
    <div className="space-y-3 border-t border-ink-800 bg-ink-900/60 px-3 py-3 text-xs text-ink-200">
      <div>
        <p className="font-mono text-[10px] tracking-wide text-ink-400 uppercase">Título</p>
        <p className="mt-0.5 text-sm text-ink-100">{v.title}</p>
        <button type="button" onClick={() => copy(v.title)} className="mt-1 font-mono text-[11px] text-brand hover:underline">
          copiar título
        </button>
      </div>
      <div>
        <p className="font-mono text-[10px] tracking-wide text-ink-400 uppercase">Descrição</p>
        <p className="mt-0.5 whitespace-pre-line">{v.description}</p>
        <button type="button" onClick={() => copy(v.description)} className="mt-1 font-mono text-[11px] text-brand hover:underline">
          copiar descrição
        </button>
      </div>
      <p>
        <span className="font-mono text-[10px] tracking-wide text-ink-400 uppercase">Tags </span>
        {v.tags.join(', ')}
      </p>
      <div>
        <p className="font-mono text-[10px] tracking-wide text-ink-400 uppercase">
          Nota do Auditor · {fmt(v.score)} / 10 · volta {v.rounds} de 10
        </p>
        <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
          {v.parts.map((p) => (
            <li key={p.label} className="flex justify-between">
              <span>{p.label}</span>
              <span>{fmt(p.score)}</span>
            </li>
          ))}
        </ul>
        <p className={cx('mt-1.5 text-[11px]', ok ? 'text-state-available' : 'text-state-waiting')}>
          {ok ? `Aprovado (mínimo ${fmt(AUDIT_PASS)}, sem erro grave).` : 'Revisão manual: o Auditor chegou ao limite de voltas.'}
        </p>
        {v.issues.length > 0 && (
          <ul className="mt-1.5 space-y-1">
            {v.issues.map((i, n) => (
              <li key={n} className="font-mono text-[11px]">
                <span className={sev[i.sev]}>[{i.sev.toUpperCase()}]</span> {i.at} · {i.text}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {['Alterar data', 'Devolver ao agente', 'Aprovar', 'Baixar tudo'].map((b) => (
          <button
            key={b}
            type="button"
            disabled
            title="Disponível quando o servidor da fábrica estiver ativo"
            className="rounded border border-ink-700 px-2 py-1 text-[11px] text-ink-400 opacity-60"
          >
            {b}
          </button>
        ))}
      </div>
    </div>
  );
}
