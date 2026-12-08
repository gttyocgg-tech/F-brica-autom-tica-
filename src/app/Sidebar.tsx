import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AgentSnapshot } from '../../shared/protocol.ts';
import { useT } from '../i18n/index.ts';
import { useOfficeStore, type DataMode } from '../state/store.ts';
import { activityText, formatAgo, formatClock, shortSession } from './format.ts';
import { activityMatches, groupAgents } from './grouping.ts';
import { ReadyTab } from '../factory/ReadyTab.tsx';
import { getAdminToken } from '../factory/keysApi.ts';
import { criarCanal, diagnostico, listar, PainelError, refazerIdentidade, resumoDaEquipe, verIdentidade, type DCanal, type DItem, type PIdentidade } from '../factory/productionApi.ts';
import { NewChannelDialog } from '../factory/NewChannelDialog.tsx';
import { IaApis } from '../factory/IaApis.tsx';
import { removeChannel, useChannels } from '../factory/channelStore.ts';
import { channelColor } from '../factory/roles.ts';
import { DEMO_VIDEOS } from '../factory/videos.ts';
import { trapTabKey, useNow, useRestoreFocus, useStaleLive } from './hooks.ts';
import { lookupMessage } from './messages.ts';
import { IconClose, IconList, IconUsers } from './icons.tsx';
import { Avatar, CommandLine, cx, StaleHint, StateBadge, Tag } from './ui.tsx';

type Tab = 'agents' | 'activity' | 'ready';
const TAB_ORDER: Tab[] = ['agents', 'activity', 'ready'];

/** Drawer mode: delay before closing after a click, so a double click (follow) can still land. */
const DOUBLE_CLICK_MS = 300;

interface SidebarProps {
  mode: DataMode;
  open: boolean;
  /** Desktop: docked column. Otherwise: overlay drawer. */
  docked: boolean;
  onClose: () => void;
}

export function Sidebar({ mode, open, docked, onClose }: SidebarProps) {
  const t = useT();
  const [tab, setTab] = useState<Tab>('agents');
  const [newChannel, setNewChannel] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const stale = useStaleLive();

  const modal = open && !docked;
  // Drawer: give focus back to the toggle (or whatever had it) when it closes.
  useRestoreFocus(modal);
  // Drawer: move focus inside when opened (keyboard / screen reader users).
  useEffect(() => {
    if (open && !docked) panelRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, [open, docked]);

  if (!open) return null;

  const content = (
    <aside
      ref={panelRef}
      id="office-sidebar"
      aria-label={t('app.sidebar.label')}
      // Phones/tablets: a modal drawer over the office, so Tab stays inside it.
      role={docked ? undefined : 'dialog'}
      aria-modal={docked ? undefined : true}
      onKeyDown={docked ? undefined : (e) => trapTabKey(e, panelRef.current)}
      className={cx(
        'flex min-h-0 flex-col border-ink-700 bg-ink-900',
        // Drawer is positioned inside the office area (below the top bar and the DEMO banner),
        // so the banner stays visible on every viewport size.
        docked ? 'w-80 shrink-0 border-r' : 'absolute inset-y-0 left-0 z-[60] w-[min(22rem,88vw)] border-r shadow-2xl shadow-black/70',
      )}
    >
      <div className="flex items-center gap-1 border-b border-ink-700 px-2 pt-2">
        <div role="tablist" aria-label={t('app.sidebar.label')} className="flex flex-1 gap-1">
          <TabButton id="agents" current={tab} onSelect={setTab} icon={<IconUsers size={14} />} label={t('app.tabs.agents')} />
          <TabButton id="activity" current={tab} onSelect={setTab} icon={<IconList size={14} />} label={t('app.tabs.activity')} />
          <TabButton id="ready" current={tab} onSelect={setTab} icon={<IconList size={14} />} label="Prontos" />
        </div>
        {!docked && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t('app.sidebar.hide')}
            className="mb-1 rounded p-1.5 text-ink-300 hover:text-ink-100"
          >
            <IconClose size={16} />
          </button>
        )}
      </div>
      {stale && <StaleHint className="border-b border-state-error/30 px-3 py-2" />}
      <div
        role="tabpanel"
        id={`office-tab-${tab}`}
        aria-labelledby={`office-tabbtn-${tab}`}
        className={cx('min-h-0 flex-1 overflow-y-auto overscroll-contain', stale && 'opacity-60 saturate-50')}
      >
        {tab === 'agents' ? (
          <AgentsTab mode={mode} onPicked={docked ? undefined : onClose} onNewChannel={() => setNewChannel(true)} />
        ) : tab === 'ready' ? (
          <ReadyTab />
        ) : (
          <ActivityTab mode={mode} onPicked={docked ? undefined : onClose} />
        )}
      </div>
      {newChannel && <NewChannelDialog onClose={() => setNewChannel(false)} />}
    </aside>
  );

  if (docked) return content;
  return (
    <>
      <div className="absolute inset-0 z-[55] bg-ink-950/70" aria-hidden="true" onClick={onClose} />
      {content}
    </>
  );
}

