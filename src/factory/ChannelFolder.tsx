import { useCallback, useEffect, useState } from 'react';
import { cx } from '../app/ui.tsx';
import { formatSize } from './folders.ts';
import { areaUrl, fetchArea, type ArquivoArea, type CanalPastas } from './foldersApi.ts';
import { aprovarVoz, decidirIdentidade, pedirAmostras, PainelError, refazerModelagem, verIdentidade, verVoz, type PIdentidade, type PVoz } from './productionApi.ts';

/** As subpastas fixas do canal, na ordem em que aparecem (como um explorador de arquivos). */
const SUBPASTAS: { id: string; label: string; dica: string }[] = [
  { id: 'perfil', label: 'Foto de perfil', dica: 'Feita pelo Designer no estilo do canal de referência. Aprove ou peça para refazer.' },
  { id: 'banner', label: 'Banner', dica: 'Banner 2560×1440 com o mesmo DNA visual.' },
  { id: 'voz', label: 'Áudio / voz', dica: 'Amostras de 10 s geradas pelo Mordomo. Ouça e aprove uma.' },
  { id: 'titulos-e-capas', label: 'Títulos e capas', dica: 'Cada vídeo deixa aqui a capa aprovada e o título.' },
  { id: 'modelagem', label: 'Modelagem (DNA do canal)', dica: 'O que a Modelagem extraiu do canal de referência: DNA, bíblia, storyboard modelo e as imagens estudadas.' },
  { id: 'referencias', label: 'Referências enviadas', dica: 'Capas e vídeos que você subiu. A Modelagem analisa quadro a quadro.' },
];

const ehImagem = (n: string) => /\.(jpe?g|png|webp)$/i.test(n);
const ehAudio = (n: string) => /\.mp3$/i.test(n);
const selo = { pendente: 'aguardando você', aprovado: 'aprovado', recusado: 'refazendo' } as const;

