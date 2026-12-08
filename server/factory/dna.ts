// ============================================================
// server/factory/dna.ts — o DNA do canal (feito pela Modelagem) e o resumo que cada agente recebe
// ============================================================
import { pool } from './db.ts';

export interface Personagem {
  nome: string; papel: string; idade: string; cabelo: string; rosto: string; corpo: string; roupa: string;
  bracosMaos: string; acessorios: string; expressoes: string; comoManterIgual: string;
}

export interface Dna {
  resumo: string;
  referencias: { nome: string; url: string; medianaViews: number | null; campeoes: { titulo: string; views: number | null; vezes: number }[] }[];
  titulos: { formulas: { molde: string; exemplo: string; porQue: string }[]; tamanhoMedio: number; gatilhos: string[]; regras: string[] };
  capa: {
    layout: string; texto: { palavras: string; fonte: string; cor: string; contorno: string; tamanho: string; posicao: string };
    personagem: { expressao: string; pose: string; enquadramento: string; reacao: string };
    cores: string; iluminacao: string; textura: string; composicao: string; elementos: string[]; regras: string[];
  };
  identidade: { perfil: string; banner: string };
  cenas: { tipo: string; estilo: string; textura: string; iluminacao: string; paleta: string; camera: string; ambientes: string; textoNaTela: string; regras: string[] };
  personagens: Personagem[];
  edicao: { cortesPorMin: number | null; planoMedioSeg: number | null; paradoPct: number | null; movimento: string; transicoes: string; legendas: string; feitoPorCodigo: string; medido: boolean };
  audio: { musica: string; volumeMusica: string; efeitos: string[]; narracao: string; wpm: number | null; medido: boolean };
  roteiro: { estrutura: { parte: string; duracao: string; objetivo: string }[]; gancho: string; ritmo: string; pessoa: string; tom: string; cliffhangers: string; cta: string; regras: string[] };
  storyboardModelo: { tempo: string; plano: string; mostra: string; texto: string; som: string }[];
  originalidade: { naoCopiar: string[]; diferencial: string };
}

export interface DnaSalvo { versao: number; dna: Dna; biblia: string; criadoEm: string }

export async function dnaAtual(canalId: string): Promise<DnaSalvo | null> {
  const { rows } = await pool.query<{ versao: number; dna: Dna; biblia: string; created_at: Date }>(
    `SELECT versao, dna, biblia, created_at FROM channel_dna WHERE channel_id = $1 ORDER BY versao DESC LIMIT 1`, [canalId]);
  const r = rows[0];
  return r ? { versao: r.versao, dna: r.dna, biblia: r.biblia, criadoEm: r.created_at.toISOString() } : null;
}

const lista = (xs: string[] | undefined) => (xs?.length ? xs.map((x) => `- ${x}`).join('\n') : '- (nada específico)');
const t = (x: unknown) => (typeof x === 'string' && x.trim() ? x.trim() : '—');

export function fichaPersonagem(p: Personagem): string {
  return `${p.nome} (${p.papel}, ${p.idade}): cabelo ${p.cabelo}; rosto ${p.rosto}; corpo ${p.corpo}; roupa ${p.roupa}; braços e mãos ${p.bracosMaos}; acessórios ${p.acessorios}; expressões ${p.expressoes}. Para manter igual: ${p.comoManterIgual}`;
}