function TabButton({ id, current, onSelect, icon, label }: { id: Tab; current: Tab; onSelect: (t: Tab) => void; icon: ReactNode; label: string }) {
  const on = id === current;
  return (
    <button
      type="button"
      role="tab"
      id={`office-tabbtn-${id}`}
      aria-selected={on}
      aria-controls={`office-tab-${id}`}
      tabIndex={on ? 0 : -1}
      onClick={() => onSelect(id)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          const step = e.key === 'ArrowRight' ? 1 : -1;
          const next: Tab = TAB_ORDER[(TAB_ORDER.indexOf(id) + step + TAB_ORDER.length) % TAB_ORDER.length];
          onSelect(next);
          document.getElementById(`office-tabbtn-${next}`)?.focus();
        }
      }}
      className={cx(
        '-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors',
        on ? 'border-brand text-ink-100' : 'border-transparent text-ink-400 hover:text-ink-200',
      )}
    >
      {icon}
      {label}
    </button>
  );
}

/* --------------------------------- Agents --------------------------------- */

function AgentsTab({ mode, onPicked, onNewChannel }: { mode: DataMode; onPicked?: () => void; onNewChannel: () => void }) {
  const t = useT();
  const agentsMap = useOfficeStore((s) => s.agents);
  const filters = useOfficeStore((s) => s.filters);
  const setFilters = useOfficeStore((s) => s.setFilters);
  const now = useNow(1000);
  const agents = useMemo(() => Object.values(agentsMap), [agentsMap]);
  const groups = useMemo(() => groupAgents(agents, filters), [agents, filters]);

  const mine = <MyChannels onNewChannel={onNewChannel} />;
  if (agents.length === 0) {
    return (
      <>
        {mine}
        {mode === 'demo' ? <DemoLoading /> : <LiveEmpty />}
      </>
    );
  }
  if (groups.length === 0) {
    return (
      <div className="p-4 text-sm text-ink-300">
        {mine}
        <p>{t('app.agents.noMatch')}</p>
        <button
          type="button"
          onClick={() => setFilters({ project: null, session: null })}
          className="mt-2 font-mono text-xs text-brand hover:underline"
        >
          {t('app.filters.clear')}
        </button>
      </div>
    );
  }

  return (
    <div className="py-2">
      {mine}
      {groups.map((g) => (
        <section key={g.project ?? '__none'} className="mb-2" aria-label={g.project ?? t('app.agents.unknownProject')}>
          <h3 className="px-2">
            <button
              type="button"
              onClick={() => setFilters({ project: filters.project === g.project ? null : g.project, session: null })}
              aria-pressed={filters.project === g.project}
              title="Tocar para ver só este canal"
              className="flex w-full items-center gap-2 rounded-md border border-ink-800 bg-ink-850 px-3 py-2 text-left hover:bg-ink-800"
              style={{ borderLeft: `3px solid ${channelColor(g.project)}` }}
            >
              <span className="truncate text-sm font-semibold text-ink-100">{g.project ?? t('app.agents.unknownProject')}</span>
              <span className="ml-auto shrink-0 font-mono text-[10px] text-ink-400">
                {DEMO_VIDEOS.filter((v) => v.channel === g.project).length} entregues · {g.agentCount}
              </span>
            </button>
          </h3>
          <ul className="mt-1 space-y-1 px-2">
            {g.sessions.map((s) => (
              <li key={s.sessionId} className="rounded-md border border-ink-800 bg-ink-850/60">
                {s.main ? (
                  <AgentRow agent={s.main} now={now} onPicked={onPicked} />
                ) : (
                  <p className="px-2.5 py-2 font-mono text-[11px] text-ink-400">
                    {t('app.agents.session')} {shortSession(s.sessionId)}
                  </p>
                )}
                {s.subagents.length > 0 && (
                  <ul className="ml-4 border-l border-ink-700 pb-1" aria-label={t('app.detail.subagents')}>
                    {s.subagents.map((sa) => (
                      <li key={sa.key}>
                        <AgentRow agent={sa} now={now} nested onPicked={onPicked} />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Grava a voz do canal no servidor (e cria o canal lá, se ainda não existir). */
async function definirVoz(nome: string, nicho: string) {
  if (!getAdminToken()) {
    window.alert('Entre como administrador em Configurações → Ferramentas primeiro.');
    return;
  }
  const voz = window.prompt(`ID da voz no ElevenLabs para "${nome}":`);
  if (voz === null) return;
  try {
    const r = await criarCanal({ nome, vozId: voz.trim(), nicho });
    window.alert(voz.trim() ? 'Voz salva. O Narrador passa a usar essa voz.' : `Canal ativado no servidor (ainda sem voz). ${resumoDaEquipe(r)}`);
  } catch (e) {
    window.alert(e instanceof PainelError ? e.message : 'Não consegui salvar a voz.');
  }
}

/** Foto de perfil e banner que o Designer criou para o canal (aparecem sozinhos quando ficam prontos). */
function Identidade({ nome }: { nome: string }) {
  const [id, setId] = useState<string | null>(null);
  const [dados, setDados] = useState<PIdentidade | null>(null);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (!getAdminToken()) return;
    let vivo = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ciclo = async (n: number) => {
      try {
        let canal = id;
        if (!canal) {
          canal = (await listar()).canais.find((c) => c.nome.toLowerCase() === nome.toLowerCase())?.id ?? null;
          if (vivo) setId(canal);
        }
        if (!canal) return; // canal ainda só neste aparelho
        const d = await verIdentidade(canal);
        if (!vivo) return;
        setDados(d);
        // enquanto o Designer trabalha, olha de novo a cada 5 s (no máximo ~5 min)
        if (d.estado === 'gerando' && n < 60) timer = setTimeout(() => void ciclo(n + 1), 5000);
      } catch {
        /* sem rede ou sem senha: o cartão só não mostra as imagens */
      }
    };
    void ciclo(0);
    return () => { vivo = false; if (timer) clearTimeout(timer); };
  }, [nome, id]);

  if (!dados || (!dados.perfil && !dados.banner && !dados.estado)) return null;
  const refazer = async () => {
    if (!id) return;
    try {
      await refazerIdentidade(id);
      setMsg('Designer refazendo...');
      setDados({ ...dados, estado: 'gerando', erro: null });
      setTimeout(() => setId(null), 6000); // volta a olhar
    } catch (e) {
      setMsg(e instanceof PainelError ? e.message : 'Não consegui pedir ao Designer.');
    }
  };
  return (
    <span className="mt-1.5 block">
      <span className="flex items-center gap-2">
        {dados.perfil && (
          <a href={dados.perfil.url} target="_blank" rel="noreferrer" aria-label={`Foto de perfil de ${nome}`}>
            <img src={dados.perfil.url} alt="" className="h-12 w-12 rounded-full border border-ink-700 object-cover" />
          </a>
        )}
        {dados.banner && (
          <a href={dados.banner.url} target="_blank" rel="noreferrer" aria-label={`Banner de ${nome}`} className="min-w-0 flex-1">
            <img src={dados.banner.url} alt="" className="h-12 w-full rounded border border-ink-700 object-cover" />
          </a>
        )}
      </span>
      <span className="mt-1 block font-mono text-[10px] text-ink-400">
        {dados.estado === 'gerando' ? 'Designer criando foto de perfil e banner...' : dados.estado === 'erro' ? `Designer não conseguiu: ${dados.erro ?? 'erro'}` : 'Toque na imagem para abrir e baixar.'}
        {dados.estado !== 'gerando' && (
          <button type="button" onClick={() => void refazer()} className="ml-2 underline hover:text-brand">refazer</button>
        )}
        {msg && <span className="ml-1">{msg}</span>}
      </span>
    </span>
  );
}

/** Situação de cada canal no servidor: é lá que os agentes trabalham (no aparelho é só a lista). */
type Situacao = { tipo: 'ok' | 'ativando' | 'aviso' | 'erro'; texto: string };
const tentados = new Set<string>();

function useSituacaoNoServidor(channels: ReturnType<typeof useChannels>) {
  const [sit, setSit] = useState<Record<string, Situacao>>({});
  const chave = channels.map((c) => c.name).join('|');
  useEffect(() => {
    let vivo = true;
    const marcar = (nome: string, s: Situacao) => vivo && setSit((m) => ({ ...m, [nome.toLowerCase()]: s }));
    if (!channels.length) return;
    if (!getAdminToken()) {
      for (const c of channels) marcar(c.name, { tipo: 'aviso', texto: 'Só neste aparelho: entre como administrador (Configurações → Ferramentas) para os agentes trabalharem.' });
      return;
    }
    void (async () => {
      let noServidor: Set<string>;
      try {
        noServidor = new Set((await listar()).canais.map((c) => c.nome.toLowerCase()));
      } catch (e) {
        for (const c of channels) marcar(c.name, { tipo: 'erro', texto: e instanceof PainelError ? e.message : 'Não consegui falar com o servidor.' });
        return;
      }
      for (const c of channels) {
        const k = c.name.toLowerCase();
        if (noServidor.has(k)) { marcar(c.name, { tipo: 'ok', texto: 'No servidor: a equipe trabalha neste canal.' }); continue; }
        if (tentados.has(k)) continue;
        tentados.add(k); // ativa sozinho, uma vez por abertura do painel
        marcar(c.name, { tipo: 'ativando', texto: 'Ativando no servidor...' });
        try {
          const r = await criarCanal({
            nome: c.name, nicho: c.niche, origem: c.origin, idioma: c.language, formato: c.format, minutos: c.minutes, vozEstilo: c.voiceStyle,
            refCanais: c.origin === 'novo' ? c.referenceChannels : '', refThumbs: c.referenceThumbs, ideiaEdicao: c.editingIdea,
          });
          marcar(c.name, { tipo: 'ok', texto: `Ativado no servidor agora. ${resumoDaEquipe(r)}${r.vozOk ? '' : ' Falta a voz: toque em "voz".'}` });
        } catch (e) {
          marcar(c.name, { tipo: 'erro', texto: e instanceof PainelError ? e.message : 'Não consegui ativar no servidor.' });
        }
      }
    })();
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chave]);
  return sit;
}

const COR_SIT: Record<Situacao['tipo'], string> = { ok: 'text-brand', ativando: 'text-ink-400', aviso: 'text-amber-400', erro: 'text-state-error' };

/** Tela "Diagnóstico": cada peça que a esteira precisa, com o que falta e onde ligar. */
function Diagnostico({ onClose }: { onClose: () => void }) {
  const [dados, setDados] = useState<{ itens: DItem[]; canais: DCanal[] } | null>(null);
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(true);
  const carregar = async () => {
    setCarregando(true);
    setErro('');
    try {
      setDados(await diagnostico());
    } catch (e) {
      setErro(e instanceof PainelError ? e.message : 'Não consegui falar com o servidor.');
    }
    setCarregando(false);
  };
  useEffect(() => { void carregar(); }, []);
  const ESTADO: Record<string, string> = { pauta: 'na pauta', roteiro: 'com roteiro', assets: 'com narração e imagens', render: 'montando', auditoria: 'na auditoria', revisao: 'aguardando você', aprovado: 'aprovado', publicado: 'publicado', falhou: 'falhou' };
  return (
    <div className="mt-2 rounded-md border border-ink-700 bg-ink-900 p-3 text-xs" role="region" aria-label="Diagnóstico">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-mono text-brand">&gt; diagnóstico</span>
        <span className="flex gap-2">
          <button type="button" onClick={() => void carregar()} className="text-ink-400 underline hover:text-brand">atualizar</button>
          <button type="button" onClick={onClose} className="text-ink-400 hover:text-ink-100" aria-label="Fechar diagnóstico">✕</button>
        </span>
      </div>
      {carregando && <p className="text-ink-400">Conferindo o servidor...</p>}
      {erro && <p className="text-state-error">{erro}</p>}
      {dados && (
        <>
          <ul className="space-y-1.5">
            {dados.itens.map((i) => (
              <li key={i.id}>
                <span aria-hidden="true">{i.ok ? '✅' : '❌'}</span> <span className="font-semibold text-ink-100">{i.nome}</span>
                <span className={cx('block pl-5', i.ok ? 'text-ink-400' : 'text-state-error')}>{i.detalhe}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 font-mono text-[10px] text-ink-400">CANAIS NO SERVIDOR</p>
          {dados.canais.length === 0 && <p className="text-amber-400">Nenhum canal no servidor ainda: os agentes não têm onde trabalhar.</p>}
          <ul className="mt-1 space-y-2">
            {dados.canais.map((c) => {
              const vids = Object.entries(c.videos).map(([k, n]) => `${n} ${ESTADO[k] ?? k}`).join(', ');
              return (
                <li key={c.id} className="rounded border border-ink-800 p-2">
                  <span className="font-semibold text-ink-100">{c.nome}</span>
                  <span className="block text-ink-400">{c.vozOk ? '✅ voz salva' : '❌ sem voz (toque em "voz" no cartão)'}</span>
                  <span className="block text-ink-400">
                    Ideias: {c.ideias.propostas} esperando você aprovar no chat · {c.ideias.aprovadas} aprovadas · {c.ideias.viraramVideo} viraram vídeo
                  </span>
                  <span className="block text-ink-400">Vídeos: {vids || 'nenhum ainda'}</span>
                  {c.ultimoAviso && <span className="block text-amber-400">Último aviso: {c.ultimoAviso}</span>}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

function MyChannels({ onNewChannel }: { onNewChannel: () => void }) {
  const channels = useChannels();
  const sit = useSituacaoNoServidor(channels);
  const [diag, setDiag] = useState(false);
  const [iaAberta, setIaAberta] = useState(false);
  const fmt = { longo: 'vídeo longo', shorts: 'shorts', ambos: 'longo e shorts' } as const;
  return (
    <section className="mb-3 px-2" aria-label="Meus canais">
      <button
        type="button"
        onClick={onNewChannel}
        className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-brand/60 px-3 py-2 text-sm font-medium text-brand hover:bg-brand/10"
      >
        <span aria-hidden="true">+</span> Canal
      </button>
      <button
        type="button"
        onClick={() => setDiag((d) => !d)}
        className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-ink-700 px-3 py-1.5 text-xs text-ink-300 hover:text-brand"
        aria-expanded={diag}
      >
        Diagnóstico: por que os agentes não trabalham?
      </button>
      {diag && <Diagnostico onClose={() => setDiag(false)} />}
      <button
        type="button"
        onClick={() => setIaAberta((d) => !d)}
        className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-ink-700 px-3 py-1.5 text-xs text-ink-300 hover:text-brand"
        aria-expanded={iaAberta}
      >
        APIs de IA dos agentes
      </button>
      {iaAberta && <IaApis onClose={() => setIaAberta(false)} />}
      {channels.length > 0 && (
        <ul className="mt-2 space-y-1">
          {channels.map((c) => (
            <li
              key={c.id}
              className="flex items-start gap-2 rounded-md border border-ink-800 bg-ink-850 px-3 py-2"
              style={{ borderLeft: `3px solid ${c.color}` }}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink-100">{c.name}</span>
                <span className="block truncate font-mono text-[10px] text-ink-400">
                  {[c.niche, c.language, fmt[c.format]].filter(Boolean).join(' · ')}
                </span>
                {sit[c.name.toLowerCase()] && (
                  <span className={cx('block text-[11px]', COR_SIT[sit[c.name.toLowerCase()].tipo])}>{sit[c.name.toLowerCase()].texto}</span>
                )}
                <Identidade nome={c.name} />
              </span>
              <button
                type="button"
                onClick={() => void definirVoz(c.name, c.niche)}
                className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-ink-400 hover:text-brand"
                aria-label={`Voz de ${c.name}`}
              >
                voz
              </button>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm(`Remover o canal "${c.name}" deste aparelho?`)) removeChannel(c.id);
                }}
                className="shrink-0 rounded px-1.5 py-0.5 text-[11px] text-ink-400 hover:text-state-error"
                aria-label={`Remover ${c.name}`}
              >
                remover
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AgentRow({ agent, now, nested = false, onPicked }: { agent: AgentSnapshot; now: number; nested?: boolean; onPicked?: () => void }) {
  const t = useT();
  const selected = useOfficeStore((s) => s.selectedKey === agent.key);
  const following = useOfficeStore((s) => s.followKey === agent.key);
  const select = useOfficeStore((s) => s.select);
  const follow = useOfficeStore((s) => s.follow);
  const hover = useOfficeStore((s) => s.hover);
  const gone = agent.state === 'disconnected';
  const activityLine = agent.currentTool ?? agent.currentTask;
  const pickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (pickTimer.current) clearTimeout(pickTimer.current);
    },
    [],
  );

  /** Drawer mode: close it (and drop the hover highlight, the row unmounts without mouseleave). */
  const picked = () => {
    if (pickTimer.current) clearTimeout(pickTimer.current);
    pickTimer.current = null;
    hover(null);
    onPicked?.();
  };

  return (
    <button
      type="button"
      // Single click selects; double click selects AND follows with the camera.
      onClick={(e) => {
        select(agent.key);
        if (!onPicked) return;
        // Keyboard activation (detail 0): close the drawer right away.
        if (e.detail === 0) return picked();
        // Mouse/touch: wait a moment so a double click can still land before the drawer closes.
        if (pickTimer.current) clearTimeout(pickTimer.current);
        if (e.detail === 1) pickTimer.current = setTimeout(picked, DOUBLE_CLICK_MS);
      }}
      onDoubleClick={() => {
        select(agent.key);
        follow(agent.key);
        if (onPicked) picked();
      }}
      onMouseEnter={() => hover(agent.key)}
      onMouseLeave={() => hover(null)}
      onFocus={() => hover(agent.key)}
      onBlur={() => hover(null)}
      aria-current={selected ? 'true' : undefined}
      title={t('app.agents.rowHint')}
      className={cx(
        'flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors',
        selected ? 'bg-brand/10 ring-1 ring-brand/50' : 'hover:bg-ink-800',
        nested && 'py-1.5',
      )}
    >
      <Avatar name={agent.name} color={agent.color} size={nested ? 'sm' : 'md'} dim={gone} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={cx('truncate text-sm font-medium', gone ? 'text-ink-400' : 'text-ink-100')}>{agent.name}</span>
          {following && <Tag tone="brand">{t('app.agents.following')}</Tag>}
          <span className="ml-auto shrink-0">
            <StateBadge state={agent.state} />
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-ink-400">
          <span className="truncate">{agent.role ?? (agent.kind === 'subagent' ? t('app.detail.subagent') : t('app.detail.mainAgent'))}</span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0 font-mono">{agent.shortId}</span>
        </span>
        <span className="mt-1 flex items-center gap-2 font-mono text-[11px]">
          <span className={cx('min-w-0 flex-1 truncate', activityLine ? 'text-ink-200' : 'text-ink-400')}>
            <span className="text-brand" aria-hidden="true">
              &gt;{' '}
            </span>
            {agent.currentTool ? t('app.agents.usingTool', { tool: agent.currentTool }) : (agent.currentTask ?? t('app.agents.noTask'))}
          </span>
          <span className="shrink-0 text-ink-400" title={formatClock(agent.lastEventAt)}>
            {formatAgo(t, agent.lastEventAt, now)}
          </span>
        </span>
      </span>
    </button>
  );
}

function DemoLoading() {
  const t = useT();
  return (
    <div className="p-4 font-mono text-xs text-ink-300" role="status">
      <span className="text-brand">&gt;</span> {t('app.agents.demoLoading')}
      <span className="animate-pulse">_</span>
    </div>
  );
}

function LiveEmpty() {
  const t = useT();
  return (
    <div className="m-3 rounded-lg border border-ink-700 bg-ink-850 p-4">
      <p className="font-mono text-xs text-brand">&gt; {t('app.empty.tag')}</p>
      <h3 className="mt-2 text-sm font-semibold text-ink-100">{t('app.empty.title')}</h3>
      <p className="mt-1 text-sm text-ink-300">{t('app.empty.body')}</p>
      <div className="mt-3 space-y-1.5">
        <p className="text-[11px] text-ink-400">{t('app.empty.checkHooks')}</p>
        <CommandLine command="npm run hooks:status" />
        <p className="pt-1 text-[11px] text-ink-400">{t('app.empty.installHooks')}</p>
        <CommandLine command="npm run hooks:install" />
        <p className="pt-1 text-[11px] text-ink-400">{t('app.empty.simulate')}</p>
        <CommandLine command="npm run simulate" />
      </div>
    </div>
  );
}

/* -------------------------------- Activity -------------------------------- */

function ActivityTab({ mode, onPicked }: { mode: DataMode; onPicked?: () => void }) {
  const t = useT();
  const activity = useOfficeStore((s) => s.activity);
  const agents = useOfficeStore((s) => s.agents);
  const filters = useOfficeStore((s) => s.filters);
  const select = useOfficeStore((s) => s.select);
  const entries = useMemo(() => activity.filter((e) => activityMatches(e, filters)), [activity, filters]);

  if (entries.length === 0) {
    return (
      <p className="p-4 font-mono text-xs text-ink-400">
        <span className="text-brand">&gt;</span> {mode === 'demo' && activity.length === 0 ? t('app.agents.demoLoading') : t('app.activity.empty')}
        <span className="animate-pulse">_</span>
      </p>
    );
  }

  return (
    <ol className="divide-y divide-ink-800" aria-label={t('app.tabs.activity')}>
      {entries.map((e) => {
        const agent = agents[e.agentKey];
        const levelColor = {
          info: 'border-l-ink-600',
          success: 'border-l-state-available',
          warning: 'border-l-state-waiting',
          error: 'border-l-state-error',
        }[e.level];
        const textColor = { info: 'text-ink-200', success: 'text-state-done', warning: 'text-state-waiting', error: 'text-state-error' }[e.level];
        const body = (
          <>
            <span className="flex items-center gap-2 font-mono text-[11px]">
              <time className="text-ink-400" dateTime={new Date(e.ts).toISOString()}>
                {formatClock(e.ts)}
              </time>
              <span className="truncate font-medium" style={{ color: agent?.color ?? undefined }}>
                {e.agentName}
              </span>
              {e.simulated && (
                <Tag tone="demo" className="ml-auto shrink-0">
                  {t('app.activity.simulated')}
                </Tag>
              )}
            </span>
            <span className={cx('mt-0.5 block text-xs leading-snug break-words', textColor)}>{activityText(t, lookupMessage, e)}</span>
          </>
        );
        return (
          <li key={e.id} className={cx('border-l-2', levelColor)}>
            {agent ? (
              <button
                type="button"
                onClick={() => {
                  select(agent.key);
                  onPicked?.();
                }}
                className="block w-full px-3 py-2 text-left hover:bg-ink-850">
                {body}
              </button>
            ) : (
              <div className="px-3 py-2 opacity-70">{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
