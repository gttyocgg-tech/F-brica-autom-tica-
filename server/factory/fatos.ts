// ============================================================
// server/factory/fatos.ts — checagem de fatos reais e diretrizes do YouTube no roteiro
//
// Regra: o que é fato do mundo real (data, número, nome de pessoa/lugar/empresa real, estatística, ciência, história)
// só fica no roteiro se uma fonte confirmar. Errado ou não confirmado vira problema GRAVE e o Roteirista corrige
// (troca pelo dado certo ou tira). A história inventada do canal (personagens, "dia 37") não é checada aqui:
// ela só precisa ser coerente, e isso o Auditor já confere.
//
// Fontes, na ordem: Gemini com busca no Google (GEMINI_API_KEY) → Perplexity (PERPLEXITY_API_KEY) → Wikipédia.
// ============================================================
import { lerJson, type Llm } from './llm.ts';

/** Resumo das diretrizes da comunidade e das regras de anúncio do YouTube que valem para roteiro. */
export const DIRETRIZES_YOUTUBE = [
  'Violência: pode haver tensão, luta e perigo, mas sem descrição gráfica de ferimentos, sangue, tortura, mutilação ou morte em detalhe (isso tira a monetização ou derruba o vídeo).',
  'Nada de instrução perigosa que dê para copiar: fazer arma, explosivo, veneno, droga, armadilha que fere pessoas, como machucar alguém ou a si mesmo.',
  'Suicídio e automutilação: não mostrar método nem glamourizar. Se o tema aparecer, tratar com cuidado.',
  'Crianças: nunca em situação sexual, nem sofrendo violência detalhada.',
  'Sem conteúdo sexual explícito ou nudez descrita.',
  'Sem discurso de ódio, ofensa ou estereótipo contra grupos (raça, religião, origem, gênero, orientação, deficiência).',
  'Sem assédio, ameaça ou acusação contra pessoa real identificável. Pessoa real só com fato confirmado.',
  'Sem desinformação: nada de afirmação falsa sobre saúde, vacina, eleição, tragédia real ou ciência apresentada como verdade.',
  'Tragédias e eventos reais com vítimas: respeito, sem sensacionalismo nem piada.',
  'Palavrão: nenhum no primeiro minuto e evitar no resto (palavrão forte no começo limita os anúncios).',
  'Título e capa honestos: o vídeo precisa entregar o que o título promete (sem enganar o espectador).',
  'Conteúdo original: narrativa própria, sem copiar texto de outro canal (regra de conteúdo reutilizado).',
].map((r) => `- ${r}`).join('\n');

export type StatusFato = 'confirmado' | 'errado' | 'sem_fonte';
export interface Fato { parte: number; trecho: string; afirmacao: string; busca: string; status?: StatusFato; correcao?: string; fontes?: string[] }
export interface ChecagemFatos { fatos: Fato[]; fonte: string; avisos: string[] }

/** Quem confere: recebe as afirmações e devolve o status de cada uma (mesma ordem). */
export type Verificador = (fatos: Fato[], llm: Llm) => Promise<{ nome: string; resultado: Pick<Fato, 'status' | 'correcao' | 'fontes'>[] }>;

const MAX_FATOS = 20;

/** 1. a IA lista só o que é fato do mundo real (não a ficção do canal). */
export async function extrairFatos(partes: string[], llm: Llm): Promise<Fato[]> {
  const j = lerJson(await llm(
    'Você separa FATOS DO MUNDO REAL num roteiro de YouTube para serem checados. Fato real = data, ano, número, estatística, nome de pessoa/lugar/empresa/produto real, ' +
    'acontecimento histórico, informação científica, médica, técnica ou de lei. NÃO liste o que é da história inventada (personagens fictícios, o que acontece com eles, "no dia 37", ' +
    'números da trama). Se o roteiro é ficção sobre um cenário real (ex.: zumbis em São Paulo), liste só o que é afirmado como verdade sobre o mundo real (ex.: "a Paulista tem 2,8 km").',
    [{ role: 'user', text: `ROTEIRO por partes:\n${partes.map((t, i) => `[PARTE ${i + 1}]\n${t}`).join('\n\n')}\n\n` +
      `Responda SOMENTE em JSON: {"fatos":[{"parte":1,"trecho":"frase exata do roteiro","afirmacao":"o fato em uma frase","busca":"termos para pesquisar"}]}. No máximo ${MAX_FATOS}, os mais importantes primeiro. Sem fatos reais: {"fatos":[]}.` }],
    { json: true })) as { fatos?: unknown[] };
  return (Array.isArray(j.fatos) ? j.fatos : []).map((x) => x as Record<string, unknown>).map((f) => ({
    parte: Math.max(1, Math.min(partes.length, Number(f.parte) || 1)),
    trecho: String(f.trecho ?? '').slice(0, 400), afirmacao: String(f.afirmacao ?? '').slice(0, 400), busca: String(f.busca ?? f.afirmacao ?? '').slice(0, 160),
  })).filter((f) => f.afirmacao).slice(0, MAX_FATOS);
}

