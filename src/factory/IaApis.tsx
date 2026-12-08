// Tela "APIs de IA": cadastre qualquer API (revendas com vários modelos, Claude, GPT, Gemini,
// ElevenLabs…) com nome, descrição (o que é e quais modelos tem), para que serve (texto, narração,
// imagens), formato, endereço, chave e modelos. Os agentes usam todas, na ordem da lista, e trocam
// sozinhos quando uma falha ou fica sem crédito. A chave nunca volta para a tela.
import { useEffect, useState } from 'react';
import { apagarIa, listarIas, PainelError, salvarIa, subirIa, testarIa, type IaApi, type IaDoAmbiente, type IaFormato, type IaSalvar, type IaServico } from './productionApi.ts';

const FORMATO: Record<IaFormato, string> = {
  openai: 'OpenAI / compatível (a maioria das revendas)',
  anthropic: 'Claude (formato Anthropic)',
  gemini: 'Gemini (formato Google)',
  elevenlabs: 'ElevenLabs / compatível (narração)',
  beatapi: 'BeatAPI (texto, imagens e voz numa chave só)',
};
const SERVICO: Record<IaServico, string> = { texto: 'Texto (ideias, roteiro, auditoria)', voz: 'Narração', imagem: 'Imagens' };
const CURTO: Record<IaServico, string> = { texto: 'texto', voz: 'narração', imagem: 'imagens' };
const PODE: Record<IaFormato, IaServico[]> = { openai: ['texto', 'voz', 'imagem'], anthropic: ['texto'], gemini: ['texto', 'imagem'], elevenlabs: ['voz'], beatapi: ['texto', 'voz', 'imagem'] };
const vazio: IaSalvar = { nome: '', descricao: '', formato: 'openai', url: '', chave: '', servicos: ['texto'], modelos: '', modelosVoz: '', voz: '', modelosImagem: '', ativa: true };
const campo = 'mt-0.5 w-full rounded border border-ink-700 bg-ink-950 px-2 py-1 text-xs text-ink-100 placeholder:text-ink-500 focus:border-brand focus:outline-none';
const msgErro = (e: unknown) => (e instanceof PainelError ? e.message : 'Não consegui falar com o servidor.');

