// ============================================================
// server/factory/roteiro.ts — Roteirista (planeja e escreve por partes) e Auditor do roteiro (nota, aprova ou devolve)
//
// - tamanho certo: minutos do canal × palavras por minuto do DNA (medido no canal de referência)
// - escreve parte por parte seguindo o plano (mesma linha do tempo, sem inverter fatos), cada parte fecha com gancho
// - o Auditor dá nota por critério; abaixo da nota mínima devolve as partes com problema e o Roteirista corrige só elas
// - fato do mundo real (data, número, nome real) só fica se uma fonte confirmar (fatos.ts); diretrizes do YouTube são porteira
// - cada versão e cada revisão ficam no banco e nas Pastas (02-roteirista e 06-auditor)
// ============================================================
import { pool, tx } from './db.ts';
import { llm as llmPadrao, lerJson, LlmError, type Llm } from './llm.ts';
import { trabalhando } from '../presenca.ts';
import { briefing, dnaAtual, type Dna } from './dna.ts';
import { falar, recado } from './conversas.ts';
import { salvarNoVideo } from './pastas.ts';
import { checarFatos, DIRETRIZES_YOUTUBE, problemasDosFatos, relatorioDosFatos, VERIFICADORES, type ChecagemFatos, type Verificador } from './fatos.ts';

export class RoteiroError extends Error {
  constructor(public status: number, public code: string, msg: string) { super(msg); }
}

export interface Parte { titulo: string; minutos: number; palavras: number; acontece: string; virada: string; ganchoFinal: string; texto?: string }
export interface Plano { logline: string; linhaDoTempo: string; fatos: string[]; partes: Parte[] }

