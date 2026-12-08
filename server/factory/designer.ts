// ============================================================
// server/factory/designer.ts — Designer: storyboard das cenas e capa do vídeo, tudo pelo DNA do canal
//
// storyboard: o roteiro aprovado vira cenas (uma por trecho falado); para cada cena o Designer decide
//   plano, o que aparece, quem aparece (com a ficha fixa do personagem), emoção e luz — e monta o prompt
// capa: o Roteirista propõe 3 conceitos (texto curto + momento + emoção), o Designer escolhe e compõe,
//   a imagem é gerada e o Auditor compara com as capas de referência; nota baixa = refaz uma vez com as notas
// ============================================================
import { createHash } from 'node:crypto';
import { pool } from './db.ts';
import { llm as llmPadrao, lerJson, type Llm } from './llm.ts';
import { trabalhando } from '../presenca.ts';
import { briefing, dnaAtual, fichaPersonagem, type Dna } from './dna.ts';
import { recado } from './conversas.ts';
import { lojaDasPastas, pastaDoCanal, salvarNoCanal, salvarNoVideo } from './pastas.ts';
import { dividirTexto } from './narracao.ts';
import { gerarComTroca, type GeradorImagem } from './imagens.ts';
import { put } from './s3.ts';
import { trackObject } from './lifecycle.ts';
import { recordCost } from './cost.ts';
import { addAsset, attachLicense } from './assets.ts';
import { slugify } from './store.ts';

export interface Cena { n: number; texto: string; plano: string; mostra: string; personagens: string; emocao: string; luz: string; prompt: string }
export interface Storyboard { cenas: Cena[]; estilo: string; criadoEm: string }

export const maxCenas = () => Math.max(6, Math.min(200, Number(process.env.FABRICA_MAX_CENAS ?? 60)));

/** Quantas cenas: o ritmo do DNA (cortes por minuto × minutos), limitado pelo máximo (custo de imagens). */
export function quantasCenas(minutos: number, d: Dna | null): number {
  const ritmo = d?.edicao.cortesPorMin && d.edicao.cortesPorMin > 0 ? d.edicao.cortesPorMin : 2;
  return Math.max(6, Math.min(maxCenas(), Math.round(minutos * ritmo)));
}

export function trechos(texto: string, n: number): string[] {
  const max = Math.max(200, Math.ceil(texto.length / n));
  return dividirTexto(texto, max).slice(0, n);
}

export const estiloDoDna = (d: Dna) =>
  [d.cenas.tipo, d.cenas.estilo, d.cenas.textura && `textura: ${d.cenas.textura}`, d.cenas.iluminacao && `luz: ${d.cenas.iluminacao}`, d.cenas.paleta && `paleta: ${d.cenas.paleta}`, d.cenas.camera && `câmera: ${d.cenas.camera}`].filter(Boolean).join('; ');