/** O pedaço do DNA que interessa a cada agente (texto para ir no prompt). */
export function briefing(d: Dna, agente: 'pauteiro' | 'roteirista' | 'auditor' | 'designer' | 'capa' | 'narrador' | 'editor'): string {
  const ref = d.referencias.map((r) => `${r.nome}: ${r.campeoes.slice(0, 8).map((c) => `"${c.titulo}" (${c.views ?? '?'} views, ${c.vezes}x a média)`).join('; ')}`).join('\n');
  const titulos = `Fórmulas de título que funcionam no canal de referência:\n${d.titulos.formulas.map((f) => `- molde "${f.molde}" (ex.: "${f.exemplo}") — ${f.porQue}`).join('\n')}\nTamanho médio: ${d.titulos.tamanhoMedio} caracteres. Gatilhos: ${d.titulos.gatilhos.join(', ') || '—'}.\nRegras:\n${lista(d.titulos.regras)}`;
  const roteiro = `Estrutura do roteiro:\n${d.roteiro.estrutura.map((e) => `- ${e.parte} (${e.duracao}): ${e.objetivo}`).join('\n')}\nGancho: ${t(d.roteiro.gancho)}\nRitmo: ${t(d.roteiro.ritmo)}\nPessoa narrativa: ${t(d.roteiro.pessoa)} · Tom: ${t(d.roteiro.tom)}\nCliffhangers: ${t(d.roteiro.cliffhangers)}\nFechamento/CTA: ${t(d.roteiro.cta)}\nRegras:\n${lista(d.roteiro.regras)}\nNarração: ${d.audio.wpm ?? 150} palavras por minuto.`;
  const cenas = `Estilo das cenas: ${t(d.cenas.tipo)}; ${t(d.cenas.estilo)}. Textura: ${t(d.cenas.textura)}. Luz: ${t(d.cenas.iluminacao)}. Paleta: ${t(d.cenas.paleta)}. Câmera: ${t(d.cenas.camera)}. Ambientes: ${t(d.cenas.ambientes)}.\nRegras:\n${lista(d.cenas.regras)}`;
  const pers = d.personagens.length ? `Personagens fixos do NOSSO canal (sempre iguais):\n${d.personagens.map(fichaPersonagem).join('\n')}` : '';
  const capa = `Capa (thumbnail): layout ${t(d.capa.layout)}. Texto: ${t(d.capa.texto.palavras)}; fonte ${t(d.capa.texto.fonte)}; cor ${t(d.capa.texto.cor)}; contorno ${t(d.capa.texto.contorno)}; tamanho ${t(d.capa.texto.tamanho)}; posição ${t(d.capa.texto.posicao)}. Personagem: expressão ${t(d.capa.personagem.expressao)}, pose ${t(d.capa.personagem.pose)}, enquadramento ${t(d.capa.personagem.enquadramento)}, reação ${t(d.capa.personagem.reacao)}. Cores ${t(d.capa.cores)}. Luz ${t(d.capa.iluminacao)}. Textura ${t(d.capa.textura)}. Composição ${t(d.capa.composicao)}. Elementos: ${d.capa.elementos.join(', ') || '—'}.\nRegras:\n${lista(d.capa.regras)}`;
  const original = `Originalidade — nunca copiar:\n${lista(d.originalidade.naoCopiar)}\nNosso diferencial: ${t(d.originalidade.diferencial)}`;
  const edicao = `Edição: ${d.edicao.cortesPorMin ?? '?'} cortes por minuto, plano médio de ${d.edicao.planoMedioSeg ?? '?'} s, ${d.edicao.paradoPct ?? '?'}% imagem parada. Movimento: ${t(d.edicao.movimento)}. Transições: ${t(d.edicao.transicoes)}. Legendas: ${t(d.edicao.legendas)}. Som: música ${t(d.audio.musica)} (${t(d.audio.volumeMusica)}); efeitos: ${d.audio.efeitos.join(', ') || '—'}.`;
  switch (agente) {
    case 'pauteiro': return `${d.resumo}\n\nVídeos campeões do canal de referência:\n${ref}\n\n${titulos}\n\n${original}`;
    case 'roteirista': return `${d.resumo}\n\n${roteiro}\n\n${pers}\n\n${original}`;
    case 'auditor': return `${d.resumo}\n\n${roteiro}\n\n${titulos}\n\n${capa}\n\n${edicao}\n\n${original}`;
    case 'designer': return `${d.resumo}\n\n${cenas}\n\n${pers}\n\nIdentidade: perfil ${t(d.identidade.perfil)}; banner ${t(d.identidade.banner)}.\n\n${original}`;
    case 'capa': return `${capa}\n\n${pers}\n\n${original}`;
    case 'narrador': return `Narração: ${t(d.audio.narracao)}; ${d.audio.wpm ?? 150} palavras por minuto. Tom: ${t(d.roteiro.tom)}.`;
    case 'editor': return `${edicao}\n\nStoryboard modelo:\n${d.storyboardModelo.map((s) => `- ${s.tempo} · ${s.plano} · ${s.mostra}${s.texto ? ` · texto: ${s.texto}` : ''}${s.som ? ` · som: ${s.som}` : ''}`).join('\n')}`;
  }
}