export function ChannelFolder({ canal, admin }: { canal: CanalPastas; admin: boolean }) {
  const [arquivos, setArquivos] = useState<ArquivoArea[] | null>(null);
  const [aberta, setAberta] = useState<string | null>('perfil');
  const [ident, setIdent] = useState<PIdentidade | null>(null);
  const [voz, setVoz] = useState<PVoz | null>(null);
  const [msg, setMsg] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [nota, setNota] = useState('');
  const [estilo, setEstilo] = useState('');
  const pid = canal.painelId;

  const carregar = useCallback(async () => {
    try {
      setArquivos(await fetchArea(canal.id));
    } catch {
      setArquivos([]);
    }
    if (pid && admin) {
      verIdentidade(pid).then(setIdent).catch(() => undefined);
      verVoz(pid).then(setVoz).catch(() => undefined);
    }
  }, [canal.id, pid, admin]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const agir = async (fazer: () => Promise<unknown>, ok: string) => {
    setOcupado(true);
    setMsg('');
    try {
      await fazer();
      setMsg(ok);
      setNota('');
      await carregar();
    } catch (e) {
      setMsg(e instanceof PainelError || e instanceof Error ? e.message : 'Não deu certo agora.');
    } finally {
      setOcupado(false);
    }
  };

  const aprov = (ident?.aprovacoes ?? {}) as Record<string, 'pendente' | 'aprovado' | 'recusado' | undefined>;
  const daPasta = (id: string) => (arquivos ?? []).filter((a) => a.pasta === id);

  return (
    <section className="mb-4 rounded-md border border-brand/40 bg-ink-850/60" aria-label={`Pasta do canal ${canal.name}`}>
      <header className="flex items-center gap-2 border-b border-ink-800 px-3 py-2">
        <span aria-hidden="true">📁</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-ink-100">{canal.name}</p>
          <p className="font-mono text-[10px] text-ink-400">pasta fixa do canal{canal.minutos ? ` · vídeos de ${canal.minutos} min` : ''}</p>
        </div>
        {admin && pid && (
          <button
            type="button"
            disabled={ocupado}
            onClick={() => void agir(() => refazerModelagem(pid), 'A Modelagem começou a estudar o canal de referência de novo. Leva alguns minutos.')}
            className="rounded border border-ink-700 px-2 py-0.5 text-[11px] text-ink-300 hover:text-ink-100 disabled:opacity-50"
          >
            Refazer DNA
          </button>
        )}
      </header>
      {msg && <p role="status" className="border-b border-ink-800 bg-brand/10 px-3 py-1.5 text-[11px] text-ink-100">{msg}</p>}
      <ul className="divide-y divide-ink-800">
        {SUBPASTAS.map((sp) => {
          const lista = daPasta(sp.id);
          const estado = sp.id === 'perfil' || sp.id === 'banner' || sp.id === 'voz' ? aprov[sp.id] ?? (sp.id === 'voz' ? (voz?.aprovacoes.voz as keyof typeof selo | undefined) : undefined) : undefined;
          const on = aberta === sp.id;
          return (
            <li key={sp.id}>
              <button type="button" onClick={() => setAberta(on ? null : sp.id)} aria-expanded={on} className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-ink-800/40">
                <span aria-hidden="true">{on ? '📂' : '📁'}</span>
                <span className="font-medium text-ink-100">{sp.label}</span>
                <span className="font-mono text-[10px] text-ink-500">{lista.length}</span>
                {estado && (
                  <span className={cx('ml-auto rounded-full px-2 py-0.5 font-mono text-[10px]', estado === 'aprovado' ? 'bg-state-done/15 text-state-done' : estado === 'pendente' ? 'bg-state-waiting/15 text-state-waiting' : 'bg-ink-700 text-ink-300')}>
                    {selo[estado]}
                  </span>
                )}
              </button>
              {on && (
                <div className="px-3 pb-3">
                  <p className="mb-2 text-[11px] text-ink-500">{sp.dica}</p>
                  {arquivos === null ? (
                    <p className="font-mono text-[11px] text-ink-400">carregando...</p>
                  ) : sp.id === 'voz' ? (
                    <Vozes canalId={canal.id} lista={lista} voz={voz} admin={admin && Boolean(pid)} ocupado={ocupado}
                      aprovar={(id) => pid && void agir(() => aprovarVoz(pid, id), 'Voz aprovada. O Narrador passa a usar essa voz.')}
                      mais={() => pid && void agir(() => pedirAmostras(pid, estilo.trim() || undefined), 'O Mordomo está gerando mais 5 amostras. Aparecem aqui em 1 ou 2 minutos.')}
                      estilo={estilo} setEstilo={setEstilo} />
                  ) : lista.length === 0 ? (
                    <p className="font-mono text-[11px] text-ink-500">vazia por enquanto</p>
                  ) : (
                    <Arquivos canalId={canal.id} lista={sp.id === 'perfil' || sp.id === 'banner' ? lista.slice(0, 4) : lista} grande={sp.id === 'perfil' || sp.id === 'banner'} />
                  )}
                  {(sp.id === 'perfil' || sp.id === 'banner') && admin && pid && lista.length > 0 && (
                    <div className="mt-2 grid gap-1.5">
                      <input value={nota} onChange={(e) => setNota(e.target.value)} placeholder="O que mudar? (opcional, para Refazer)" maxLength={300}
                        className="w-full rounded-md border border-ink-700 bg-ink-850 px-2 py-1.5 text-xs text-ink-100 placeholder:text-ink-500 focus:border-brand focus:outline-none" />
                      <div className="flex gap-2">
                        <button type="button" disabled={ocupado || estado === 'aprovado'} onClick={() => void agir(() => decidirIdentidade(pid, sp.id as 'perfil' | 'banner', 'aprovado'), `${sp.label} aprovado. O Mordomo guardou como oficial.`)}
                          className="flex-1 rounded-md border border-state-done/60 bg-state-done/10 px-2 py-1.5 text-xs font-medium text-state-done disabled:opacity-50">
                          ✓ Aprovar
                        </button>
                        <button type="button" disabled={ocupado} onClick={() => void agir(() => decidirIdentidade(pid, sp.id as 'perfil' | 'banner', 'recusado', nota.trim()), `O Designer vai refazer ${sp.label.toLowerCase()}${nota.trim() ? ' com a sua observação' : ''}.`)}
                          className="flex-1 rounded-md border border-ink-700 px-2 py-1.5 text-xs text-ink-200 hover:text-ink-100 disabled:opacity-50">
                          ↻ Refazer
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Arquivos({ canalId, lista, grande }: { canalId: string; lista: ArquivoArea[]; grande?: boolean }) {
  const imgs = lista.filter((a) => ehImagem(a.name));
  const resto = lista.filter((a) => !ehImagem(a.name));
  return (
    <>
      {imgs.length > 0 && (
        <div className={cx('mb-2 grid gap-2', grande ? 'grid-cols-1' : 'grid-cols-3')}>
          {imgs.map((a, i) => (
            <a key={a.name} href={areaUrl(canalId, a.pasta, a.name, true)} target="_blank" rel="noreferrer" className="block overflow-hidden rounded border border-ink-700" title={a.name}>
              <img src={areaUrl(canalId, a.pasta, a.name, true)} alt={a.name} loading="lazy" className={cx('w-full bg-ink-950 object-cover', grande ? (i === 0 ? 'max-h-56 object-contain' : 'hidden') : 'aspect-video')} />
            </a>
          ))}
        </div>
      )}
      <ul className="space-y-1">
        {(grande ? lista : resto).map((a) => (
          <li key={a.name} className="flex items-center gap-2 font-mono text-[11px] text-ink-200">
            <span className="min-w-0 flex-1 truncate">{a.name}</span>
            <span className="shrink-0 text-ink-400">{formatSize(a.size)}</span>
            {/\.(md|txt|json)$/i.test(a.name) && (
              <a href={areaUrl(canalId, a.pasta, a.name, true)} target="_blank" rel="noreferrer" className="shrink-0 rounded border border-ink-700 px-2 py-0.5 text-ink-300 hover:text-ink-100">Abrir</a>
            )}
            <a href={areaUrl(canalId, a.pasta, a.name)} download={a.name} className="shrink-0 rounded border border-brand/50 px-2 py-0.5 text-brand hover:bg-brand/10">Baixar</a>
          </li>
        ))}
      </ul>
    </>
  );
}

function Vozes(p: {
  canalId: string; lista: ArquivoArea[]; voz: PVoz | null; admin: boolean; ocupado: boolean;
  aprovar: (voiceId: string) => void; mais: () => void; estilo: string; setEstilo: (s: string) => void;
}) {
  const amostras = p.voz?.amostras ?? [];
  const porArquivo = new Map(amostras.map((a) => [a.arquivo, a]));
  const audios = p.lista.filter((a) => ehAudio(a.name));
  return (
    <div className="grid gap-2">
      {p.voz?.estilo && <p className="text-[11px] text-ink-300">Estilo pedido: <span className="text-ink-100">{p.voz.estilo}</span></p>}
      {audios.length === 0 && <p className="font-mono text-[11px] text-ink-500">nenhuma amostra ainda</p>}
      {audios.map((a) => {
        const info = porArquivo.get(a.name);
        const atual = info && p.voz?.vozAtual === info.voiceId;
        return (
          <div key={a.name} className={cx('rounded border px-2 py-1.5', atual ? 'border-state-done/60 bg-state-done/5' : 'border-ink-700')}>
            <p className="truncate text-xs text-ink-100">{info?.nome ?? a.name}{atual && <span className="ml-1 text-state-done">· voz do canal</span>}</p>
            {info?.descricao && <p className="truncate text-[10px] text-ink-400">{info.descricao}</p>}
            <audio controls preload="none" src={areaUrl(p.canalId, 'voz', a.name, true)} className="mt-1 h-8 w-full" />
            {p.admin && info && !atual && (
              <button type="button" disabled={p.ocupado} onClick={() => p.aprovar(info.voiceId)} className="mt-1 w-full rounded border border-state-done/60 bg-state-done/10 px-2 py-1 text-[11px] font-medium text-state-done disabled:opacity-50">
                ✓ Aprovar esta voz
              </button>
            )}
          </div>
        );
      })}
      {p.admin && (
        <div className="flex gap-1.5">
          <input value={p.estilo} onChange={(e) => p.setEstilo(e.target.value)} placeholder="Outro estilo? (ex.: mulher, voz grossa)" maxLength={200}
            className="min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-850 px-2 py-1.5 text-xs text-ink-100 placeholder:text-ink-500 focus:border-brand focus:outline-none" />
          <button type="button" disabled={p.ocupado} onClick={p.mais} className="shrink-0 rounded-md border border-brand/60 bg-brand/10 px-2.5 py-1.5 text-xs text-brand disabled:opacity-50">
            + 5 amostras
          </button>
        </div>
      )}
    </div>
  );
}
