// ============================================================
// server/factory/modelagem.ts — o agente Modelagem: engenharia reversa do canal de referência → DNA do canal
//
// 1. coleta: canais de referência (página pública), capas de referência (links e arquivos enviados),
//    vídeos de referência enviados (medidos quadro a quadro e no som); sem referência, pesquisa o nicho no YouTube
// 2. olha com a IA que enxerga: capas, foto de perfil e banner, quadros das cenas
// 3. lê os títulos campeões (views x média do canal) e, se houver vídeo enviado, a transcrição (roteiro, ritmo, wpm)
// 4. junta tudo no DNA (títulos, capa, identidade, cenas, personagens próprios, edição, som, roteiro, storyboard)
// 5. salva no banco e na pasta fixa do canal (_canal/modelagem) e passa um recado para cada agente
// Nada é copiado: o DNA descreve o padrão e cria personagens e cenas próprios do nosso canal.
// ============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pool } from './db.ts';
import { llm as llmPadrao, lerJson, type Llm, type Msg } from './llm.ts';
import { trabalhando } from '../presenca.ts';
import { falar, recado } from './conversas.ts';
import { normalizarDna, type Dna } from './dna.ts';
import { lojaDasPastas, pastaDoCanal, salvarNoCanal } from './pastas.ts';
import { baixarImagem, buscarNoYoutube, capaDoVideo, foraDaCurva, lerCanalPublico, linkDoCanal, quadrosDoVideo, type CanalPublico, type VideoPublico } from './youtube-publico.ts';
import { medirVideo, temFfmpeg, type Medidas } from './analise-video.ts';

type Img = { mime: string; b64: string; bytes: Buffer };

export interface DepsModelagem {
  llm?: Llm;
  lerCanal?: (url: string) => Promise<CanalPublico>;
  buscar?: (termo: string) => Promise<VideoPublico[]>;
  baixar?: (url: string) => Promise<Img | null>;
  medir?: (arquivo: string, pasta: string) => Promise<Medidas>;
}

const PAPEL = `Você é o agente MODELAGEM de uma fábrica de vídeos para YouTube: especialista em engenharia reversa de canais (diretor de arte, roteirista e editor ao mesmo tempo). ` +
  'Você olha cada detalhe como um profissional: texto e fonte, cor, contorno, luz, sombra, textura, composição, enquadramento, expressão e reação dos personagens, cabelo, rosto, roupa, braços e mãos, ambiente, câmera. ' +
  'Descreva o que REALMENTE aparece; não invente. Responda em português do Brasil, com frases objetivas e específicas (nada genérico como "cores vibrantes" sem dizer quais).';

export interface Estado { estado: 'trabalhando' | 'erro' | 'ok'; passo: string; erro: string | null }
const estados = new Map<string, Estado>();
export const estadoModelagem = (canalId: string): Estado | null => estados.get(canalId) ?? null;

function linhas(t: string | null | undefined): string[] {
  return (t ?? '').split(/[\n,;\s]+/).map((x) => x.trim()).filter(Boolean);
}

/** Link de imagem utilizável: vídeo do YouTube vira a capa; arquivo do Drive vira download direto. */
export function linkDeImagem(u: string): string[] {
  const yt = /(?:youtube\.com\/(?:watch\?[^\s]*v=|shorts\/)|youtu\.be\/)([\w-]{11})/i.exec(u);
  if (yt) return capaDoVideo(yt[1]);
  const drive = /drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?[^\s]*id=)([\w-]{20,})/i.exec(u);
  if (drive) return [`https://drive.google.com/uc?export=download&id=${drive[1]}`];
  return /^https?:\/\//i.test(u) ? [u] : [];
}

async function primeira(urls: string[], baixar: (u: string) => Promise<Img | null>): Promise<Img | null> {
  for (const u of urls) {
    const i = await baixar(u);
    if (i) return i;
  }
  return null;
}

/** Pergunta com imagens e devolve o JSON (tenta todas as IAs; a primeira que enxerga responde). */
async function olhar(llm: Llm, pedido: string, imagens: Img[], formato: string): Promise<Record<string, unknown>> {
  const msg: Msg = { role: 'user', text: `${pedido}\n\nResponda SOMENTE com JSON neste formato:\n${formato}`, imagens: imagens.map((i) => ({ mime: i.mime, b64: i.b64 })) };
  return lerJson(await llm(PAPEL, [msg], { json: true })) as Record<string, unknown>;
}