const PEDIDO = (fatos: Fato[]) =>
  'Confira cada afirmação abaixo pesquisando fontes confiáveis. Para cada uma diga: "confirmado" (fonte confiável diz o mesmo), "errado" (fonte diz outra coisa: dê o dado certo) ' +
  'ou "sem_fonte" (não achou confirmação). Seja rigoroso com datas, números e nomes: um ano ou número diferente é "errado".\n\n' +
  fatos.map((f, i) => `${i}. ${f.afirmacao}`).join('\n') +
  '\n\nResponda SOMENTE em JSON: {"fatos":[{"indice":0,"status":"confirmado|errado|sem_fonte","correcao":"dado certo ou vazio","fonte":"link da fonte"}]}';

function lerResultado(texto: string, n: number, fontesExtras: string[] = []): Pick<Fato, 'status' | 'correcao' | 'fontes'>[] {
  const j = lerJson(texto) as { fatos?: { indice?: number; status?: string; correcao?: string; fonte?: string }[] };
  const out: Pick<Fato, 'status' | 'correcao' | 'fontes'>[] = Array.from({ length: n }, () => ({ status: 'sem_fonte' as StatusFato, correcao: '', fontes: [] }));
  for (const r of Array.isArray(j.fatos) ? j.fatos : []) {
    const i = Number(r.indice);
    if (!Number.isInteger(i) || i < 0 || i >= n) continue;
    const st = (['confirmado', 'errado', 'sem_fonte'].includes(String(r.status)) ? r.status : 'sem_fonte') as StatusFato;
    const fonte = String(r.fonte ?? '').trim();
    out[i] = { status: st, correcao: String(r.correcao ?? '').slice(0, 400), fontes: [...(/^https?:\/\//.test(fonte) ? [fonte.slice(0, 300)] : []), ...fontesExtras].slice(0, 4) };
  }
  // "confirmado" sem nenhuma fonte não vale
  for (const r of out) if (r.status === 'confirmado' && !r.fontes?.length) r.status = 'sem_fonte';
  return out;
}

/** Gemini com a busca do Google ligada (a resposta vem com os links que ele usou). */
export const verificarComGemini: Verificador = async (fatos) => {
  const chave = process.env.GEMINI_API_KEY;
  if (!chave) throw new Error('sem GEMINI_API_KEY');
  const modelo = process.env.FABRICA_MODELO_FATOS || process.env.GEMINI_MODEL?.split(',')[0]?.trim() || 'gemini-3.5-flash-lite';
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
    method: 'POST', signal: AbortSignal.timeout(120_000),
    headers: { 'x-goog-api-key': chave, 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: PEDIDO(fatos) }] }], tools: [{ google_search: {} }], generationConfig: { temperature: 0 } }),
  });
  if (!r.ok) throw new Error(`Gemini ${r.status}`);
  const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] }; groundingMetadata?: { groundingChunks?: { web?: { uri?: string } }[] } }[] };
  const c = j.candidates?.[0];
  const links = (c?.groundingMetadata?.groundingChunks ?? []).map((g) => g.web?.uri ?? '').filter(Boolean);
  if (!links.length) throw new Error('Gemini respondeu sem pesquisar');
  return { nome: 'Google (Gemini)', resultado: lerResultado((c?.content?.parts ?? []).map((p) => p.text ?? '').join(''), fatos.length, links.slice(0, 2)) };
};

/** Perplexity (sonar) pesquisa na web e devolve as citações. */
export const verificarComPerplexity: Verificador = async (fatos) => {
  const chave = process.env.PERPLEXITY_API_KEY;
  if (!chave) throw new Error('sem PERPLEXITY_API_KEY');
  const r = await fetch('https://api.perplexity.ai/chat/completions', {
    method: 'POST', signal: AbortSignal.timeout(120_000),
    headers: { Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'sonar', temperature: 0, messages: [{ role: 'user', content: PEDIDO(fatos) }] }),
  });
  if (!r.ok) throw new Error(`Perplexity ${r.status}`);
  const j = (await r.json()) as { choices?: { message?: { content?: string } }[]; citations?: string[] };
  return { nome: 'Perplexity', resultado: lerResultado(j.choices?.[0]?.message?.content ?? '', fatos.length, (j.citations ?? []).slice(0, 2)) };
};