export async function fazerStoryboard(videoId: string, llm: Llm = llmPadrao): Promise<Storyboard> {
  const { rows } = await pool.query<{ channel_id: string; title: string; canal: string; minutos: number | null }>(
    `SELECT v.channel_id, v.title, c.name AS canal, c.minutos::float8 AS minutos FROM videos v JOIN channels c ON c.id = v.channel_id WHERE v.id = $1`, [videoId]);
  const v = rows[0];
  if (!v) throw new Error('video inexistente');
  const { rows: s } = await pool.query<{ texto: string }>(`SELECT texto FROM scripts WHERE video_id = $1 ORDER BY version DESC LIMIT 1`, [videoId]);
  if (!s[0]) throw new Error('video sem roteiro');
  const dna = (await dnaAtual(v.channel_id))?.dna ?? null;
  const ts = trechos(s[0].texto, quantasCenas(v.minutos ?? 10, dna));
  const estilo = dna ? estiloDoDna(dna) : 'ilustração cinematográfica escura, estilo documentário, alto contraste';
  const fichas = dna?.personagens.map((p) => `${p.nome}: ${fichaPersonagem(p)}`).join('\n') ?? '';
  return trabalhando('designer', v.canal, `Storyboard: ${v.title}`, async () => {
    const cenas: Cena[] = [];
    for (let i = 0; i < ts.length; i += 10) {
      const lote = ts.slice(i, i + 10);
      let j: { cenas?: Record<string, unknown>[] } = {};
      try {
        j = lerJson(await llm(
          `Você é o DESIGNER (diretor de arte) do canal "${v.canal}". Transforma cada trecho narrado numa cena desenhada, no estilo do DNA. ` +
          'A cena mostra exatamente o que a narração está contando naquele momento (nada de imagem genérica). Personagens sempre iguais à ficha. Varie o plano (geral, médio, close, detalhe, plongée) como o DNA manda.\n\n' +
          (dna ? `DNA (cenas e personagens):\n${briefing(dna, 'designer')}` : ''),
          [{ role: 'user', text: `Vídeo: "${v.title}". Trechos ${i + 1} a ${i + lote.length} de ${ts.length}:\n${lote.map((t, k) => `${i + k + 1}. ${t}`).join('\n')}\n\nResponda SOMENTE em JSON: {"cenas":[{"n":${i + 1},"plano":"","mostra":"o que aparece, concreto","personagens":"quem aparece (nome da ficha) ou ninguém","emocao":"","luz":""}]}` }], { json: true })) as typeof j;
      } catch { /* sem resposta: a cena usa o próprio trecho */ }
      for (const [k, t] of lote.entries()) {
        const c = (j.cenas ?? []).find((x) => Number(x.n) === i + k + 1) ?? j.cenas?.[k] ?? {};
        const str = (x: unknown, n = 300) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
        const quem = str(c.personagens, 200);
        const fichaUsada = dna?.personagens.filter((p) => quem.toLowerCase().includes(p.nome.toLowerCase().split(' ')[0])).map(fichaPersonagem).join(' ') ?? '';
        const mostra = str(c.mostra, 500) || t.replace(/\s+/g, ' ').slice(0, 400);
        const prompt = `${estilo}. Cena: ${mostra}.${str(c.plano) ? ` Plano: ${str(c.plano)}.` : ''}${str(c.emocao) ? ` Emoção: ${str(c.emocao)}.` : ''}${str(c.luz) ? ` Luz: ${str(c.luz)}.` : ''}${fichaUsada ? ` Personagem (igual em todas as cenas): ${fichaUsada}` : ''} Formato 16:9. Sem texto, sem letras, sem legenda, sem marca d'água.`;
        cenas.push({ n: i + k + 1, texto: t, plano: str(c.plano), mostra, personagens: quem, emocao: str(c.emocao), luz: str(c.luz), prompt: prompt.slice(0, 3500) });
      }
    }
    const sb: Storyboard = { cenas, estilo, criadoEm: new Date().toISOString() };
    await pool.query(`UPDATE videos SET storyboard = $2 WHERE id = $1`, [videoId, JSON.stringify(sb)]);
    await salvarNoVideo(videoId, 'designer', 'storyboard.md',
      `# Storyboard — ${v.title}\n\nEstilo: ${estilo}\n${fichas ? `\nPersonagens:\n${fichas}\n` : ''}\n${cenas.map((c) => `## Cena ${c.n} — ${c.plano}\n**Narração:** ${c.texto}\n\n**Mostra:** ${c.mostra}\n\n**Quem:** ${c.personagens} · **Emoção:** ${c.emocao} · **Luz:** ${c.luz}`).join('\n\n')}\n`, 'trabalhando');
    return sb;
  });
}

/* --------------------------------- capa --------------------------------- */

export interface Capa { texto: string; conceito: string; nota: number | null; arquivo: string; tentativas: number }

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

async function capasDeReferencia(canalId: string): Promise<{ mime: string; b64: string }[]> {
  const loja = lojaDasPastas();
  const pasta = await pastaDoCanal(canalId).catch(() => null);
  if (!loja || !pasta) return [];
  return loja.listArea(pasta).filter((a) => a.pasta === 'modelagem' && /^capa-ref-0[1-3]\./.test(a.name)).sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => ({ mime: 'image/jpeg', b64: loja.readAreaFile(pasta, 'modelagem', a.name).toString('base64') }));
}

