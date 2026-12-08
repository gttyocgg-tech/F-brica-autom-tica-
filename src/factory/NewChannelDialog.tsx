import { useState } from 'react';
import { cx } from '../app/ui.tsx';
import { addChannel, getChannels, LANGUAGES, type ChannelFormat, type ChannelOrigin } from './channelStore.ts';
import { getAdminToken } from './keysApi.ts';
import { criarCanal, enviarReferencia, PainelError, resumoDaEquipe } from './productionApi.ts';

const field = 'w-full rounded-md border border-ink-700 bg-ink-850 px-2.5 py-2 text-sm text-ink-100 placeholder:text-ink-500 focus:border-brand focus:outline-none';
const lab = 'mb-1 block font-mono text-[10px] tracking-wide text-ink-400 uppercase';
const dica = 'mt-1 block text-[11px] leading-snug text-ink-500';

/** Estilos de voz prontos (o Mordomo procura 5 vozes assim no ElevenLabs e manda amostras de 10 s). */
export const ESTILOS_VOZ = [
  'Homem, voz grossa e calma',
  'Homem, voz grave de narrador de documentário',
  'Homem, voz dramática e intensa',
  'Homem jovem, voz enérgica',
  'Mulher, voz grossa e séria',
  'Mulher, voz calma e acolhedora',
  'Mulher, voz misteriosa e sombria',
] as const;

const MINUTOS = [8, 10, 12, 15, 20, 30, 40, 60] as const;