const F_CAPAS = `{"capas":[{"indice":1,"texto_escrito":"","fonte":"","cor_do_texto":"","contorno_sombra":"","tamanho_e_posicao_do_texto":"","personagem":"quem aparece, expressão, reação, pose, enquadramento, cabelo, roupa, braços/mãos","cores":"","iluminacao":"","textura":"","composicao":"","elementos":"","por_que_da_clique":""}],"padrao":{"layout":"","texto":{"palavras":"quantas palavras e de que tipo","fonte":"","cor":"","contorno":"","tamanho":"","posicao":""},"personagem":{"expressao":"","pose":"","enquadramento":"","reacao":""},"cores":"","iluminacao":"","textura":"","composicao":"","elementos":[""],"regras":["regras práticas para fazer uma capa nesse padrão"]}}`;
const F_IDENT = `{"perfil":"descrição detalhada da foto de perfil e do que a torna marcante","banner":"descrição detalhada do banner: composição, cores, texto, onde fica cada coisa"}`;
const F_CENAS = `{"quadros":[{"indice":1,"o_que_mostra":"","tipo":"ilustração 2D / 3D / foto / vídeo real / motion graphics","textura":"","luz":"","camera":"plano e ângulo","personagens":"cada detalhe visível","texto_na_tela":"legenda/título/nenhum"}],"padrao":{"tipo":"","estilo":"","textura":"","iluminacao":"","paleta":"cores com nomes","camera":"","ambientes":"","textoNaTela":"","legendas":"existe legenda? estilo, cor, posição, palavras por vez","feitoPorCodigo":"sinais de vídeo montado por código/template (zoom automático, mesmas transições, texto animado padrão) ou não","regras":[""]},"personagens_recorrentes":[{"quem":"","cabelo":"","rosto":"","corpo":"","roupa":"","bracosMaos":"","acessorios":"","expressoes":""}]}`;
const F_TITULOS = `{"formulas":[{"molde":"ex.: Preso no {lugar} por {N} dias","exemplo":"título real que segue esse molde","porQue":"por que dá clique"}],"tamanhoMedio":60,"gatilhos":["palavras e ideias que se repetem nos campeões"],"regras":["regras práticas para criar títulos nesse padrão"],"temas_campeoes":["temas/situações que mais deram views"]}`;
const F_ROTEIRO = `{"estrutura":[{"parte":"Gancho","duracao":"0:00-0:30","objetivo":""}],"gancho":"como os vídeos abrem, com exemplo","ritmo":"tamanho das frases, viradas por minuto","pessoa":"1ª ou 3ª pessoa, narrador ou personagem","tom":"","cliffhangers":"de quanto em quanto tempo e como","cta":"como pede inscrição/fecha","regras":[""],"narracao":"tipo de voz e interpretação","musica":"tipo de música e quando entra","efeitos":["efeitos sonoros e quando aparecem"],"storyboardModelo":[{"tempo":"0:00","plano":"","mostra":"","texto":"","som":""}]}`;
const F_DNA = `{"resumo":"3 a 5 frases: o que o canal é, para quem, por que funciona","titulos":${F_TITULOS},"capa":{"layout":"","texto":{"palavras":"","fonte":"","cor":"","contorno":"","tamanho":"","posicao":""},"personagem":{"expressao":"","pose":"","enquadramento":"","reacao":""},"cores":"","iluminacao":"","textura":"","composicao":"","elementos":[""],"regras":[""]},"identidade":{"perfil":"como deve ser a NOSSA foto de perfil (original)","banner":"como deve ser o NOSSO banner (original)"},"cenas":{"tipo":"","estilo":"","textura":"","iluminacao":"","paleta":"","camera":"","ambientes":"","textoNaTela":"","regras":[""]},"personagens":[{"nome":"","papel":"protagonista","idade":"","cabelo":"","rosto":"","corpo":"","roupa":"","bracosMaos":"","acessorios":"","expressoes":"","comoManterIgual":"frase-âncora para repetir em todo prompt de imagem"}],"edicao":{"cortesPorMin":0,"planoMedioSeg":0,"paradoPct":0,"movimento":"","transicoes":"","legendas":"","feitoPorCodigo":"","medido":false},"audio":{"musica":"","volumeMusica":"","efeitos":[""],"narracao":"","wpm":150,"medido":false},"roteiro":{"estrutura":[{"parte":"","duracao":"","objetivo":""}],"gancho":"","ritmo":"","pessoa":"","tom":"","cliffhangers":"","cta":"","regras":[""]},"storyboardModelo":[{"tempo":"","plano":"","mostra":"","texto":"","som":""}],"originalidade":{"naoCopiar":["o que é marca registrada do canal de referência e NÃO podemos copiar"],"diferencial":"o que vamos fazer diferente"}}`;