export async function fazerCapa(videoId: string, llm: Llm = llmPadrao, gerar: GeradorImagem = gerarComTroca): Promise<Capa> {
  const { rows } = await pool.query<{ channel_id: string; title: string; canal: string }>(
    `SELECT v.channel_id, v.title, c.name AS canal FROM videos v JOIN channels c ON c.id = v.channel_id WHERE v.id = $1`, [videoId]);
  const v = rows[0];
  if (!v) throw new Error('video inexistente');
  const { rows: s } = await pool.query<{ texto: string }>(`SELECT texto FROM scripts WHERE video_id = $1 ORDER BY version DESC LIMIT 1`, [videoId]);
  const dna = (await dnaAtual(v.channel_id))?.dna ?? null;
  const regrasCapa = dna ? briefing(dna, 'capa') : 'Capa de alto contraste, 1 personagem com expressão forte, texto curto e grande.';

  return trabalhando('designer', v.canal, `Capa: ${v.title}`, async () => {
    // 1. o Roteirista propõe 3 conceitos
    const prop = lerJson(await llm(`Você é o ROTEIRISTA do canal "${v.canal}". Conhece o roteiro melhor que ninguém. Proponha capas que façam a pessoa PRECISAR clicar, no padrão do canal.\n\n${regrasCapa}`,
      [{ role: 'user', text: `Vídeo: "${v.title}".\nResumo do roteiro: ${(s[0]?.texto ?? '').slice(0, 2500)}\n\nProponha 3 conceitos de capa. Responda SOMENTE em JSON: {"conceitos":[{"texto":"texto da capa (curto, como o DNA manda)","momento":"qual momento do vídeo","emocao":"reação do personagem","por_que":""}]}` }], { json: true })) as { conceitos?: Record<string, unknown>[] };
    const conceitos = (prop.conceitos ?? []).slice(0, 3).map((c) => ({ texto: String(c.texto ?? '').slice(0, 40), momento: String(c.momento ?? '').slice(0, 300), emocao: String(c.emocao ?? '').slice(0, 120), porQue: String(c.por_que ?? '').slice(0, 200) }));
    if (!conceitos.length) throw new Error('o Roteirista não propôs conceitos de capa');
    await recado(v.channel_id, 'roteirista', 'designer', `Para a capa de "${v.title}": ${conceitos.map((c, i) => `${i + 1}) "${c.texto}" — ${c.momento} (${c.emocao})`).join(' · ')}`, { videoId });

    // 2. o Designer escolhe e compõe o prompt
    const esc = lerJson(await llm(`Você é o DESIGNER do canal "${v.canal}". Escolha o conceito mais forte e componha a capa seguindo o DNA ao pé da letra (layout, fonte, cor e posição do texto, personagem, luz, textura, cores).\n\n${regrasCapa}`,
      [{ role: 'user', text: `Conceitos do Roteirista:\n${conceitos.map((c, i) => `${i + 1}. "${c.texto}" — ${c.momento}; emoção: ${c.emocao}; ${c.porQue}`).join('\n')}\n\nResponda SOMENTE em JSON: {"escolhido":1,"motivo":"","prompt":"descrição completa da imagem 16:9, com o texto exato entre aspas, a fonte, a cor, o contorno e a posição"}` }], { json: true })) as { escolhido?: number; motivo?: string; prompt?: string };
    const escolhido = conceitos[Math.max(0, Math.min(conceitos.length - 1, Number(esc.escolhido ?? 1) - 1))];
    const p0 = dna?.personagens[0];
    let prompt = `${String(esc.prompt ?? '').slice(0, 2500)}${p0 ? ` Personagem: ${fichaPersonagem(p0)}` : ''} Formato 16:9 (1280x720). Sem marca d'água.`;
    await recado(v.channel_id, 'designer', 'roteirista', `Fiquei com o conceito ${esc.escolhido ?? 1} ("${escolhido.texto}"). ${String(esc.motivo ?? '').slice(0, 200)}`, { videoId });

    // 3. gera e o Auditor confere (compara com as capas de referência); refaz uma vez se a nota for baixa
    const refs = await capasDeReferencia(v.channel_id);
    let melhor: { bytes: Buffer; mime: string; nota: number | null } | null = null;
    let tentativas = 0;
    for (; tentativas < 2; tentativas++) {
      const img = await gerar(prompt, '16:9');
      await recordCost(videoId, v.channel_id, 'imagem', 1);
      let nota: number | null = null;
      let ajustes = '';
      try {
        const av = lerJson(await llm(`Você é o AUDITOR do canal "${v.canal}". Confira a capa nova contra o padrão do canal (as primeiras imagens são capas de referência; a ÚLTIMA é a capa nova). Seja exigente.\n\n${regrasCapa}`,
          [{ role: 'user', text: `Texto que deveria aparecer: "${escolhido.texto}". Responda SOMENTE em JSON: {"nota":0,"texto_legivel":true,"segue_o_padrao":"","problemas":[""],"ajustes":"o que mudar no prompt"}`, imagens: [...refs, { mime: img.mime, b64: img.bytes.toString('base64') }] }], { json: true })) as { nota?: number; problemas?: string[]; ajustes?: string };
        nota = typeof av.nota === 'number' ? av.nota : Number(av.nota) || null;
        ajustes = String(av.ajustes ?? '').slice(0, 600);
        await recado(v.channel_id, 'auditor', 'designer', `Capa de "${v.title}" (tentativa ${tentativas + 1}): nota ${nota ?? '?'}. ${(av.problemas ?? []).slice(0, 3).join('; ')}`, { videoId });
      } catch { /* sem IA que enxerga: segue com a imagem */ }
      if (!melhor || (nota ?? 0) > (melhor.nota ?? 0)) melhor = { bytes: img.bytes, mime: img.mime, nota };
      if (nota === null || nota >= 8) break;
      prompt = `${prompt} AJUSTES OBRIGATÓRIOS: ${ajustes}`;
    }
    const m = melhor!;
    const ext = EXT[m.mime] ?? 'png';
    const key = `capas/${videoId}/${createHash('sha256').update(m.bytes).digest('hex').slice(0, 24)}.${ext}`;
    await put(key, m.bytes, m.mime);
    await trackObject(key, videoId, 'intermediate', m.bytes.length, createHash('sha256').update(m.bytes).digest('hex'));
    await pool.query(`DELETE FROM assets WHERE video_id = $1 AND role = 'capa'`, [videoId]);
    const a = await addAsset({ videoId, role: 'capa', storageKey: key, bytes: m.bytes });
    await attachLicense(a.id, { license: 'own', sourceUrl: 'ai:capa', verifiedBy: 'designer' });
    const arquivo = `capa.${ext}`;
    await salvarNoVideo(videoId, 'designer', arquivo, m.bytes, 'revisao', `capa "${escolhido.texto}" nota ${m.nota ?? '?'}`);
    await salvarNoCanal(v.channel_id, 'titulos-e-capas', `${slugify(v.title, 50)}-capa.${ext}`, m.bytes);
    await salvarNoCanal(v.channel_id, 'titulos-e-capas', `${slugify(v.title, 50)}-titulo.txt`, `${v.title}\n\nTexto da capa: ${escolhido.texto}\nConceito: ${escolhido.momento} (${escolhido.emocao})\nNota do Auditor: ${m.nota ?? '?'}\n`);
    return { texto: escolhido.texto, conceito: escolhido.momento, nota: m.nota, arquivo, tentativas: tentativas + 1 };
  });
}