export function IaApis({ onClose }: { onClose: () => void }) {
  const [apis, setApis] = useState<IaApi[]>([]);
  const [amb, setAmb] = useState<IaDoAmbiente[]>([]);
  const [erro, setErro] = useState('');
  const [form, setForm] = useState<IaSalvar | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [teste, setTeste] = useState<Record<string, string>>({});

  const carregar = async () => {
    setErro('');
    try {
      const r = await listarIas();
      setApis(r.apis);
      setAmb(r.doAmbiente);
    } catch (e) {
      setErro(msgErro(e));
    }
  };
  useEffect(() => { void carregar(); }, []);

  const salvar = async () => {
    if (!form) return;
    setSalvando(true);
    setErro('');
    try {
      await salvarIa(form);
      setForm(null);
      await carregar();
    } catch (e) {
      setErro(msgErro(e));
    }
    setSalvando(false);
  };
  const acao = async (fn: () => Promise<unknown>) => {
    setErro('');
    try { await fn(); await carregar(); } catch (e) { setErro(msgErro(e)); }
  };
  const testar = async (id: string) => {
    setTeste((t) => ({ ...t, [id]: 'testando…' }));
    try {
      const r = await testarIa(id);
      setTeste((t) => ({ ...t, [id]: r.resultados.map((x) => `${x.ok ? '✅' : '❌'} ${x.modelo || '(modelo padrão)'}: ${x.detalhe}`).join('\n') }));
    } catch (e) {
      setTeste((t) => ({ ...t, [id]: `❌ ${msgErro(e)}` }));
    }
  };
  const set = (k: keyof IaSalvar, v: string | boolean) => setForm((f) => {
    if (!f) return f;
    const novo = { ...f, [k]: v };
    if (k === 'formato') {
      const pode = PODE[v as IaFormato];
      const ficam = f.servicos.filter((x) => pode.includes(x));
      novo.servicos = ficam.length ? ficam : [pode[0]];
    }
    return novo;
  });
  const marcar = (sv: IaServico, ligado: boolean) => setForm((f) => (f ? { ...f, servicos: ligado ? [...new Set([...f.servicos, sv])] : f.servicos.filter((x) => x !== sv) } : f));
  const serve = (sv: IaServico) => Boolean(form?.servicos.includes(sv));

  return (
    <div className="mt-2 rounded-md border border-ink-700 bg-ink-900 p-3 text-xs" role="region" aria-label="APIs de IA">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-mono text-brand">&gt; APIs de IA</span>
        <button type="button" onClick={onClose} className="text-ink-400 hover:text-ink-100" aria-label="Fechar APIs de IA">✕</button>
      </div>
      <p className="mb-2 text-ink-400">
        Cadastre qualquer API, de qualquer site, para texto, narração e imagens. Os agentes usam todas, de cima para baixo: se uma falhar ou ficar sem crédito, passam para a próxima sozinhos e o trabalho não para.
      </p>
      {erro && <p role="alert" className="mb-2 text-state-error">{erro}</p>}

      <ul className="space-y-2">
        {apis.map((a, i) => (
          <li key={a.id} className={`rounded border p-2 ${a.ativa ? 'border-ink-700' : 'border-ink-800 opacity-60'}`}>
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-ink-100">{i + 1}. {a.nome}{!a.ativa && ' (desligada)'}</span>
              <span className="flex shrink-0 gap-2 text-ink-400">
                {i > 0 && <button type="button" className="underline hover:text-brand" onClick={() => void acao(() => subirIa(a.id))} aria-label={`Subir ${a.nome}`}>↑ subir</button>}
                <button type="button" className="underline hover:text-brand" onClick={() => void testar(a.id)}>testar</button>
                <button type="button" className="underline hover:text-brand"
                  onClick={() => setForm({ id: a.id, nome: a.nome, descricao: a.descricao, formato: a.formato, url: a.url, chave: '', servicos: a.servicos,
                    modelos: a.modelos.join('\n'), modelosVoz: a.modelosVoz.join('\n'), voz: a.voz, modelosImagem: a.modelosImagem.join('\n'), ativa: a.ativa })}>editar</button>
                <button type="button" className="text-state-error underline"
                  onClick={() => { if (window.confirm(`Apagar a API "${a.nome}"?`)) void acao(() => apagarIa(a.id)); }}>apagar</button>
              </span>
            </div>
            {a.descricao && <p className="mt-1 whitespace-pre-wrap text-ink-300">{a.descricao}</p>}
            <p className="mt-1 text-ink-300">Serve para: {a.servicos.map((x) => CURTO[x]).join(', ')}</p>
            {a.servicos.includes('texto') && <p className="text-ink-400">Modelos de texto: {a.modelos.length ? a.modelos.join(', ') : 'o padrão da API'}</p>}
            {a.servicos.includes('voz') && <p className="text-ink-400">Narração: {a.modelosVoz.length ? a.modelosVoz.join(', ') : 'modelo padrão'} · voz {a.voz || 'a do canal'}</p>}
            {a.servicos.includes('imagem') && <p className="text-ink-400">Modelos de imagem: {a.modelosImagem.length ? a.modelosImagem.join(', ') : 'o padrão'}</p>}
            <p className="text-ink-500">{FORMATO[a.formato]} · {a.url} · chave …{a.chaveFim}</p>
            {!a.chaveOk && <p className="text-state-error">A senha do servidor mudou: edite e cole a chave de novo.</p>}
            {teste[a.id] && <pre className="mt-1 whitespace-pre-wrap font-mono text-[10px] text-ink-300">{teste[a.id]}</pre>}
          </li>
        ))}
      </ul>
      {apis.length === 0 && !form && <p className="text-amber-400">Nenhuma API cadastrada aqui ainda.</p>}

      {amb.length > 0 && (
        <p className="mt-2 text-ink-400">Texto também pelas variáveis da Railway (usadas depois destas): {amb.map((x) => x.nome).join(', ')}.</p>
      )}

      {form ? (
        <div className="mt-3 space-y-2 rounded border border-brand/40 p-2">
          <label className="block text-ink-300">Nome
            <input className={campo} value={form.nome} onChange={(e) => set('nome', e.target.value)} placeholder="ex.: Minha revenda de IA" maxLength={80} />
          </label>
          <label className="block text-ink-300">Descrição: o que é esta API e quais modelos tem
            <textarea className={campo} rows={3} value={form.descricao} onChange={(e) => set('descricao', e.target.value)}
              placeholder="ex.: Revenda com Claude, GPT e Gemini numa chave só. Tem claude-sonnet, gpt-4.1, gemini-2.5-pro…" maxLength={2000} />
          </label>
          <label className="block text-ink-300">Formato (está na documentação do site)
            <select className={campo} value={form.formato} onChange={(e) => set('formato', e.target.value)}>
              {(Object.keys(FORMATO) as IaFormato[]).map((f) => <option key={f} value={f}>{FORMATO[f]}</option>)}
            </select>
          </label>
          <label className="block text-ink-300">Endereço da API (base URL)
            <input className={campo} value={form.url} onChange={(e) => set('url', e.target.value)} placeholder={form.formato === 'beatapi' ? 'https://api.beatapi.io' : 'ex.: https://api.site-da-ia.com/v1'} inputMode="url" />
          </label>
          <label className="block text-ink-300">Chave da API {form.id && <span className="text-ink-500">(deixe vazio para manter a atual)</span>}
            <input className={campo} type="password" autoComplete="off" value={form.chave} onChange={(e) => set('chave', e.target.value)} placeholder="cole a chave aqui" />
          </label>
          <fieldset className="text-ink-300">
            <legend>Serve para (marque tudo o que a API faz)</legend>
            {(Object.keys(SERVICO) as IaServico[]).map((sv) => {
              const pode = PODE[form.formato].includes(sv);
              return (
                <label key={sv} className={`mt-1 flex items-center gap-2 ${pode ? '' : 'opacity-40'}`}>
                  <input type="checkbox" disabled={!pode} checked={serve(sv)} onChange={(e) => marcar(sv, e.target.checked)} />
                  {SERVICO[sv]}{!pode && ' (não nesse formato)'}
                </label>
              );
            })}
          </fieldset>
          {serve('texto') && (
            <label className="block text-ink-300">Modelos de texto (um por linha, o primeiro é o preferido)
              <textarea className={campo} rows={3} value={form.modelos} onChange={(e) => set('modelos', e.target.value)} placeholder={form.formato === 'beatapi' ? 'ex.:\nclaude-sonnet-5-5\nclaude-haiku-5-5' : 'ex.:\nclaude-sonnet-4-5\ngpt-4.1\ngemini-2.5-pro'} />
            </label>
          )}
          {serve('voz') && (
            <>
              <label className="block text-ink-300">Modelos de narração (um por linha)
                <textarea className={campo} rows={2} value={form.modelosVoz} onChange={(e) => set('modelosVoz', e.target.value)}
                  placeholder={form.formato === 'elevenlabs' ? 'ex.:\neleven_multilingual_v2\neleven_v3' : form.formato === 'beatapi' ? 'ex.:\nseed-tts-3.0' : 'ex.:\ntts-1-hd\ngpt-4o-mini-tts'} />
              </label>
              <label className="block text-ink-300">ID ou nome da voz nesta API {form.formato === 'elevenlabs' && <span className="text-ink-500">(vazio = a mesma voz do canal)</span>}
                <input className={campo} value={form.voz} onChange={(e) => set('voz', e.target.value)} placeholder={form.formato === 'elevenlabs' ? 'ex.: o ID da voz na ElevenLabs' : form.formato === 'beatapi' ? 'ex.: arthur_pt_br' : 'ex.: onyx'} />
              </label>
            </>
          )}
          {serve('imagem') && (
            <label className="block text-ink-300">Modelos de imagem (um por linha)
              <textarea className={campo} rows={2} value={form.modelosImagem} onChange={(e) => set('modelosImagem', e.target.value)}
                placeholder={form.formato === 'gemini' ? 'ex.:\ngemini-2.5-flash-image' : form.formato === 'beatapi' ? 'ex.:\nnano-banana-2\nseedream-5.5\nflux-3.1-image' : 'ex.:\ngpt-image-1\nflux-pro'} />
            </label>
          )}
          <label className="flex items-center gap-2 text-ink-300">
            <input type="checkbox" checked={form.ativa} onChange={(e) => set('ativa', e.target.checked)} /> Ligada (os agentes podem usar)
          </label>
          <div className="flex gap-2">
            <button type="button" disabled={salvando} onClick={() => void salvar()} className="rounded bg-brand px-3 py-1 font-medium text-ink-950 disabled:opacity-50">
              {salvando ? 'Salvando…' : 'Salvar'}
            </button>
            <button type="button" onClick={() => setForm(null)} className="rounded border border-ink-700 px-3 py-1 text-ink-300">Cancelar</button>
          </div>
          <p className="text-ink-500">A chave fica guardada cifrada no servidor e não aparece mais na tela, só os 4 últimos dígitos.</p>
        </div>
      ) : (
        <button type="button" onClick={() => setForm({ ...vazio })}
          className="mt-3 w-full rounded-md border border-dashed border-brand/60 px-3 py-1.5 text-brand hover:bg-brand/10">+ Adicionar API</button>
      )}
    </div>
  );
}