export function NewChannelDialog({ onClose }: { onClose: () => void }) {
  const [origin, setOrigin] = useState<ChannelOrigin | null>(null);
  const [name, setName] = useState('');
  const [niche, setNiche] = useState('');
  const [language, setLanguage] = useState<string>(LANGUAGES[0]);
  const [format, setFormat] = useState<ChannelFormat>('longo');
  const [minutos, setMinutos] = useState('12');
  const [estiloVoz, setEstiloVoz] = useState<string>(ESTILOS_VOZ[0]);
  const [estiloLivre, setEstiloLivre] = useState('');
  const [ref, setRef] = useState('');
  const [thumbs, setThumbs] = useState('');
  const [arquivos, setArquivos] = useState<File[]>([]);
  const [idea, setIdea] = useState('');
  const [voz, setVoz] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState('');
  const [done, setDone] = useState('');

  const outro = estiloVoz === 'outro';
  const save = async () => {
    if (!origin || saving) return;
    if (!name.trim()) return setError('Escreva o nome do canal.');
    if (getChannels().some((c) => c.name.toLowerCase() === name.trim().toLowerCase())) return setError('Já existe um canal com esse nome.');
    const min = Number(minutos.replace(',', '.'));
    if (!Number.isFinite(min) || min < 0.08 || min > 180) return setError('A duração do vídeo vai de 0,08 a 180 minutos (0,33 = 20 segundos).');
    // sem a senha de administrador o canal ficaria só neste aparelho e ninguém trabalharia nele: não salva em silêncio
    if (!getAdminToken()) {
      return setError('Antes, entre como administrador em Configurações → Ferramentas (cole a AGENT_OFFICE_TOKEN). Sem isso o canal fica só neste aparelho e os agentes não trabalham nele.');
    }
    const vozEstilo = (outro ? estiloLivre : estiloVoz).trim();
    setError('');
    setSaving('Criando o canal...');
    let aviso: string;
    try {
      const r = await criarCanal({
        nome: name.trim(), vozId: voz.trim(), nicho: niche.trim(), origem: origin, minutos: min, vozEstilo, idioma: language, formato: format,
        refCanais: origin === 'novo' ? ref.trim() : '', refThumbs: thumbs.trim(), ideiaEdicao: idea.trim(),
      });
      // referências enviadas do aparelho vão para Pastas → canal → referencias (a Modelagem usa)
      const falhas: string[] = [];
      for (const [i, f] of arquivos.entries()) {
        try {
          await enviarReferencia(r.id, f, (pct) => setSaving(`Enviando referência ${i + 1} de ${arquivos.length} (${pct}%)...`));
        } catch (e) {
          falhas.push(e instanceof Error ? e.message : f.name);
        }
      }
      aviso = resumoDaEquipe(r) + (falhas.length ? ` Não consegui enviar: ${falhas.join('; ')}.` : arquivos.length ? ` ${arquivos.length} referência(s) enviada(s).` : '');
    } catch (e) {
      setSaving('');
      return setError(e instanceof PainelError ? e.message : 'Não consegui criar o canal no servidor.');
    }
    setSaving('');
    const ch = addChannel({
      name,
      origin,
      niche: niche.trim(),
      language,
      format,
      minutes: min,
      voiceStyle: vozEstilo,
      referenceChannels: ref.trim(),
      referenceThumbs: thumbs.trim(),
      editingIdea: idea.trim(),
    });
    if (!ch) return setError('Já existe um canal com esse nome.');
    setDone(aviso);
  };

  return (
    <div className="absolute inset-0 z-[70] flex items-end justify-center bg-ink-950/80 sm:items-center" role="dialog" aria-modal="true" aria-label="Novo canal">
      <div className="max-h-[92%] w-full max-w-md overflow-y-auto rounded-t-xl border border-ink-700 bg-ink-900 p-4 shadow-2xl sm:rounded-xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-mono text-xs tracking-wide text-brand">&gt; novo canal</h2>
          <button type="button" onClick={onClose} className="rounded px-2 py-1 text-sm text-ink-300 hover:text-ink-100" aria-label="Fechar">
            ✕
          </button>
        </div>

        {done ? (
          <div className="grid gap-3">
            <p role="status" className="text-sm text-ink-100">{done}</p>
            <button type="button" onClick={onClose} className="rounded-md border border-brand/60 bg-brand/10 px-3 py-2 text-sm font-medium text-brand hover:bg-brand/20">
              Entendi
            </button>
          </div>
        ) : !origin ? (
          <div className="grid gap-2">
            <Choice title="Criar um canal do zero" text="Você dá o nicho, o canal de referência e o estilo. A Modelagem tira o DNA e os agentes produzem nesse estilo." onClick={() => setOrigin('novo')} />
            <Choice title="Importar um canal que já existe" text="Informe o link do canal. A conexão com o YouTube vem numa etapa futura." onClick={() => setOrigin('importado')} />
          </div>
        ) : (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <p className="text-xs text-ink-300">{origin === 'novo' ? 'Criar um canal do zero' : 'Importar um canal que já existe'}</p>
            <p className="rounded border border-state-waiting/40 bg-state-waiting/5 px-2 py-1.5 text-[11px] leading-snug text-ink-300">
              Esta é a configuração fixa do canal: depois de criado, os agentes sempre seguem o que estiver aqui.
            </p>
            <label>
              <span className={lab}>Nome do canal *</span>
              <input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Canal de Carros" maxLength={60} autoFocus />
            </label>
            <label>
              <span className={lab}>Nicho</span>
              <input className={field} value={niche} onChange={(e) => setNiche(e.target.value)} placeholder="Ex.: apocalipse zumbi, do dia 1 ao dia 100" maxLength={120} />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className={lab}>Idioma</span>
                <select className={field} value={language} onChange={(e) => setLanguage(e.target.value)}>
                  {LANGUAGES.map((l) => (
                    <option key={l}>{l}</option>
                  ))}
                </select>
              </label>
              <label>
                <span className={lab}>Formato</span>
                <select className={field} value={format} onChange={(e) => setFormat(e.target.value as ChannelFormat)}>
                  <option value="longo">Vídeo longo</option>
                  <option value="shorts">Shorts</option>
                  <option value="ambos">Os dois</option>
                </select>
              </label>
            </div>
            <label>
              <span className={lab}>Duração de cada vídeo (minutos; 0,33 = 20 s) *</span>
              <input className={field} type="number" inputMode="decimal" step="any" min={0.08} max={180} list="minutos-sugeridos" value={minutos} onChange={(e) => setMinutos(e.target.value)} />
              <datalist id="minutos-sugeridos">{MINUTOS.map((m) => <option key={m} value={m} />)}</datalist>
              <span className={dica}>O Roteirista escreve no tamanho certo para essa duração (minutos × palavras por minuto do canal de referência).</span>
            </label>
            <label>
              <span className={lab}>Estilo da voz</span>
              <select className={field} value={estiloVoz} onChange={(e) => setEstiloVoz(e.target.value)}>
                {ESTILOS_VOZ.map((v) => <option key={v}>{v}</option>)}
                <option value="outro">Outro (escrever)...</option>
              </select>
              {outro && <input className={cx(field, 'mt-1.5')} value={estiloLivre} onChange={(e) => setEstiloLivre(e.target.value)} placeholder="Ex.: homem maduro, voz rouca e misteriosa" maxLength={200} />}
              <span className={dica}>O Mordomo gera 5 amostras de 10 s nesse estilo e guarda em Pastas → canal → voz. Você ouve e aprova uma (ou pede mais).</span>
            </label>
            <label>
              <span className={lab}>{origin === 'importado' ? 'Link do canal' : 'Canais de referência (um por linha)'}</span>
              <textarea className={cx(field, 'min-h-16')} value={ref} onChange={(e) => setRef(e.target.value)} placeholder="https://youtube.com/@..." />
              {origin === 'novo' && <span className={dica}>A Modelagem desmonta esse canal: títulos campeões, capas, foto, banner, cenas, edição, som e roteiro.</span>}
            </label>
            <label>
              <span className={lab}>Capas de referência (links, um por linha)</span>
              <textarea className={cx(field, 'min-h-14')} value={thumbs} onChange={(e) => setThumbs(e.target.value)} placeholder="Link do vídeo no YouTube, da imagem ou do arquivo no Drive" />
            </label>
            <label>
              <span className={lab}>Ou envie do aparelho (capas e vídeos de referência)</span>
              <input
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,video/x-matroska"
                onChange={(e) => setArquivos([...(e.target.files ?? [])].slice(0, 12))}
                className="block w-full text-xs text-ink-300 file:mr-2 file:rounded file:border file:border-brand/60 file:bg-brand/10 file:px-2.5 file:py-1.5 file:text-brand"
              />
              {arquivos.length > 0 && <span className={dica}>{arquivos.length} arquivo(s): {arquivos.map((f) => f.name).join(', ')}</span>}
              <span className={dica}>Vídeo enviado é analisado quadro a quadro: cortes por minuto, imagem parada ou movimento, legendas, volume da música e dos efeitos, palavras por minuto da narração.</span>
            </label>
            <label>
              <span className={lab}>Ideia de edição</span>
              <textarea className={cx(field, 'min-h-16')} value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="Ritmo, estilo de corte, cores, tipo de narração..." />
            </label>
            <details>
              <summary className="cursor-pointer text-[11px] text-ink-400">Já tenho o ID de uma voz no ElevenLabs</summary>
              <input className={cx(field, 'mt-1.5')} value={voz} onChange={(e) => setVoz(e.target.value)} placeholder="ID da voz (pula as amostras)" />
            </details>
            {error && (
              <p role="alert" className="text-xs text-state-error">
                {error}
              </p>
            )}
            {saving && <p role="status" className="font-mono text-[11px] text-brand">{saving}</p>}
            <div className="flex gap-2">
              <button type="button" onClick={() => setOrigin(null)} className="rounded-md border border-ink-700 px-3 py-2 text-sm text-ink-300 hover:text-ink-100">
                Voltar
              </button>
              <button type="submit" disabled={Boolean(saving)} className="flex-1 rounded-md border border-brand/60 bg-brand/10 px-3 py-2 text-sm font-medium text-brand hover:bg-brand/20 disabled:opacity-50">
                {saving ? 'Criando...' : 'Criar canal'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function Choice({ title, text, onClick }: { title: string; text: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-3 text-left hover:border-brand/60">
      <span className="block text-sm font-semibold text-ink-100">{title}</span>
      <span className="mt-0.5 block text-xs text-ink-300">{text}</span>
    </button>
  );
}