const lotes = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** Faz a modelagem completa de um canal. Devolve a versão do DNA salva. */
export async function modelar(canalId: string, deps: DepsModelagem = {}): Promise<{ versao: number; dna: Dna }> {
  const llm = deps.llm ?? llmPadrao;
  const ler = deps.lerCanal ?? lerCanalPublico;
  const buscar = deps.buscar ?? buscarNoYoutube;
  const baixar = deps.baixar ?? baixarImagem;
  const { rows } = await pool.query<{ name: string; niche: string | null; ref_canais: string | null; ref_thumbs: string | null; ideia_edicao: string | null; minutos: number | null; idioma: string | null }>(
    `SELECT name, niche, ref_canais, ref_thumbs, ideia_edicao, minutos::float8 AS minutos, idioma FROM channels WHERE id = $1 AND active`, [canalId]);
  const c = rows[0];
  if (!c) throw new Error('canal inexistente');
  const passo = (p: string) => estados.set(canalId, { estado: 'trabalhando', passo: p, erro: null });
  const dizer = (t: string) => falar(canalId, 'modelagem', t).catch(() => {});
  const fontes: Record<string, unknown> = {};
  const avisos: string[] = [];

  return trabalhando('modelagem', c.name, 'Modelando o canal de referência', async () => {
    // 1. canais de referência (ou o nicho, se não houver)
    passo('lendo os canais de referência');
    const canais: CanalPublico[] = [];
    for (const u of linhas(c.ref_canais).filter((x) => linkDoCanal(x)).slice(0, 3)) {
      try { canais.push(await ler(u)); } catch (e) { avisos.push(`não consegui ler ${u}: ${(e as Error).message.slice(0, 120)}`); }
    }
    let campeoes: (VideoPublico & { vezes: number; canal: string })[] = canais.flatMap((k) => foraDaCurva(k.videos).map((v) => ({ ...v, canal: k.nome })));
    if (!canais.length && c.niche) {
      passo('pesquisando o nicho no YouTube');
      const achados = await buscar(c.niche).catch(() => []);
      campeoes = foraDaCurva(achados).map((v) => ({ ...v, canal: 'pesquisa do nicho' }));
      avisos.push('sem canal de referência: usei os vídeos que mais aparecem na busca do nicho');
    }
    if (!campeoes.length && avisos.length) {
      // sem nenhum vídeo real, o modelo inventaria um canal só pelo nome: melhor parar e avisar
      await dizer(`Parei a modelagem: não consegui ler o canal de referência e não tenho vídeos reais para estudar. ${avisos.join(' ')} Tente refazer em alguns minutos.`);
      throw new Error(`não consegui ler o canal de referência (${avisos.join(' ').slice(0, 200)})`);
    }
    campeoes.sort((a, b) => (b.vezes - a.vezes) || ((b.views ?? 0) - (a.views ?? 0)));
    const top = campeoes.slice(0, 12);
    fontes.canais = canais.map((k) => ({ nome: k.nome, url: k.url, videos: k.videos.length }));
    await dizer(canais.length
      ? `Comecei a modelagem. Li ${canais.map((k) => `"${k.nome}" (${k.videos.length} vídeos)`).join(', ')}. Os que mais explodiram: ${top.slice(0, 3).map((v) => `"${v.titulo}" (${v.vezes}x a média)`).join(', ')}.`
      : `Comecei a modelagem${campeoes.length ? ` pela pesquisa do nicho "${c.niche}" (${campeoes.length} vídeos)` : ''}.${avisos.length ? ` Aviso: ${avisos.join(' ')}` : ''}`);

    // 2. capas (campeões + as que você mandou)
    passo('analisando as capas');
    const capas: { img: Img; legenda: string }[] = [];
    for (const v of top.slice(0, 10)) {
      const img = await primeira(capaDoVideo(v.id), baixar);
      if (img) capas.push({ img, legenda: `"${v.titulo}" — ${v.views ?? '?'} views (${v.vezes}x a média do canal)` });
    }
    for (const u of linhas(c.ref_thumbs).slice(0, 8)) {
      const img = await primeira(linkDeImagem(u), baixar);
      if (img) capas.push({ img, legenda: 'capa de referência escolhida pelo dono' });
    }
    const loja = lojaDasPastas();
    const pasta = await pastaDoCanal(canalId).catch(() => null);
    const enviados = loja && pasta ? loja.listArea(pasta).filter((a) => a.pasta === 'referencias') : [];
    for (const a of enviados.filter((x) => /\.(jpe?g|png|webp)$/i.test(x.name)).slice(0, 8)) {
      const bytes = loja!.readAreaFile(pasta!, 'referencias', a.name);
      capas.push({ img: { mime: /\.png$/i.test(a.name) ? 'image/png' : /\.webp$/i.test(a.name) ? 'image/webp' : 'image/jpeg', b64: bytes.toString('base64'), bytes }, legenda: `imagem enviada pelo dono (${a.name})` });
    }
    for (const [i, k] of capas.entries()) await salvarNoCanal(canalId, 'modelagem', `capa-ref-${String(i + 1).padStart(2, '0')}.jpg`, k.img.bytes);
    const analCapas: Record<string, unknown>[] = [];
    for (const lote of lotes(capas, 5)) {
      try {
        analCapas.push(await olhar(llm, `Analise estas ${lote.length} capas (thumbnails), na ordem:\n${lote.map((k, i) => `${i + 1}. ${k.legenda}`).join('\n')}\nDesmonte cada capa em detalhe e depois diga o PADRÃO que se repete (o que faz essas capas darem clique).`, lote.map((k) => k.img), F_CAPAS));
      } catch (e) { avisos.push(`análise de capas: ${(e as Error).message.slice(0, 120)}`); }
    }
    fontes.capas = capas.length;
    if (analCapas.length) await dizer(`Analisei ${capas.length} capas, uma por uma (texto, fonte, cor, contorno, personagem, expressão, luz, textura e composição).`);

    // 3. foto de perfil e banner
    passo('analisando foto de perfil e banner');
    let analIdent: Record<string, unknown> | null = null;
    const identImgs: Img[] = [];
    for (const k of canais.slice(0, 2)) {
      for (const u of [k.avatar, k.banner]) if (u) { const i = await baixar(u); if (i) identImgs.push(i); }
    }
    if (identImgs.length) {
      for (const [i, im] of identImgs.entries()) await salvarNoCanal(canalId, 'modelagem', `identidade-ref-${i + 1}.jpg`, im.bytes);
      try { analIdent = await olhar(llm, 'Imagens: foto de perfil e banner do(s) canal(is) de referência, nessa ordem. Descreva em detalhe o que torna essa identidade marcante.', identImgs, F_IDENT); } catch (e) { avisos.push(`identidade: ${(e as Error).message.slice(0, 120)}`); }
    }

    // 4. cenas: quadros dos vídeos campeões + quadros dos vídeos que você enviou (medidos)
    passo('analisando as cenas quadro a quadro');
    const quadros: { img: Img; legenda: string }[] = [];
    for (const v of top.slice(0, 4)) {
      for (const [n, u] of quadrosDoVideo(v.id).entries()) {
        const img = await baixar(u);
        if (img) quadros.push({ img, legenda: `"${v.titulo}", quadro ${n + 1} de 3 (≈${[25, 50, 75][n]}% do vídeo)` });
      }
    }
    const medidas: Medidas[] = [];
    const videosEnviados = enviados.filter((x) => /\.(mp4|mov|webm|mkv)$/i.test(x.name)).slice(0, 2);
    if (videosEnviados.length && !(await temFfmpeg())) avisos.push('o servidor está sem ffmpeg: não deu para medir os vídeos enviados');
    else {
      for (const a of videosEnviados) {
        passo(`medindo ${a.name}`);
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quadros-'));
        try {
          const m = await (deps.medir ?? ((f, p) => medirVideo(f, p)))(loja!.areaPath(pasta!, 'referencias', a.name), tmp);
          medidas.push(m);
          for (const q of m.quadros) {
            const bytes = fs.readFileSync(q.caminho);
            await salvarNoCanal(canalId, 'modelagem', `${a.name.replace(/\.[^.]+$/, '')}-${path.basename(q.caminho)}`, bytes);
            quadros.push({ img: { mime: 'image/jpeg', b64: bytes.toString('base64'), bytes }, legenda: `vídeo enviado "${a.name}", ${q.t}s` });
          }
          await dizer(`Medi "${a.name}": ${Math.round(m.duracaoSeg / 60)} min, ${m.cortesPorMin} cortes por minuto (plano médio de ${m.planoMedioSeg}s), ${m.paradoPct}% do tempo é imagem parada.${m.fala ? ` Narração a ${m.fala.wpm} palavras por minuto.` : ''}${m.audio?.diferencaDb != null ? ` O fundo fica ~${m.audio.diferencaDb} dB abaixo da voz.` : ''}${Object.keys(m.audio?.eventos ?? {}).length ? ` Efeitos/eventos sonoros: ${Object.entries(m.audio!.eventos).slice(0, 6).map(([k, n]) => `${k} (${n}x)`).join(', ')}.` : ''}`);
        } catch (e) {
          avisos.push(`medir ${a.name}: ${(e as Error).message.slice(0, 160)}`);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      }
    }
    const analCenas: Record<string, unknown>[] = [];
    for (const lote of lotes(quadros.slice(0, 36), 6)) {
      try {
        analCenas.push(await olhar(llm, `Quadros de vídeos do canal de referência, na ordem:\n${lote.map((k, i) => `${i + 1}. ${k.legenda}`).join('\n')}\nDesmonte cada quadro (tipo de imagem, textura, luz, câmera, personagens em cada detalhe, texto na tela) e diga o padrão visual das cenas.`, lote.map((k) => k.img), F_CENAS));
      } catch (e) { avisos.push(`análise de cenas: ${(e as Error).message.slice(0, 120)}`); }
    }
    fontes.quadros = quadros.length;
    if (analCenas.length) await dizer(`Olhei ${quadros.length} quadros das cenas: estilo, textura, luz, câmera e cada detalhe dos personagens.`);

    // 5. títulos
    passo('estudando os títulos campeões');
    let analTitulos: Record<string, unknown> | null = null;
    if (campeoes.length) {
      const lista = campeoes.slice(0, 40).map((v) => `- "${v.titulo}" — ${v.views ?? '?'} views, ${v.vezes}x a média${v.duracao ? `, ${v.duracao}` : ''}`).join('\n');
      try {
        analTitulos = lerJson(await llm(PAPEL, [{ role: 'user', text: `Títulos do canal de referência, do que mais explodiu para o que menos:\n${lista}\n\nDescubra os MOLDES (fórmulas com lacunas) que se repetem nos campeões, os gatilhos e as regras. Responda SOMENTE com JSON:\n${F_TITULOS}` }], { json: true })) as Record<string, unknown>;
      } catch (e) { avisos.push(`títulos: ${(e as Error).message.slice(0, 120)}`); }
    }

    // 6. roteiro e som (só com vídeo enviado dá para medir de verdade)
    passo('estudando roteiro, narração e som');
    let analRoteiro: Record<string, unknown> | null = null;
    const comFala = medidas.filter((m) => m.fala);
    try {
      const base = comFala.length
        ? comFala.map((m) => `Vídeo "${m.arquivo}" (${Math.round(m.duracaoSeg)}s, ${m.cortesPorMin} cortes/min, ${m.fala!.wpm} palavras/min, eventos sonoros: ${JSON.stringify(m.audio?.eventos ?? {})}, fundo ${m.audio?.diferencaDb ?? '?'} dB abaixo da voz).\nTranscrição:\n${m.fala!.transcricao}`).join('\n\n')
        : `Não há transcrição. Use os títulos campeões, a descrição do canal e o que as capas e quadros mostram para deduzir a estrutura MAIS PROVÁVEL (deixe claro que é estimativa).\nDescrição do canal: ${canais.map((k) => k.descricao).join(' | ').slice(0, 1500)}\nTítulos: ${campeoes.slice(0, 15).map((v) => v.titulo).join(' | ')}`;
      analRoteiro = lerJson(await llm(PAPEL, [{ role: 'user', text: `${base}\n\nDesmonte o roteiro como um roteirista profissional: estrutura com tempos, gancho, ritmo, viradas, cliffhangers, fechamento, tipo de narração, música e efeitos. Monte também o storyboard modelo (sequência típica de planos). Responda SOMENTE com JSON:\n${F_ROTEIRO}` }], { json: true })) as Record<string, unknown>;
    } catch (e) { avisos.push(`roteiro: ${(e as Error).message.slice(0, 120)}`); }

    // 7. síntese: o DNA
    passo('montando o DNA do canal');
    const medidoEd = medidas.length ? { cortesPorMin: media(medidas.map((m) => m.cortesPorMin)), planoMedioSeg: media(medidas.map((m) => m.planoMedioSeg)), paradoPct: media(medidas.map((m) => m.paradoPct)) } : null;
    const wpm = comFala.length ? Math.round(media(comFala.map((m) => m.fala!.wpm))!) : null;
    const material = JSON.stringify({ canal: { nome: c.name, nicho: c.niche, idioma: c.idioma, minutos: c.minutos, ideiaDoDono: c.ideia_edicao }, capas: analCapas, identidade: analIdent, cenas: analCenas, titulos: analTitulos, roteiro: analRoteiro, medidas: medidas.map(({ quadros: _q, fala, ...m }) => ({ ...m, fala: fala ? { palavras: fala.palavras, wpm: fala.wpm, frasesPorMin: fala.frasesPorMin, inicio: fala.inicio } : null })) }).slice(0, 60_000);
    const pedirDna = (aviso: string) => llm(PAPEL, [{ role: 'user', text:
      `Este é todo o material da engenharia reversa:\n${material}\n\n` +
      `Monte o DNA do NOSSO canal "${c.name}"${c.niche ? ` (nicho: ${c.niche})` : ''}. O canal é ORIGINAL nos personagens, mas SEGUE O ESTILO do canal de referência.\n` +
      'MANTENHA IGUAL ao da referência (é o que faz o canal funcionar): técnica e traço do desenho (se é boneco palito de cabeça lisa, continua boneco palito), proporções e tipo dos personagens, ' +
      'paleta de cores, luz, textura, tipo de cenário, o TIPO DE AMEAÇA e o gênero (se é zumbi, continua zumbi), tom, ritmo, estrutura do roteiro, fórmulas de título e o estilo do texto da capa (fonte, cor, contorno, posição, selo). ' +
      'MUDE só o que é marca do canal: nome, rosto, cabelo e roupa dos personagens (1 a 3, com ficha completa — cabelo, rosto, corpo, roupa, braços e mãos, acessórios, expressões — e uma frase-âncora para manter igual em toda imagem), logotipo, frases marcantes, capas e cenas específicas. ' +
      'Proibido trocar a técnica de desenho, a paleta ou o gênero por algo "diferente": isso deixa o canal sem relação com a referência.\n' +
      `${medidoEd ? `Use estas medidas reais da edição: ${JSON.stringify(medidoEd)} e narração a ${wpm ?? '?'} palavras/min (medido: true). ` : 'Edição e som não foram medidos (medido: false): estime pelo que os quadros mostram. '}` +
      `${c.ideia_edicao ? `O dono pediu na edição: "${c.ideia_edicao}". ` : ''}${aviso}Seja específico em tudo. Responda SOMENTE com JSON:\n${F_DNA}` }], { json: true });
    let dna = normalizarDna(lerJson(await pedirDna('')));
    // conferência de fidelidade: o DNA ainda parece o canal de referência? Se fugiu do estilo, refaz uma vez.
    try {
      const f = lerJson(await llm('Você é o editor de fidelidade de uma engenharia reversa de canal. Compare o material analisado da referência com o DNA do nosso canal.',
        [{ role: 'user', text: `MATERIAL DA REFERÊNCIA:\n${JSON.stringify({ capas: analCapas, identidade: analIdent, cenas: analCenas }).slice(0, 14_000)}\n\nDNA DO NOSSO CANAL:\n${JSON.stringify({ resumo: dna.resumo, cenas: dna.cenas, capa: dna.capa, personagens: dna.personagens }).slice(0, 9_000)}\n\n` +
          'O DNA mantém técnica de desenho, paleta, tipo de personagem, tipo de ameaça/gênero e estilo do texto da capa da referência, mudando só nomes, rostos, roupas e logo? ' +
          'Responda SOMENTE em JSON: {"nota":0,"mudouDemais":["o que fugiu do estilo"]} (10 = mesmo estilo com personagens novos; abaixo de 8 = estilo trocado).' }], { json: true })) as { nota?: unknown; mudouDemais?: unknown };
      const nota = Number(f.nota);
      const dif = (Array.isArray(f.mudouDemais) ? f.mudouDemais : []).map(String).filter(Boolean).slice(0, 8);
      if (Number.isFinite(nota) && nota < 8 && dif.length) {
        passo('o DNA fugiu do estilo da referência; refazendo');
        dna = normalizarDna(lerJson(await pedirDna(`ATENÇÃO: a versão anterior foi reprovada por fugir do estilo da referência (${dif.join('; ')}). Refaça mantendo o estilo e mudando só os personagens. `)));
      }
    } catch (e) {
      console.error(`[modelagem] conferência de fidelidade falhou: ${(e as Error).message}`);
    }
    // o que foi medido vale mais que o que a IA escreveu
    if (medidoEd) dna.edicao = { ...dna.edicao, ...medidoEd, medido: true };
    if (wpm) dna.audio = { ...dna.audio, wpm, medido: true };
    dna.referencias = canais.map((k) => {
      const fc = foraDaCurva(k.videos);
      const vs = k.videos.map((v) => v.views).filter((x): x is number => x !== null).sort((a, b) => a - b);
      return { nome: k.nome, url: k.url, medianaViews: vs.length ? vs[Math.floor(vs.length / 2)] : null, campeoes: fc.slice(0, 12).map((v) => ({ titulo: v.titulo, views: v.views, vezes: v.vezes })) };
    });
    if (!dna.referencias.length && campeoes.length) dna.referencias = [{ nome: `pesquisa: ${c.niche}`, url: '', medianaViews: null, campeoes: campeoes.slice(0, 12).map((v) => ({ titulo: v.titulo, views: v.views, vezes: v.vezes })) }];

    const biblia = bibliaDoCanal(c.name, dna, medidas, avisos);
    const versao = await salvarDna(canalId, dna, biblia, { ...fontes, avisos });
    await salvarNoCanal(canalId, 'modelagem', 'dna.json', JSON.stringify(dna, null, 2));
    await salvarNoCanal(canalId, 'modelagem', 'biblia-do-canal.md', biblia);
    await salvarNoCanal(canalId, 'modelagem', 'storyboard-modelo.md', `# Storyboard modelo\n\n| tempo | plano | mostra | texto | som |\n|---|---|---|---|---|\n${dna.storyboardModelo.map((s) => `| ${s.tempo} | ${s.plano} | ${s.mostra} | ${s.texto} | ${s.som} |`).join('\n')}\n`);
    estados.set(canalId, { estado: 'ok', passo: 'pronto', erro: null });

    await dizer(`DNA do canal pronto (versão ${versao}). ${dna.resumo}\n\nTítulos: ${dna.titulos.formulas.slice(0, 3).map((f) => `"${f.molde}"`).join(', ')}.\nCapa: ${dna.capa.layout}\nCenas: ${dna.cenas.tipo}; ${dna.cenas.estilo}\n${dna.personagens[0] ? `Nosso protagonista: ${dna.personagens[0].nome}.` : ''}\nO DNA completo está em Pastas → canal → modelagem (biblia-do-canal.md). Passei para todos os agentes.${avisos.length ? `\n\nAvisos: ${avisos.slice(0, 4).join(' | ')}` : ''}`);
    await recado(canalId, 'modelagem', 'designer', `DNA pronto. Identidade: perfil ${dna.identidade.perfil || '—'}; banner ${dna.identidade.banner || '—'}. Cenas: ${dna.cenas.estilo || dna.cenas.tipo}. Capa: ${dna.capa.layout}. Personagens fixos: ${dna.personagens.map((p) => p.nome).join(', ') || '—'}.`);
    await recado(canalId, 'modelagem', 'pauteiro', `DNA pronto. Campeões do canal de referência: ${dna.referencias.flatMap((r) => r.campeoes.slice(0, 3)).map((x) => `"${x.titulo}"`).join(', ')}. Use os moldes: ${dna.titulos.formulas.slice(0, 4).map((f) => `"${f.molde}"`).join(', ')}.`);
    await recado(canalId, 'modelagem', 'roteirista', `DNA pronto. Estrutura: ${dna.roteiro.estrutura.map((e) => `${e.parte} (${e.duracao})`).join(' → ')}. Pessoa: ${dna.roteiro.pessoa}. Tom: ${dna.roteiro.tom}. Ritmo de ${dna.audio.wpm ?? 150} palavras por minuto.`);
    await recado(canalId, 'modelagem', 'auditor', 'DNA pronto. Vou te mandar tudo que preciso que você confira: roteiro, capa e edição seguem o DNA, sem copiar o canal de referência.');
    await recado(canalId, 'modelagem', 'editor', `DNA pronto. Edição: ${dna.edicao.cortesPorMin ?? '?'} cortes/min, ${dna.edicao.movimento || '—'}, legendas: ${dna.edicao.legendas || '—'}. Som: ${dna.audio.musica || '—'} (${dna.audio.volumeMusica || '—'}).`);
    return { versao, dna };
  });
}

function media(xs: number[]): number | null {
  return xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null;
}

async function salvarDna(canalId: string, dna: Dna, biblia: string, fontes: Record<string, unknown>): Promise<number> {
  const { rows } = await pool.query<{ versao: number }>(
    `INSERT INTO channel_dna (channel_id, versao, dna, biblia, fontes)
     VALUES ($1, COALESCE((SELECT max(versao) FROM channel_dna WHERE channel_id = $1), 0) + 1, $2, $3, $4) RETURNING versao`,
    [canalId, JSON.stringify(dna), biblia, JSON.stringify(fontes)]);
  return rows[0].versao;
}

/** O DNA em texto, para você ler (vai na pasta modelagem). */
export function bibliaDoCanal(nome: string, d: Dna, medidas: Medidas[], avisos: string[]): string {
  const l = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- —');
  return [
    `# Bíblia do canal "${nome}"`, '', d.resumo, '',
    '## Canais de referência', ...d.referencias.map((r) => `### ${r.nome}\n${r.url}\nMediana de views: ${r.medianaViews ?? '?'}\n${r.campeoes.map((c) => `- "${c.titulo}" — ${c.views ?? '?'} views (${c.vezes}x a média)`).join('\n')}`), '',
    '## Títulos', ...d.titulos.formulas.map((f) => `- **${f.molde}** — ex.: "${f.exemplo}". ${f.porQue}`), `Tamanho médio: ${d.titulos.tamanhoMedio} caracteres. Gatilhos: ${d.titulos.gatilhos.join(', ')}`, l(d.titulos.regras), '',
    '## Capa', `Layout: ${d.capa.layout}`, `Texto: ${d.capa.texto.palavras} · fonte ${d.capa.texto.fonte} · cor ${d.capa.texto.cor} · contorno ${d.capa.texto.contorno} · ${d.capa.texto.tamanho} · ${d.capa.texto.posicao}`,
    `Personagem: ${d.capa.personagem.expressao} · ${d.capa.personagem.pose} · ${d.capa.personagem.enquadramento} · ${d.capa.personagem.reacao}`, `Cores: ${d.capa.cores} · Luz: ${d.capa.iluminacao} · Textura: ${d.capa.textura} · Composição: ${d.capa.composicao}`, l(d.capa.regras), '',
    '## Identidade', `Foto de perfil: ${d.identidade.perfil}`, `Banner: ${d.identidade.banner}`, '',
    '## Cenas', `${d.cenas.tipo} · ${d.cenas.estilo}`, `Textura: ${d.cenas.textura} · Luz: ${d.cenas.iluminacao} · Paleta: ${d.cenas.paleta} · Câmera: ${d.cenas.camera}`, `Ambientes: ${d.cenas.ambientes} · Texto na tela: ${d.cenas.textoNaTela}`, l(d.cenas.regras), '',
    '## Personagens do nosso canal', ...d.personagens.map((p) => `### ${p.nome} (${p.papel}, ${p.idade})\n- Cabelo: ${p.cabelo}\n- Rosto: ${p.rosto}\n- Corpo: ${p.corpo}\n- Roupa: ${p.roupa}\n- Braços e mãos: ${p.bracosMaos}\n- Acessórios: ${p.acessorios}\n- Expressões: ${p.expressoes}\n- Âncora: ${p.comoManterIgual}`), '',
    `## Edição ${d.edicao.medido ? '(medida nos vídeos enviados)' : '(estimada)'}`, `${d.edicao.cortesPorMin ?? '?'} cortes/min · plano médio ${d.edicao.planoMedioSeg ?? '?'} s · ${d.edicao.paradoPct ?? '?'}% imagem parada`, `Movimento: ${d.edicao.movimento} · Transições: ${d.edicao.transicoes} · Legendas: ${d.edicao.legendas} · Feito por código: ${d.edicao.feitoPorCodigo}`, '',
    `## Som ${d.audio.medido ? '(medido)' : '(estimado)'}`, `Música: ${d.audio.musica} (${d.audio.volumeMusica}) · Efeitos: ${d.audio.efeitos.join(', ')} · Narração: ${d.audio.narracao} · ${d.audio.wpm ?? '?'} palavras/min`,
    ...medidas.map((m) => `- ${m.arquivo}: ${m.duracaoSeg}s, ${m.cortesPorMin} cortes/min, ${m.paradoPct}% parado${m.fala ? `, ${m.fala.wpm} palavras/min` : ''}${m.audio?.diferencaDb != null ? `, fundo ${m.audio.diferencaDb} dB abaixo da voz` : ''}`), '',
    '## Roteiro', ...d.roteiro.estrutura.map((e) => `- **${e.parte}** (${e.duracao}): ${e.objetivo}`), `Gancho: ${d.roteiro.gancho}`, `Ritmo: ${d.roteiro.ritmo} · Pessoa: ${d.roteiro.pessoa} · Tom: ${d.roteiro.tom}`, `Cliffhangers: ${d.roteiro.cliffhangers} · Fechamento: ${d.roteiro.cta}`, l(d.roteiro.regras), '',
    '## Originalidade (não copiar)', l(d.originalidade.naoCopiar), `Diferencial: ${d.originalidade.diferencial}`,
    ...(avisos.length ? ['', '## Avisos da modelagem', l(avisos)] : []), '',
  ].join('\n');
}

/** Começa em segundo plano (uma por canal). */
export function iniciarModelagem(canalId: string, deps?: DepsModelagem): Promise<void> {
  if (estados.get(canalId)?.estado === 'trabalhando') return Promise.resolve();
  estados.set(canalId, { estado: 'trabalhando', passo: 'começando', erro: null });
  return modelar(canalId, deps).then(() => undefined).catch(async (e) => {
    const msg = (e as Error).message.slice(0, 300);
    estados.set(canalId, { estado: 'erro', passo: 'parou', erro: msg });
    console.error(`[modelagem] ${canalId.slice(0, 8)}: ${msg}`);
    await falar(canalId, 'modelagem', `Não consegui terminar a modelagem: ${msg}. Tento de novo sozinho daqui a pouco.`).catch(() => {});
  });
}
