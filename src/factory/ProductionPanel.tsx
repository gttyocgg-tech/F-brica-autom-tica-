import { useCallback, useEffect, useRef, useState } from 'react';
import { cx } from '../app/ui.tsx';
import { getAdminToken } from './keysApi.ts';
import { ESTADO_TEXTO, PainelError, agir, andamento, botoes, cancelarVideo, criarVideo, listar, podeCancelar, type PAcao, type PLista, type PVideo } from './productionApi.ts';

const inputCls = 'w-full rounded-md border border-ink-700 bg-ink-900 px-2.5 py-2 text-sm text-ink-100 placeholder:text-ink-500';
const btnCls = 'rounded-md border border-brand/60 bg-brand/10 px-3 py-1.5 text-xs text-brand hover:bg-brand/20 disabled:opacity-50';
const cancelCls = 'rounded-md border border-state-error/60 px-3 py-1.5 text-xs text-state-error hover:bg-state-error/10 disabled:opacity-50';

function descreve(acao: PAcao, r: Record<string, unknown>): string {
  if (acao === 'roteiro') return 'Roteiro escrito. Agora toque em "Produzir vídeo".';
  if (acao === 'produzir') return 'Pronto, comecei a produzir. Acompanhe aqui.';
  if (acao === 'metadados') return `Título, descrição e tags prontos${typeof r.titulo === 'string' ? `: "${r.titulo}"` : ''}. Agora pode aprovar.`;
  if (acao === 'aprovar') return 'Vídeo aprovado.';
  if (acao === 'publicar') return 'Publicado.';
  const falhas = (r.falhas as { id: string; detalhe: string | null }[] | undefined) ?? [];
  const orig = r.originalidade as { naoVerificada?: string; passou?: boolean } | undefined;
  const ori = orig?.naoVerificada ? ` Originalidade não conferida (${orig.naoVerificada}).` : orig?.passou === false ? ' A originalidade reprovou.' : '';
  if (r.passou) return `Auditoria passou.${ori}`;
  return `Auditoria reprovou: ${falhas.map((f) => (f.detalhe ? `${f.id} (${f.detalhe})` : f.id)).join('; ') || 'sem detalhes'}.${ori}`;
}

