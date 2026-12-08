import { useCallback, useEffect, useRef, useState } from 'react';
import { cx } from '../app/ui.tsx';
import { getAdminToken } from './keysApi.ts';
import { criarVideos, conversa, enviar, marcar, type CConversa, type CIdeia } from './chatApi.ts';
import { listar, PainelError, type PCanal } from './productionApi.ts';
import { ROLES, type RoleId } from './roles.ts';

const btn = 'rounded-md border border-brand/60 bg-brand/10 px-3 py-1.5 text-xs text-brand hover:bg-brand/20 disabled:opacity-50';
const btnMuted = 'rounded-md border border-ink-700 px-2.5 py-1 text-[11px] text-ink-300 hover:text-ink-100 disabled:opacity-50';

const DICA: Partial<Record<RoleId, string>> = {
  pauteiro: 'Peça ideias (ou um tema), ou cole um link do YouTube',
};

export function LiveChat() {
  const [canais, setCanais] = useState<PCanal[] | null>(null);
  const [canalId, setCanalId] = useState('');
  const [agente, setAgente] = useState<RoleId>('pauteiro');
  const [dados, setDados] = useState<CConversa | null>(null);
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const [texto, setTexto] = useState('');
  const [pensando, setPensando] = useState(false);
  const [escolhidas, setEscolhidas] = useState<Set<string>>(new Set());
  const fim = useRef<HTMLDivElement>(null);
  const semSenha = !getAdminToken();

  useEffect(() => {
    if (semSenha) return;
    listar()
      .then((d) => {
        setCanais(d.canais);
        setCanalId((atual) => atual || d.canais[0]?.id || '');
      })
      .catch((e) => setErro(e instanceof PainelError ? e.message : 'Não consegui falar com o servidor.'));
  }, [semSenha]);

  const carregar = useCallback(async () => {
    if (!canalId) return;
    try {
      setDados(await conversa(canalId, agente));
      setErro('');
    } catch (e) {
      setErro(e instanceof PainelError ? e.message : 'Não consegui ler a conversa.');
    }
  }, [canalId, agente]);

  useEffect(() => {
    setDados(null);
    setEscolhidas(new Set());
    setAviso('');
    void carregar();
  }, [carregar]);
  useEffect(() => {
    fim.current?.scrollIntoView?.({ block: 'end' });
  }, [dados?.mensagens.length, pensando]);

  const mandar = async (t: string) => {
    const limpo = t.trim();
    if (!limpo || pensando || !canalId) return;
    setPensando(true);
    setAviso('');
    setTexto('');
    // mostra a sua fala na hora; a resposta chega quando o agente terminar
    setDados((d) => (d ? { ...d, mensagens: [...d.mensagens, { id: 'tmp', role: 'voce', text: limpo, meta: {}, criadaEm: '' }] } : d));
    try {
      await enviar(canalId, agente, limpo);
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'Não deu certo.');
    } finally {
      await carregar();
      setPensando(false);
    }
  };

  const agir = async (fn: () => Promise<unknown>) => {
    setAviso('');
    try {
      const m = await fn();
      if (typeof m === 'string' && m) setAviso(m);
    } catch (e) {
      setAviso(e instanceof Error ? e.message : 'Não deu certo.');
    }
    await carregar();
  };

  const ideias = (dados?.ideias ?? []).filter((i) => agente === 'pauteiro' && i.status !== 'criada').slice(-40);
  const criadas = (dados?.ideias ?? []).filter((i) => i.status === 'criada').length;
  const aprovadas = ideias.filter((i) => i.status === 'aprovada');
  const alvo = escolhidas.size ? ideias.filter((i) => escolhidas.has(i.id)) : aprovadas;
  const nome = ROLES.find((r) => r.id === agente)?.name ?? agente;

  const criar = () =>
    agir(async () => {
      const r = await criarVideos(canalId, alvo.map((i) => i.id));
      setEscolhidas(new Set());
      return `${r.criados.length === 1 ? 'Vídeo criado' : `${r.criados.length} vídeos criados`}. Veja em Produção e toque em "Escrever roteiro".${r.semVoz ? ' Atenção: este canal ainda não tem voz; toque em "voz" no cartão do canal, no menu da esquerda.' : ''}`;
    });

  if (semSenha) return <p role="alert" className="px-3 py-4 text-sm text-state-waiting">Entre como administrador em Configurações → Ferramentas para conversar com os agentes.</p>;
  if (erro && !canais) return <p role="alert" className="px-3 py-4 text-sm text-state-error">{erro}</p>;
  if (canais && canais.length === 0) return <p className="px-3 py-4 text-sm text-ink-300">Crie um canal primeiro: menu da esquerda → + Canal. Cada canal tem a sua conversa com cada agente.</p>;

  return (
    <>
      <div className="flex gap-2 px-3 pt-2">
        <select value={canalId} onChange={(e) => setCanalId(e.target.value)} aria-label="Canal" className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2.5 py-2 text-sm text-ink-100">
          {(canais ?? []).map((c) => (
            <option key={c.id} value={c.id}>{c.nome}</option>
          ))}
        </select>
      </div>
      <div className="flex gap-1.5 overflow-x-auto px-3 py-2" role="radiogroup" aria-label="Falar com">
        {ROLES.map((r) => (
          <button key={r.id} type="button" role="radio" aria-checked={agente === r.id} onClick={() => setAgente(r.id)}
            className={cx('shrink-0 rounded-full border px-3 py-1.5 text-xs', agente === r.id ? 'border-brand/60 bg-brand/10 text-brand' : 'border-ink-700 text-ink-300')}>
            {r.name}
          </button>
        ))}
      </div>
      {dados && dados.ia === null && (
        <p role="alert" className="mx-3 mb-1 rounded border border-state-waiting/60 px-2 py-1.5 text-[11px] text-state-waiting">
          A IA ainda não está ligada no servidor (falta uma chave de IA na Railway: GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, OPENROUTER_API_KEY, DEEPSEEK_API_KEY ou GROQ_API_KEY). Links do YouTube já funcionam; as respostas dos agentes não.
        </p>
      )}

      <div className="flex-1 space-y-2 overflow-y-auto px-3 py-2" aria-live="polite">
        {dados && dados.mensagens.length === 0 && (
          <p className="text-sm text-ink-400">
            {agente === 'pauteiro' ? 'Escreva o tema que você quer (ou só "ideias") e eu mando 10 ideias de vídeo. Se tiver um vídeo de referência, cole o link.' : `Esta é a sua conversa com o ${nome} neste canal. Cole um link do YouTube em qualquer conversa para virar vídeo.`}
          </p>
        )}
        {(dados?.mensagens ?? []).map((m) => (
          <div key={m.id} className={cx('max-w-[88%] rounded-lg px-3 py-2 text-sm', m.role === 'voce' ? 'ml-auto bg-brand/15 text-ink-100' : m.meta.aviso ? 'border border-state-waiting/60 bg-ink-900 text-state-waiting' : 'bg-ink-800 text-ink-100')}>
            <p className="mb-0.5 font-mono text-[10px] uppercase text-ink-400">{m.role === 'voce' ? 'você' : nome}</p>
            <p className="whitespace-pre-wrap">{m.text}</p>
          </div>
        ))}
        {pensando && <p className="font-mono text-[11px] text-ink-400">{nome} está pensando… (pode levar alguns segundos)</p>}

        {agente === 'pauteiro' && ideias.length > 0 && (
          <section aria-label="Ideias de vídeo" className="rounded-md border border-ink-800 bg-ink-850/60">
            <header className="flex flex-wrap items-center gap-2 border-b border-ink-800 px-3 py-2">
              <h3 className="text-xs font-semibold text-ink-100">Ideias ({ideias.length})</h3>
              <button type="button" className={cx(btnMuted, 'ml-auto')} onClick={() => void agir(async () => { for (const i of ideias.filter((x) => x.status === 'proposta')) await marcar(i.id, 'aprovar'); })}>
                Aprovar todas
              </button>
            </header>
            <ul className="divide-y divide-ink-800">
              {ideias.map((i: CIdeia) => (
                <li key={i.id} className="px-3 py-2">
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" checked={escolhidas.has(i.id)} onChange={(e) => setEscolhidas((s) => { const n = new Set(s); if (e.target.checked) n.add(i.id); else n.delete(i.id); return n; })} aria-label={`Escolher: ${i.titulo}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm text-ink-100">{i.titulo}</span>
                      {i.gancho && <span className="block text-[11px] text-ink-400">{i.gancho}</span>}
                      {i.fonte && <span className="block truncate font-mono text-[10px] text-ink-500">{i.fonte}</span>}
                    </span>
                    <span className={cx('shrink-0 rounded-full border px-2 py-0.5 text-[10px]', i.status === 'aprovada' ? 'border-brand/60 text-brand' : 'border-ink-700 text-ink-400')}>{i.status === 'aprovada' ? 'aprovada' : 'nova'}</span>
                  </label>
                  <div className="mt-1.5 flex gap-2 pl-6">
                    {i.status === 'proposta' && <button type="button" className={btnMuted} onClick={() => void agir(() => marcar(i.id, 'aprovar'))}>Aprovar</button>}
                    <button type="button" className={btnMuted} onClick={() => void agir(() => marcar(i.id, 'rejeitar'))}>Descartar</button>
                  </div>
                </li>
              ))}
            </ul>
            <footer className="flex flex-wrap gap-2 border-t border-ink-800 px-3 py-2">
              <button type="button" className={btn} disabled={alvo.length === 0} onClick={() => void criar()}>
                {escolhidas.size ? `Criar vídeo das marcadas (${alvo.length})` : `Criar vídeo das aprovadas (${alvo.length})`}
              </button>
              <button type="button" className={btn} disabled={pensando} onClick={() => void mandar('Mais 10 ideias novas, diferentes das anteriores.')}>Mais 10 ideias</button>
            </footer>
          </section>
        )}
        {agente === 'pauteiro' && criadas > 0 && <p className="text-[11px] text-ink-400">{criadas} ideia{criadas > 1 ? 's' : ''} já virou vídeo (veja em Produção).</p>}
        {aviso && <p role="status" className="rounded border border-brand/40 bg-brand/10 px-2 py-1.5 text-[11px] text-ink-100">{aviso}</p>}
        {erro && <p role="alert" className="text-[11px] text-state-error">{erro}</p>}
        <div ref={fim} />
      </div>

      <form className="flex gap-2 border-t border-ink-700 p-3" onSubmit={(e) => { e.preventDefault(); void mandar(texto); }}>
        <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={DICA[agente] ?? `Escreva para ${nome}`} aria-label="Mensagem" disabled={pensando}
          className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-850 px-3 py-2 text-sm text-ink-100 focus:border-brand focus:outline-none disabled:opacity-60" />
        <button type="submit" disabled={pensando || !texto.trim()} className="rounded-md border border-brand/60 bg-brand/10 px-4 py-2 text-sm font-medium text-brand hover:bg-brand/20 disabled:opacity-50">
          Enviar
        </button>
      </form>
    </>
  );
}