const UA = { 'User-Agent': 'FabricaDeVideos/1.0 (checagem de fatos)' };
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Procura na Wikipédia (português, depois inglês) e devolve trechos com o link. */
export async function buscarWikipedia(termo: string): Promise<{ url: string; texto: string }[]> {
  const out: { url: string; texto: string }[] = [];
  for (const lang of ['pt', 'en']) {
    const api = `https://${lang}.wikipedia.org/w/api.php`;
    const s = await fetch(`${api}?action=query&list=search&srsearch=${encodeURIComponent(termo)}&srlimit=2&format=json`, { headers: UA, signal: AbortSignal.timeout(15_000) });
    if (s.status === 429) throw new Error('Wikipédia limitou as buscas');
    if (!s.ok) continue;
    const ids = (((await s.json()) as { query?: { search?: { pageid: number }[] } }).query?.search ?? []).map((x) => x.pageid);
    if (!ids.length) continue;
    await espera(300);
    const e = await fetch(`${api}?action=query&prop=extracts|info&inprop=url&explaintext=1&exchars=2500&pageids=${ids.join('|')}&format=json`, { headers: UA, signal: AbortSignal.timeout(15_000) });
    if (!e.ok) continue;
    const pages = ((await e.json()) as { query?: { pages?: Record<string, { fullurl?: string; extract?: string }> } }).query?.pages ?? {};
    for (const p of Object.values(pages)) if (p.extract && p.fullurl) out.push({ url: p.fullurl, texto: p.extract });
    if (out.length) break;
  }
  return out;
}

/** Wikipédia + a IA do Auditor lendo os trechos achados. */
export function verificarComWikipedia(buscar = buscarWikipedia): Verificador {
  return async (fatos, llm) => {
    const achados: { url: string; texto: string }[][] = [];
    let falhas = 0;
    for (const f of fatos) {
      try { achados.push(await buscar(f.busca)); } catch { achados.push([]); falhas++; }
      await espera(400);
    }
    if (falhas === fatos.length) throw new Error('Wikipédia indisponível');
    const texto = await llm(
      'Você é um checador de fatos rigoroso. Use SOMENTE os trechos das fontes abaixo: se o trecho não confirma a afirmação, é "sem_fonte". Não use sua memória.',
      [{ role: 'user', text: fatos.map((f, i) => `${i}. ${f.afirmacao}\nFONTES:\n${achados[i].map((a) => `[${a.url}] ${a.texto.slice(0, 1800)}`).join('\n') || '(nada encontrado)'}`).join('\n\n') +
        '\n\nResponda SOMENTE em JSON: {"fatos":[{"indice":0,"status":"confirmado|errado|sem_fonte","correcao":"dado certo ou vazio","fonte":"link usado"}]}' }],
      { json: true });
    return { nome: 'Wikipédia', resultado: lerResultado(texto, fatos.length) };
  };
}

export const VERIFICADORES: Verificador[] = [verificarComGemini, verificarComPerplexity, verificarComWikipedia()];

/** 2. extrai e confere. Se nenhuma fonte funcionar, tudo fica "sem_fonte" (e sai do roteiro). */
export async function checarFatos(partes: string[], llm: Llm, verificadores: Verificador[] = VERIFICADORES): Promise<ChecagemFatos> {
  const fatos = await extrairFatos(partes, llm);
  if (!fatos.length) return { fatos, fonte: '—', avisos: [] };
  const avisos: string[] = [];
  for (const v of verificadores) {
    try {
      const { nome, resultado } = await v(fatos, llm);
      return { fatos: fatos.map((f, i) => ({ ...f, ...resultado[i] })), fonte: nome, avisos };
    } catch (e) {
      avisos.push(e instanceof Error ? e.message : String(e));
    }
  }
  return { fatos: fatos.map((f) => ({ ...f, status: 'sem_fonte', correcao: '', fontes: [] })), fonte: 'nenhuma (busca indisponível)', avisos };
}

/** Vira problemas para o Roteirista: errado → trocar pelo dado certo; sem fonte → tirar ou deixar sem o dado exato. */
export function problemasDosFatos(c: ChecagemFatos): { parte: number; gravidade: 'grave'; trecho: string; problema: string; correcao: string }[] {
  return c.fatos.filter((f) => f.status !== 'confirmado').map((f) => f.status === 'errado'
    ? { parte: f.parte, gravidade: 'grave' as const, trecho: f.trecho, problema: `fato ERRADO: "${f.afirmacao}"`, correcao: f.correcao ? `o certo é: ${f.correcao}${f.fontes?.[0] ? ` (fonte: ${f.fontes[0]})` : ''}` : 'tirar essa informação' }
    : { parte: f.parte, gravidade: 'grave' as const, trecho: f.trecho, problema: `fato sem confirmação: "${f.afirmacao}"`, correcao: 'tirar esse dado ou reescrever sem data, número ou nome exato (só fica o que uma fonte confirma)' });
}

export function relatorioDosFatos(c: ChecagemFatos): string {
  if (!c.fatos.length) return 'Nenhum fato do mundo real no roteiro (só a história do canal).\n';
  const icone = { confirmado: '✅', errado: '❌', sem_fonte: '⚠️' } as const;
  return `Fonte da checagem: ${c.fonte}${c.avisos.length ? ` (tentativas que falharam: ${c.avisos.join('; ')})` : ''}\n\n` +
    c.fatos.map((f) => `- ${icone[f.status ?? 'sem_fonte']} parte ${f.parte}: ${f.afirmacao}${f.correcao ? ` → ${f.correcao}` : ''}${f.fontes?.length ? `\n  fontes: ${f.fontes.join(' · ')}` : ''}`).join('\n') + '\n';
}