/** Completa o que a IA deixou faltando, para nenhum agente quebrar por campo ausente. */
export function normalizarDna(x: unknown): Dna {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
  const str = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 1500) : typeof v === 'number' ? String(v) : '');
  const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, 30) : []);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && Number.isFinite(Number(v)) && v.trim() ? Number(v) : null);
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(obj) : []);
  const ti = obj(o.titulos), ca = obj(o.capa), cat = obj(ca.texto), cap = obj(ca.personagem), ce = obj(o.cenas), ed = obj(o.edicao), au = obj(o.audio), ro = obj(o.roteiro), or = obj(o.originalidade), id = obj(o.identidade);
  return {
    resumo: str(o.resumo),
    referencias: arr(o.referencias).map((r) => ({ nome: str(r.nome), url: str(r.url), medianaViews: num(r.medianaViews), campeoes: arr(r.campeoes).map((c) => ({ titulo: str(c.titulo), views: num(c.views), vezes: num(c.vezes) ?? 0 })).slice(0, 15) })),
    titulos: { formulas: arr(ti.formulas).map((f) => ({ molde: str(f.molde), exemplo: str(f.exemplo), porQue: str(f.porQue) })).filter((f) => f.molde).slice(0, 12), tamanhoMedio: num(ti.tamanhoMedio) ?? 60, gatilhos: strs(ti.gatilhos), regras: strs(ti.regras) },
    capa: {
      layout: str(ca.layout), texto: { palavras: str(cat.palavras), fonte: str(cat.fonte), cor: str(cat.cor), contorno: str(cat.contorno), tamanho: str(cat.tamanho), posicao: str(cat.posicao) },
      personagem: { expressao: str(cap.expressao), pose: str(cap.pose), enquadramento: str(cap.enquadramento), reacao: str(cap.reacao) },
      cores: str(ca.cores), iluminacao: str(ca.iluminacao), textura: str(ca.textura), composicao: str(ca.composicao), elementos: strs(ca.elementos), regras: strs(ca.regras),
    },
    identidade: { perfil: str(id.perfil), banner: str(id.banner) },
    cenas: { tipo: str(ce.tipo), estilo: str(ce.estilo), textura: str(ce.textura), iluminacao: str(ce.iluminacao), paleta: str(ce.paleta), camera: str(ce.camera), ambientes: str(ce.ambientes), textoNaTela: str(ce.textoNaTela), regras: strs(ce.regras) },
    personagens: arr(o.personagens).map((p) => ({ nome: str(p.nome), papel: str(p.papel), idade: str(p.idade), cabelo: str(p.cabelo), rosto: str(p.rosto), corpo: str(p.corpo), roupa: str(p.roupa), bracosMaos: str(p.bracosMaos), acessorios: str(p.acessorios), expressoes: str(p.expressoes), comoManterIgual: str(p.comoManterIgual) })).filter((p) => p.nome).slice(0, 4),
    edicao: { cortesPorMin: num(ed.cortesPorMin), planoMedioSeg: num(ed.planoMedioSeg), paradoPct: num(ed.paradoPct), movimento: str(ed.movimento), transicoes: str(ed.transicoes), legendas: str(ed.legendas), feitoPorCodigo: str(ed.feitoPorCodigo), medido: ed.medido === true },
    audio: { musica: str(au.musica), volumeMusica: str(au.volumeMusica), efeitos: strs(au.efeitos), narracao: str(au.narracao), wpm: num(au.wpm), medido: au.medido === true },
    roteiro: { estrutura: arr(ro.estrutura).map((e) => ({ parte: str(e.parte), duracao: str(e.duracao), objetivo: str(e.objetivo) })).filter((e) => e.parte).slice(0, 12), gancho: str(ro.gancho), ritmo: str(ro.ritmo), pessoa: str(ro.pessoa), tom: str(ro.tom), cliffhangers: str(ro.cliffhangers), cta: str(ro.cta), regras: strs(ro.regras) },
    storyboardModelo: arr(o.storyboardModelo).map((s) => ({ tempo: str(s.tempo), plano: str(s.plano), mostra: str(s.mostra), texto: str(s.texto), som: str(s.som) })).filter((s) => s.mostra).slice(0, 30),
    originalidade: { naoCopiar: strs(or.naoCopiar), diferencial: str(or.diferencial) },
  };
}