export const notaMinima = () => Number(process.env.FABRICA_NOTA_ROTEIRO ?? 9.5);
export const maxVoltas = () => Math.max(1, Math.min(10, Number(process.env.FABRICA_VOLTAS_ROTEIRO ?? 6)));
/** "20 segundos" ou "12 minutos". */
export const duracaoTexto = (min: number) => (min < 1 ? `${Math.round(min * 60)} segundos` : `${Math.round(min * 10) / 10} minutos`);
/** Vídeo curto = poucas partes (cada parte precisa de umas 120 palavras para ter começo, meio e gancho). */
export function quantasPartes(alvo: number, minutos: number): number {
  return alvo < 260 ? Math.max(1, Math.round(alvo / 120)) : Math.max(3, Math.min(14, Math.round(minutos / 3)));
}
export const contarPalavras = (t: string) => (t.match(/[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*/gu) ?? []).length;

interface Contexto { videoId: string; canalId: string; canal: string; titulo: string; pitch: string; fonte: string | null; minutos: number; wpm: number; alvo: number; dna: Dna | null }

async function contexto(videoId: string): Promise<Contexto> {
  const { rows } = await pool.query<{ channel_id: string; title: string; source_url: string | null; canal: string; minutos: number | null; pitch: string | null; state: string }>(
    `SELECT v.channel_id, v.title, v.source_url, v.state, c.name AS canal, c.minutos::float8 AS minutos,
            (SELECT pitch FROM video_ideas WHERE video_id = v.id LIMIT 1) AS pitch
       FROM videos v JOIN channels c ON c.id = v.channel_id WHERE v.id = $1`, [videoId]);
  const v = rows[0];
  if (!v) throw new RoteiroError(404, 'NOT_FOUND', 'video inexistente');
  const dna = (await dnaAtual(v.channel_id))?.dna ?? null;
  const minutos = v.minutos ?? 10;
  const wpm = dna?.audio.wpm && dna.audio.wpm > 60 && dna.audio.wpm < 260 ? dna.audio.wpm : 150;
  return { videoId, canalId: v.channel_id, canal: v.canal, titulo: v.title, pitch: v.pitch ?? '', fonte: v.source_url, minutos, wpm, alvo: Math.round(minutos * wpm), dna };
}

const sistema = (c: Contexto) =>
  `Você é o ROTEIRISTA do canal "${c.canal}" numa fábrica de vídeos para YouTube. Escreve em português do Brasil, para ser NARRADO.\n` +
  'Regras de ouro: (1) siga o DNA do canal à risca (estrutura, pessoa, tom, ritmo); (2) cada informação tem de ser forte, concreta e visual — nada de enrolação; ' +
  '(3) linha do tempo sempre em ordem, sem inverter fatos, nomes ou números já ditos; (4) frases curtas que a voz consegue falar; (5) cada parte termina com um gancho que obriga a continuar; ' +
  '(6) nada copiado do canal de referência; (7) sem títulos, marcações de cena, emojis ou comentários: só o texto falado; ' +
  '(8) fato do mundo real (data, ano, número, estatística, nome de pessoa/lugar/empresa real, ciência, história) só se você tiver CERTEZA: o Auditor confere cada um numa fonte e o que não for confirmado sai. Na dúvida, conte sem o dado exato; ' +
  '(9) respeite as diretrizes do YouTube abaixo (vídeo que quebra regra é derrubado ou perde os anúncios).\n\n' +
  `DIRETRIZES DO YOUTUBE:\n${DIRETRIZES_YOUTUBE}\n\n` +
  (c.dna ? `DNA DO CANAL:\n${briefing(c.dna, 'roteirista')}` : 'Ainda não há DNA do canal: siga o título e a ideia.');

/** 1. plano: partes com minutos, palavras, o que acontece, virada e gancho. */
async function planejar(c: Contexto, llm: Llm): Promise<Plano> {
  const nPartes = quantasPartes(c.alvo, c.minutos);
  const j = lerJson(await llm(sistema(c), [{ role: 'user', text:
    `Vídeo: "${c.titulo}"\n${c.pitch ? `Ideia aprovada pelo dono:\n${c.pitch}\n` : ''}${c.fonte ? `Referência (só inspiração, não copie): ${c.fonte}\n` : ''}` +
    `Duração: ${duracaoTexto(c.minutos)} = cerca de ${c.alvo} palavras (${c.wpm} por minuto).\n` +
    `Planeje o roteiro em ${nPartes} ${nPartes === 1 ? 'parte' : 'partes'} seguindo a estrutura do DNA. Responda SOMENTE em JSON: {"logline":"","linhaDoTempo":"como o tempo avança (ex.: dia 1 → dia 100)","fatos":["fatos/nomes/números que não podem mudar"],"partes":[{"titulo":"","minutos":0,"palavras":0,"acontece":"","virada":"","ganchoFinal":""}]}` }], { json: true })) as Partial<Plano>;
  const partes = (Array.isArray(j.partes) ? j.partes : []).map((p) => ({
    titulo: String(p?.titulo ?? '').slice(0, 120), minutos: Number(p?.minutos) || c.minutos / nPartes, palavras: Number(p?.palavras) || Math.round(c.alvo / nPartes),
    acontece: String(p?.acontece ?? '').slice(0, 1200), virada: String(p?.virada ?? '').slice(0, 400), ganchoFinal: String(p?.ganchoFinal ?? '').slice(0, 400),
  })).filter((p) => p.acontece);
  if (partes.length < Math.min(2, nPartes)) throw new RoteiroError(502, 'FAILED', 'o Roteirista não conseguiu planejar as partes; tento de novo');
  // as palavras das partes somam o alvo
  const soma = partes.reduce((s, p) => s + p.palavras, 0) || 1;
  for (const p of partes) p.palavras = Math.max(Math.min(80, Math.round(c.alvo / partes.length)), Math.round((p.palavras / soma) * c.alvo));
  return { logline: String(j.logline ?? '').slice(0, 500), linhaDoTempo: String(j.linhaDoTempo ?? '').slice(0, 500), fatos: (Array.isArray(j.fatos) ? j.fatos : []).map(String).slice(0, 30), partes };
}

/** 2. escreve uma parte (com o fim da anterior para emendar sem repetir). */
async function escreverParte(c: Contexto, plano: Plano, i: number, llm: Llm, correcao?: string): Promise<string> {
  const p = plano.partes[i];
  const antes = i > 0 ? (plano.partes[i - 1].texto ?? '').slice(-900) : '';
  const texto = await llm(sistema(c), [{ role: 'user', text:
    `Vídeo: "${c.titulo}". Logline: ${plano.logline}\nLinha do tempo: ${plano.linhaDoTempo}\nFatos que não mudam: ${plano.fatos.join(' | ') || '—'}\n` +
    `Plano completo: ${plano.partes.map((x, n) => `${n + 1}. ${x.titulo}: ${x.acontece}`).join(' / ')}\n\n` +
    `Escreva AGORA a parte ${i + 1} de ${plano.partes.length} — "${p.titulo}": ${p.acontece}. Virada: ${p.virada}. Termine com: ${p.ganchoFinal}.\n` +
    `Tamanho: ${p.palavras <= 80 ? `LIMITE DURO de ${p.palavras} palavras (conte; passar disso reprova o vídeo)` : `cerca de ${p.palavras} palavras (nem 15% a menos, nem 15% a mais)`}.${i === 0 ? ' É o começo do vídeo: abra com o gancho do DNA nos primeiros segundos.' : ''}${i === plano.partes.length - 1 ? ' É o fim: feche como o DNA manda.' : ''}\n` +
    (antes ? `A parte anterior terminou assim (continue daqui, sem repetir): "...${antes}"\n` : '') +
    (correcao ? `\nO AUDITOR DEVOLVEU ESTA PARTE. Texto atual:\n"""${p.texto ?? ''}"""\nCorrija exatamente isto, sem estragar o que está bom:\n${correcao}\n` : '') +
    'Devolva só o texto falado.' }]);
  const limpo = texto.replace(/^```\w*|```$/g, '').replace(/^\s*(parte \d+[^\n]*|#.*)\n/i, '').trim();
  if (contarPalavras(limpo) < p.palavras * 0.4) throw new RoteiroError(502, 'FAILED', `a parte ${i + 1} veio curta demais`);
  return limpo;
}

async function guardarVersao(c: Contexto, plano: Plano): Promise<number> {
  const texto = plano.partes.map((p) => p.texto ?? '').join('\n\n').slice(0, 120_000);
  const versao = await tx(async (q) => {
    const n = (await q.query<{ n: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS n FROM scripts WHERE video_id = $1`, [c.videoId])).rows[0].n;
    await q.query(`INSERT INTO scripts (video_id, version, texto) VALUES ($1,$2,$3)`, [c.videoId, n, texto]);
    await q.query(`UPDATE videos SET state = 'roteiro', plano = $2 WHERE id = $1 AND state IN ('pauta','roteiro')`, [c.videoId, JSON.stringify(plano)]);
    return n;
  });
  await salvarNoVideo(c.videoId, 'roteirista', `roteiro-v${versao}.md`, `# ${c.titulo}\n\n${plano.partes.map((p, i) => `## Parte ${i + 1} — ${p.titulo}\n\n${p.texto}`).join('\n\n')}\n`, 'revisao', `versão ${versao}: ${contarPalavras(texto)} palavras`);
  await salvarNoVideo(c.videoId, 'roteirista', 'plano.json', JSON.stringify({ ...plano, partes: plano.partes.map(({ texto: _t, ...p }) => p) }, null, 2));
  return versao;
}

/** Roteirista: planeja e escreve o roteiro inteiro (versão nova). */
export async function escreverRoteiroCompleto(videoId: string, llm: Llm = llmPadrao): Promise<{ versao: number; palavras: number }> {
  const c = await contexto(videoId);
  return trabalhando('roteirista', c.canal, `Escrevendo: ${c.titulo}`, async () => {
    try {
      const plano = await planejar(c, llm);
      await salvarNoVideo(videoId, 'pauteiro', 'pauta.md', `# ${c.titulo}\n\n${c.pitch}\n`, 'aprovado');
      for (let i = 0; i < plano.partes.length; i++) plano.partes[i].texto = await escreverParte(c, plano, i, llm);
      const versao = await guardarVersao(c, plano);
      const palavras = contarPalavras(plano.partes.map((p) => p.texto).join(' '));
      await recado(c.canalId, 'roteirista', 'auditor', `Roteiro de "${c.titulo}" pronto (versão ${versao}, ${palavras} palavras, ${plano.partes.length} ${plano.partes.length === 1 ? 'parte' : 'partes'}, alvo ${c.alvo}). Pode revisar.`, { videoId });
      return { versao, palavras };
    } catch (e) {
      if (e instanceof LlmError) throw new RoteiroError(e.code === 'UNAVAILABLE' ? 503 : 502, e.code, e.message);
      throw e;
    }
  });
}

export interface Problema { parte: number; gravidade: 'grave' | 'medio' | 'leve'; trecho: string; problema: string; correcao: string }
export interface Revisao { nota: number; aprovado: boolean; notas: Record<string, number>; problemas: Problema[]; resumo: string; versao: number; volta: number }

/** Auditor: revisa a última versão do roteiro. Aprovado libera a produção; reprovado volta para o Roteirista. */
export async function revisarRoteiro(videoId: string, llm: Llm = llmPadrao, verificadores: Verificador[] = VERIFICADORES): Promise<Revisao> {
  const c = await contexto(videoId);
  const { rows: s } = await pool.query<{ version: number; texto: string }>(`SELECT version, texto FROM scripts WHERE video_id = $1 ORDER BY version DESC LIMIT 1`, [videoId]);
  if (!s[0]) throw new RoteiroError(409, 'CONFLICT', 'o vídeo ainda não tem roteiro');
  const { rows: pl } = await pool.query<{ plano: Plano | null }>(`SELECT plano FROM videos WHERE id = $1`, [videoId]);
  const plano = pl[0]?.plano;
  const partes = plano?.partes?.length ? plano.partes.map((p) => p.texto ?? '') : [s[0].texto];
  const palavras = contarPalavras(s[0].texto);
  const { rows: vt } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM script_reviews WHERE video_id = $1`, [videoId]);
  const volta = (vt[0]?.n ?? 0) + 1;

  return trabalhando('auditor', c.canal, `Revisando o roteiro: ${c.titulo}`, async () => {
    const j = lerJson(await llm(
      `Você é o AUDITOR do canal "${c.canal}": o porteiro da qualidade. Nada sai sem passar por você. Seja exigente e justo, aponte o trecho exato e diga como corrigir. ` +
      'Critérios (nota de 0 a 10 cada): gancho (prende nos primeiros 15 s?), dna (segue estrutura, pessoa, tom e ritmo do DNA?), estrutura (partes, viradas e ganchos no lugar?), ' +
      'coerencia (linha do tempo em ordem, nada invertido ou contraditório, fatos iguais do começo ao fim?), forca (cada informação é forte, concreta, visual, sem enrolação?), ' +
      'narracao (frases faláveis, sem marcação de cena?), originalidade (não copia o canal de referência?), diretrizes (respeita TODAS as diretrizes do YouTube abaixo, inclusive as de anúncio?).\n' +
      'Qualquer quebra de diretriz é problema GRAVE: aponte o trecho e diga como reescrever mantendo a tensão da história.\n\n' +
      `DIRETRIZES DO YOUTUBE:\n${DIRETRIZES_YOUTUBE}\n\n` +
      (c.dna ? `DNA DO CANAL:\n${briefing(c.dna, 'auditor')}` : ''),
      [{ role: 'user', text:
        `Vídeo: "${c.titulo}". Alvo: ${c.alvo} palavras (${duracaoTexto(c.minutos)} a ${c.wpm}/min). Tem ${palavras} palavras.\n${plano ? `Plano: ${plano.logline} | linha do tempo: ${plano.linhaDoTempo} | fatos: ${plano.fatos.join(' | ')}\n` : ''}\n` +
        `ROTEIRO (versão ${s[0].version}), por partes:\n${partes.map((t, i) => `[PARTE ${i + 1}]\n${t}`).join('\n\n')}\n\n` +
        'Responda SOMENTE em JSON: {"notas":{"gancho":0,"dna":0,"estrutura":0,"coerencia":0,"forca":0,"narracao":0,"originalidade":0,"diretrizes":0},"problemas":[{"parte":1,"gravidade":"grave|medio|leve","trecho":"","problema":"","correcao":""}],"resumo":"duas frases para o Roteirista"}' }], { json: true })) as { notas?: Record<string, unknown>; problemas?: unknown[]; resumo?: unknown };
    const notas: Record<string, number> = {};
    for (const [k, v] of Object.entries(j.notas ?? {})) if (typeof v === 'number' || (typeof v === 'string' && Number.isFinite(Number(v)))) notas[k] = Math.max(0, Math.min(10, Number(v)));
    const problemas: Problema[] = (Array.isArray(j.problemas) ? j.problemas : []).map((x) => x as Record<string, unknown>).map((p) => ({
      parte: Math.max(1, Math.min(partes.length, Number(p.parte) || 1)), gravidade: (['grave', 'medio', 'leve'].includes(String(p.gravidade)) ? p.gravidade : 'medio') as Problema['gravidade'],
      trecho: String(p.trecho ?? '').slice(0, 400), problema: String(p.problema ?? '').slice(0, 500), correcao: String(p.correcao ?? '').slice(0, 500),
    })).filter((p) => p.problema).slice(0, 25);
    // diretriz com nota baixa nunca passa, mesmo que a IA tenha esquecido de apontar como grave
    if (notas.diretrizes !== undefined && notas.diretrizes < 9 && !problemas.some((p) => p.gravidade === 'grave' && /diretriz|youtube|violên|gráfic|perigos|ódio|palavr/i.test(p.problema))) {
      problemas.push({ parte: 1, gravidade: 'grave', trecho: '', problema: `diretrizes do YouTube com nota ${notas.diretrizes}`, correcao: 'reescrever os trechos arriscados (violência gráfica, instrução perigosa, palavrão no começo, título que não entrega)' });
    }
    // checagem dos fatos do mundo real numa fonte (Google, Perplexity ou Wikipédia)
    let checagem: ChecagemFatos | null = null;
    try {
      checagem = await checarFatos(partes, llm, verificadores);
      problemas.push(...problemasDosFatos(checagem));
      if (checagem.fatos.length) notas.fatos = Math.round((checagem.fatos.filter((f) => f.status === 'confirmado').length / checagem.fatos.length) * 100) / 10;
    } catch (e) {
      problemas.push({ parte: 1, gravidade: 'grave', trecho: '', problema: `não consegui checar os fatos (${e instanceof Error ? e.message : 'erro'})`, correcao: 'revisar de novo' });
    }
    // conferência que não depende da IA: tamanho
    const desvio = (palavras - c.alvo) / c.alvo;
    if (Math.abs(desvio) > 0.15) {
      notas.tamanho = Math.max(0, 10 - Math.round(Math.abs(desvio) * 20));
      problemas.push({ parte: desvio < 0 ? partes.length : 1, gravidade: Math.abs(desvio) > 0.3 ? 'grave' : 'medio', trecho: '', problema: `o roteiro tem ${palavras} palavras e o alvo é ${c.alvo} (${Math.round(desvio * 100)}%)`, correcao: desvio < 0 ? 'desenvolver mais as cenas (sem enrolar)' : 'enxugar repetições' });
    }
    const valores = Object.values(notas);
    const nota = valores.length ? Math.round((valores.reduce((a, b) => a + b, 0) / valores.length) * 100) / 100 : 0;
    const graves = problemas.filter((p) => p.gravidade === 'grave').length;
    const aprovado = valores.length > 0 && nota >= notaMinima() && graves === 0;
    const resumo = String(j.resumo ?? '').slice(0, 600);
    await pool.query(`INSERT INTO script_reviews (video_id, script_version, nota, aprovado, notas) VALUES ($1,$2,$3,$4,$5)`,
      [videoId, s[0].version, nota, aprovado, JSON.stringify({ criterios: notas, problemas, resumo })]);
    await salvarNoVideo(videoId, 'auditor', `revisao-roteiro-v${s[0].version}.md`,
      `# Revisão do roteiro — versão ${s[0].version} (volta ${volta})\n\nNota: ${nota} (mínimo ${notaMinima()}) — ${aprovado ? 'APROVADO' : 'DEVOLVIDO'}\n\n${Object.entries(notas).map(([k, v]) => `- ${k}: ${v}`).join('\n')}\n\n${resumo}\n\n${problemas.map((p) => `- [${p.gravidade}] parte ${p.parte}: ${p.problema}${p.trecho ? ` ("${p.trecho}")` : ''} → ${p.correcao}`).join('\n')}\n`,
      aprovado ? 'aprovado' : 'devolvido');
    if (checagem) await salvarNoVideo(videoId, 'auditor', `fatos-e-fontes-v${s[0].version}.md`, `# Checagem de fatos — versão ${s[0].version}\n\n${relatorioDosFatos(checagem)}`);
    if (aprovado) {
      await salvarNoVideo(videoId, 'roteirista', 'roteiro-aprovado.md', s[0].texto, 'aprovado', `aprovado com nota ${nota}`);
      await recado(c.canalId, 'auditor', 'roteirista', `Roteiro de "${c.titulo}" APROVADO com nota ${nota}. ${resumo}`, { videoId });
      await recado(c.canalId, 'auditor', 'narrador', `Roteiro de "${c.titulo}" aprovado. Pode narrar.`, { videoId });
    } else {
      await recado(c.canalId, 'auditor', 'roteirista', `Devolvi "${c.titulo}" (nota ${nota}, mínimo ${notaMinima()}, volta ${volta} de ${maxVoltas()}). ${resumo}\n${problemas.slice(0, 6).map((p) => `• parte ${p.parte} [${p.gravidade}]: ${p.problema} → ${p.correcao}`).join('\n')}`, { videoId });
    }
    return { nota, aprovado, notas, problemas, resumo, versao: s[0].version, volta };
  });
}

/** Roteirista corrige só as partes que o Auditor devolveu (versão nova). */
export async function corrigirRoteiro(videoId: string, llm: Llm = llmPadrao): Promise<{ versao: number; partes: number[] }> {
  const c = await contexto(videoId);
  const { rows } = await pool.query<{ plano: Plano | null; notas: { problemas?: Problema[] } }>(
    `SELECT v.plano, r.notas FROM videos v JOIN LATERAL (SELECT notas FROM script_reviews WHERE video_id = v.id ORDER BY created_at DESC LIMIT 1) r ON true WHERE v.id = $1`, [videoId]);
  const plano = rows[0]?.plano;
  const problemas = rows[0]?.notas.problemas ?? [];
  if (!plano?.partes?.length || plano.partes.some((p) => !p.texto)) return { versao: (await escreverRoteiroCompleto(videoId, llm)).versao, partes: [] };
  const porParte = new Map<number, Problema[]>();
  for (const p of problemas) porParte.set(p.parte - 1, [...(porParte.get(p.parte - 1) ?? []), p]);
  if (!porParte.size) porParte.set(0, []);
  return trabalhando('roteirista', c.canal, `Corrigindo: ${c.titulo}`, async () => {
    for (const [i, ps] of porParte) {
      if (!plano.partes[i]) continue;
      const pedido = ps.length ? ps.map((p) => `- [${p.gravidade}] ${p.problema}${p.trecho ? ` (trecho: "${p.trecho}")` : ''} → ${p.correcao}`).join('\n') : 'Melhore o gancho e a força das informações.';
      plano.partes[i].texto = await escreverParte(c, plano, i, llm, pedido);
    }
    const versao = await guardarVersao(c, plano);
    await recado(c.canalId, 'roteirista', 'auditor', `Corrigi ${porParte.size === 1 ? 'a parte' : 'as partes'} ${[...porParte.keys()].map((i) => i + 1).sort((a, b) => a - b).join(', ')} de "${c.titulo}" (versão ${versao}). Pode revisar de novo.`, { videoId });
    return { versao, partes: [...porParte.keys()].map((i) => i + 1) };
  });
}

/** Situação do roteiro para o piloto: escrever, revisar, corrigir, aprovado ou parado (voltas acabaram). */
export async function situacaoRoteiro(videoId: string): Promise<'escrever' | 'revisar' | 'corrigir' | 'aprovado' | 'parado'> {
  const { rows } = await pool.query<{ versao: number | null; rev_versao: number | null; aprovado: boolean | null; voltas: number }>(
    `SELECT (SELECT max(version) FROM scripts WHERE video_id = $1) AS versao,
            r.script_version AS rev_versao, r.aprovado,
            (SELECT count(*)::int FROM script_reviews WHERE video_id = $1) AS voltas
       FROM (SELECT 1) x LEFT JOIN LATERAL (SELECT script_version, aprovado FROM script_reviews WHERE video_id = $1 ORDER BY created_at DESC LIMIT 1) r ON true`, [videoId]);
  const r = rows[0];
  if (!r?.versao) return 'escrever';
  if (r.rev_versao !== r.versao) return 'revisar';
  if (r.aprovado) return 'aprovado';
  return r.voltas >= maxVoltas() ? 'parado' : 'corrigir';
}

export async function avisarRoteiroParado(videoId: string): Promise<void> {
  const c = await contexto(videoId);
  await falar(c.canalId, 'auditor', `O roteiro de "${c.titulo}" passou por ${maxVoltas()} voltas e ainda não chegou à nota ${notaMinima()}. Parei e deixei para você decidir: veja a última revisão em Pastas → ${c.titulo} → 06-auditor. Você pode aprovar mesmo assim no painel de produção ou pedir para o Roteirista reescrever.`, { videoId });
}