export function ProductionPanel({ mode, onClose }: { mode: 'live' | 'demo'; onClose: () => void }) {
  const [data, setData] = useState<PLista | null>(null);
  const [erro, setErro] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [novoVideo, setNovoVideo] = useState({ canalId: '', titulo: '', roteiro: '', fonte: '' });
  const demo = mode === 'demo';
  const ativo = useRef(false);

  const carregar = useCallback(async () => {
    try {
      const d = await listar();
      setData(d);
      setErro('');
      setNovoVideo((n) => (n.canalId || !d.canais[0] ? n : { ...n, canalId: d.canais[0].id }));
      ativo.current = d.videos.some((v) => v.producao?.status === 'running' || (v.estado === 'render' && ['queued', 'running'].includes(v.render?.status ?? '')));
    } catch (e) {
      setErro(e instanceof PainelError ? e.message : 'Não consegui falar com o servidor.');
    }
  }, []);

  useEffect(() => {
    if (demo) return;
    void carregar();
    let t: ReturnType<typeof setTimeout>;
    const ciclo = () => {
      t = setTimeout(() => void carregar().finally(ciclo), ativo.current ? 3000 : 10000);
    };
    ciclo();
    return () => clearTimeout(t);
  }, [demo, carregar]);

  const tentar = async (chave: string, fn: () => Promise<string>) => {
    setBusy(chave);
    setMsg('');
    try {
      setMsg(await fn());
      await carregar();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Não deu certo.');
    } finally {
      setBusy(null);
    }
  };

  const clicar = (v: PVideo, acao: PAcao) => {
    if (acao === 'publicar' && !window.confirm(`Publicar "${v.titulo}" no YouTube agora?`)) return;
    void tentar(`${v.id}:${acao}`, async () => descreve(acao, await agir(v.id, acao)));
  };

  const cancelar = (v: PVideo) => {
    const rodando = v.producao?.status === 'running' ? ' O agente que está trabalhando nele para e o que ele fez é jogado fora.' : '';
    if (!window.confirm(`Cancelar e apagar "${v.titulo}"?${rodando} Isso não dá para desfazer.`)) return;
    void tentar(`${v.id}:cancelar`, async () => `"${(await cancelarVideo(v.id)).titulo}" foi cancelado e apagado.`);
  };

  const semSenha = !demo && !getAdminToken();

  return (
    <div className="absolute inset-0 z-[65] flex flex-col bg-ink-950/95" role="dialog" aria-modal="true" aria-label="Produção de vídeos">
      <div className="flex items-center gap-2 border-b border-ink-700 px-3 py-2.5">
        <h2 className="font-mono text-xs tracking-wide text-brand">&gt; produção</h2>
        <button type="button" onClick={onClose} aria-label="Fechar produção" className="ml-auto rounded px-2 py-1 text-sm text-ink-300 hover:text-ink-100">
          ✕
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {demo && (
          <p className="rounded border border-dashed border-state-waiting/60 px-2 py-1 font-mono text-[10px] text-state-waiting">
            SIMULADO · a produção de verdade só funciona no modo Ao vivo.
          </p>
        )}
        {semSenha && <p role="alert" className="mb-3 text-sm text-state-waiting">Entre como administrador em Configurações → Ferramentas para usar estes botões.</p>}
        {erro && <p role="alert" className="mb-3 text-sm text-state-error">{erro}</p>}
        {msg && <p role="status" className="mb-3 rounded border border-brand/40 bg-brand/10 px-2 py-1.5 text-[11px] text-ink-100">{msg}</p>}

        {!demo && !semSenha && data && (
          <>
            {data.canais.length === 0 && (
              <p className="mb-3 text-sm text-ink-300">Crie o canal no menu da esquerda, em <b>+ Canal</b>. Depois converse com o Pauteiro no chat para ter ideias de vídeo.</p>
            )}

            {data.canais.length > 0 && (
              <details className="mb-3 rounded-md border border-ink-800 bg-ink-850/60 px-3 py-2">
                <summary className="cursor-pointer text-sm text-ink-100">Já tenho um roteiro pronto</summary>
                <div className="mt-2 grid gap-2">
                  <select className={inputCls} value={novoVideo.canalId} onChange={(e) => setNovoVideo({ ...novoVideo, canalId: e.target.value })} aria-label="Canal">
                    {data.canais.map((c) => (
                      <option key={c.id} value={c.id}>{c.nome}</option>
                    ))}
                  </select>
                  <input className={inputCls} placeholder="Título do vídeo" value={novoVideo.titulo} onChange={(e) => setNovoVideo({ ...novoVideo, titulo: e.target.value })} />
                  <textarea className={cx(inputCls, 'min-h-32')} placeholder="Cole o roteiro aqui" value={novoVideo.roteiro} onChange={(e) => setNovoVideo({ ...novoVideo, roteiro: e.target.value })} />
                  <textarea className={cx(inputCls, 'min-h-16')} placeholder="Texto-fonte (opcional, usado para conferir a originalidade)" value={novoVideo.fonte} onChange={(e) => setNovoVideo({ ...novoVideo, fonte: e.target.value })} />
                  <button type="button" className={cx(btnCls, 'justify-self-start')} disabled={busy === 'video'}
                    onClick={() => void tentar('video', async () => {
                      await criarVideo({ canalId: novoVideo.canalId, titulo: novoVideo.titulo, roteiro: novoVideo.roteiro, fonte: novoVideo.fonte || undefined });
                      setNovoVideo({ ...novoVideo, titulo: '', roteiro: '', fonte: '' });
                      return 'Vídeo criado. Agora é só tocar em "Produzir vídeo".';
                    })}>
                    Criar vídeo
                  </button>
                </div>
              </details>
            )}

            {data.videos.length === 0 && <p className="text-sm text-ink-300">Ainda não há vídeos. Peça ideias ao Pauteiro no chat, ou use "Já tenho um roteiro pronto".</p>}
            {data.videos.map((v) => {
              const frase = andamento(v);
              return (
                <section key={v.id} className="mb-3 rounded-md border border-ink-800 bg-ink-850/60 px-3 py-2.5" aria-label={v.titulo}>
                  <p className="text-sm font-semibold text-ink-100">{v.titulo}</p>
                  <p className="font-mono text-[10px] text-ink-400">{v.canal} · {ESTADO_TEXTO[v.estado] ?? v.estado}</p>
                  {frase && <p className={cx('mt-1 text-[12px]', frase.startsWith('Não deu') || frase.startsWith('A montagem falhou') ? 'text-state-error' : 'text-ink-200')}>{frase}</p>}
                  {v.problemas.length > 0 && (
                    <ul className="mt-1 list-disc pl-4 text-[11px] text-state-waiting">
                      {v.problemas.map((p, i) => <li key={i}>{p}</li>)}
                    </ul>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2">
                    {botoes(v).map((b) => (
                      <button key={b.acao} type="button" className={btnCls} disabled={busy === `${v.id}:${b.acao}`} onClick={() => clicar(v, b.acao)}>
                        {busy === `${v.id}:${b.acao}` ? 'Aguarde…' : b.texto}
                      </button>
                    ))}
                    {!demo && podeCancelar(v) && (
                      <button type="button" className={cancelCls}
                        disabled={busy === `${v.id}:cancelar`} onClick={() => cancelar(v)}>
                        {busy === `${v.id}:cancelar` ? 'Apagando…' : 'Cancelar e apagar'}
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </>
        )}
        {!demo && !semSenha && !data && !erro && <p className="font-mono text-xs text-ink-400">carregando...</p>}
      </div>
    </div>
  );
}
