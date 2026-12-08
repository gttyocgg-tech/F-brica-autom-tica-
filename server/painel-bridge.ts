// ============================================================
// server/painel-bridge.ts — rotas /api/painel/* (botões de produção), só com a senha de administrador
//   GET  /api/painel/producao                 lista canais e vídeos com o andamento
//   GET  /api/painel/diagnostico              o que falta para os agentes trabalharem (chaves, banco, workers)
//   POST /api/painel/canais                   { nome, vozId }
//   POST /api/painel/videos                   { canalId, titulo, roteiro, fonte? }
//   POST /api/painel/videos/:id/(produzir|auditar|metadados|aprovar|publicar)
//   POST /api/painel/videos/:id/cancelar      para a produção e apaga o vídeo (menos os já enviados ao YouTube)
//   GET  /api/painel/ias                      APIs de IA cadastradas (sem a chave) + as das variáveis
//   POST /api/painel/ias                      { id?, nome, descricao, formato, url, chave, modelos, ativa }
//   POST /api/painel/ias/:id/(apagar|subir|testar)
// Sem DATABASE_URL: 503. Os módulos da fábrica só carregam na primeira chamada.
// ============================================================
import type { IncomingMessage, ServerResponse } from 'node:http';

const MAX_BODY = 300_000;
let mod: Promise<typeof import('./factory/painel.ts')> | null = null;
const carregar = () => (mod ??= import('./factory/painel.ts'));
let ag: Promise<typeof import('./factory/agentes.ts')> | null = null;
const carregarAgentes = () => (ag ??= import('./factory/agentes.ts'));
let idt: Promise<typeof import('./factory/identidade.ts')> | null = null;
const carregarIdentidade = () => (idt ??= import('./factory/identidade.ts'));
let ia: Promise<typeof import('./factory/llm.ts')> | null = null;
const carregarLlm = () => (ia ??= import('./factory/llm.ts'));

function enviar(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
const erro = (res: ServerResponse, status: number, code: string, detail: string) => enviar(res, status, { erro: { code, detail } });

async function corpo(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  const partes: Buffer[] = [];
  let total = 0;
  for await (const p of req) {
    total += (p as Buffer).length;
    if (total > MAX_BODY) return null;
    partes.push(p as Buffer);
  }
  if (!total) return {};
  try {
    const v = JSON.parse(Buffer.concat(partes).toString('utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function handlePainel(req: IncomingMessage, res: ServerResponse, pathname: string, search = ''): Promise<void> {
  if (!process.env.DATABASE_URL) return erro(res, 503, 'UNAVAILABLE', 'o banco de dados não está ligado neste servidor');
  const metodo = req.method ?? 'GET';
  try {
    const p = await carregar();
    if (pathname === '/api/painel/diagnostico' && metodo === 'GET') {
      const { diagnostico } = await import('./factory/diagnostico.ts');
      return enviar(res, 200, await diagnostico());
    }
    if (pathname === '/api/painel/producao' && metodo === 'GET') {
      const r = await p.listar();
      return enviar(res, r.status, r.body);
    }
    const mid = /^\/api\/painel\/canais\/([^/]+)\/identidade$/.exec(pathname);
    if (mid && metodo === 'GET') {
      const id = decodeURIComponent(mid[1]);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return erro(res, 404, 'NOT_FOUND', 'canal inexistente');
      return enviar(res, 200, await (await carregarIdentidade()).verIdentidade(id));
    }
    if (pathname === '/api/painel/ias' && metodo === 'GET') {
      const { listarApis } = await import('./factory/ia-apis.ts');
      const doAmbiente = (await carregarLlm()).iasDoAmbiente().map((x) => ({ id: x.id, nome: x.nome, formato: x.formato, modelos: x.modelos }));
      return enviar(res, 200, { apis: await listarApis(), doAmbiente });
    }
    if (pathname === '/api/painel/chat' && metodo === 'GET') {
      const a = await carregarAgentes();
      const q = new URLSearchParams(search);
      const agente = q.get('agente');
      if (!a.ehAgente(agente)) return erro(res, 422, 'INVALID', 'agente desconhecido');
      const provedor = await (await carregarLlm()).provedor();
      return enviar(res, 200, { ...(await a.conversa(q.get('canalId') ?? '', agente)), ia: provedor });
    }
    const mcanal = /^\/api\/painel\/canais\/([0-9a-f-]{36})\/(dna|voz|modelagem|referencias|identidade\/decidir|voz\/amostras|voz\/aprovar)$/i.exec(pathname);
    if (mcanal && metodo === 'GET' && mcanal[2] === 'dna') {
      const { dnaAtual } = await import('./factory/dna.ts');
      const { estadoModelagem } = await import('./factory/modelagem.ts');
      return enviar(res, 200, { dna: await dnaAtual(mcanal[1]), estado: estadoModelagem(mcanal[1]) });
    }
    if (mcanal && metodo === 'GET' && mcanal[2] === 'voz') {
      const { pool } = await import('./factory/db.ts');
      const { rows } = await pool.query(
        `SELECT c.voz_estilo AS estilo, c.voz_amostras AS amostras, c.aprovacoes, v.voice_id AS "vozAtual"
           FROM channels c LEFT JOIN voice_profiles v ON v.channel_id = c.id WHERE c.id = $1`, [mcanal[1]]);
      if (!rows[0]) return erro(res, 404, 'NOT_FOUND', 'canal inexistente');
      return enviar(res, 200, rows[0]);
    }
    if (mcanal && metodo === 'PUT' && mcanal[2] === 'referencias') {
      // envio de referência (imagem ou vídeo) direto para Pastas → canal → referencias, em fluxo (até 600 MB)
      const nome = new URLSearchParams(search).get('nome') ?? '';
      if (!/^[\w\- .()]{1,90}\.(jpe?g|png|webp|mp4|mov|webm|mkv)$/i.test(nome)) return erro(res, 422, 'INVALID', 'mande uma imagem (jpg, png, webp) ou um vídeo (mp4, mov, webm, mkv)');
      const { lojaDasPastas, pastaDoCanal } = await import('./factory/pastas.ts');
      const pasta = await pastaDoCanal(mcanal[1]);
      const loja = lojaDasPastas();
      if (!pasta || !loja) return erro(res, 503, 'UNAVAILABLE', 'as Pastas não estão ligadas neste servidor');
      const fs = await import('node:fs');
      const destino = loja.areaPath(pasta, 'referencias', nome.replace(/\s+/g, '-'));
      const tmp = `${destino}.parcial`;
      const limite = 600 * 1024 * 1024;
      let total = 0;
      const out = fs.createWriteStream(tmp);
      try {
        for await (const parte of req) {
          total += (parte as Buffer).length;
          if (total > limite) throw new Error('grande demais');
          if (!out.write(parte)) await new Promise<void>((r) => out.once('drain', () => r()));
        }
        await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())));
        fs.renameSync(tmp, destino);
      } catch (e) {
        out.destroy();
        fs.rmSync(tmp, { force: true });
        return erro(res, (e as Error).message === 'grande demais' ? 413 : 400, 'BAD_BODY', (e as Error).message === 'grande demais' ? 'arquivo acima de 600 MB' : 'o envio foi interrompido');
      }
      return enviar(res, 201, { ok: true, nome: destino.split('/').pop(), bytes: total });
    }
    if (metodo !== 'POST') return erro(res, 404, 'NOT_FOUND', 'rota inexistente');

    const b = await corpo(req);
    if (b === null) return erro(res, 413, 'BAD_BODY', 'corpo grande demais');
    if (mcanal && mcanal[2] === 'modelagem') {
      const { iniciarModelagem } = await import('./factory/modelagem.ts');
      void iniciarModelagem(mcanal[1]);
      return enviar(res, 202, { ok: true });
    }
    if (mcanal && mcanal[2] === 'identidade/decidir') {
      const tipo = b.tipo === 'perfil' || b.tipo === 'banner' ? b.tipo : null;
      const decisao = b.decisao === 'aprovado' || b.decisao === 'recusado' ? b.decisao : null;
      if (!tipo || !decisao) return erro(res, 422, 'INVALID', 'diga o tipo (perfil ou banner) e a decisão (aprovado ou recusado)');
      await (await carregarIdentidade()).decidirIdentidade(mcanal[1], tipo, decisao, typeof b.nota === 'string' ? b.nota : '');
      return enviar(res, 200, { ok: true });
    }
    if (mcanal && mcanal[2] === 'voz/amostras') {
      const { gerarAmostras } = await import('./factory/voz-amostras.ts');
      const estilo = typeof b.estilo === 'string' && b.estilo.trim() ? b.estilo.trim().slice(0, 200) : undefined;
      void gerarAmostras(mcanal[1], estilo).catch(async (e: unknown) => {
        const { falar } = await import('./factory/conversas.ts');
        await falar(mcanal[1], 'mordomo', `Não consegui gerar as amostras de voz: ${(e as Error).message.slice(0, 300)}`).catch(() => {});
      });
      return enviar(res, 202, { ok: true });
    }
    if (mcanal && mcanal[2] === 'voz/aprovar') {
      if (typeof b.voiceId !== 'string') return erro(res, 422, 'INVALID', 'qual amostra?');
      const { aprovarVoz } = await import('./factory/voz-amostras.ts');
      try {
        return enviar(res, 200, { ok: true, voz: await aprovarVoz(mcanal[1], b.voiceId) });
      } catch (e) {
        return erro(res, 404, 'NOT_FOUND', (e as Error).message);
      }
    }
    if (mid) {
      // refazer a foto de perfil e o banner
      const id = decodeURIComponent(mid[1]);
      if (!/^[0-9a-f-]{36}$/i.test(id)) return erro(res, 404, 'NOT_FOUND', 'canal inexistente');
      if (!(await (await import('./factory/servicos.ts')).temImagem())) return erro(res, 503, 'UNAVAILABLE', 'nenhuma API de imagem: cadastre uma em "APIs de IA" (marcada como Imagens) ou ponha a GEMINI_API_KEY na Railway');
      const ident = await carregarIdentidade();
      const tipo: ('perfil' | 'banner')[] | undefined = b.tipo === 'perfil' ? ['perfil'] : b.tipo === 'banner' ? ['banner'] : undefined;
      void ident.iniciarIdentidade(id, undefined, tipo);
      return enviar(res, 202, { ok: true });
    }
    if (pathname === '/api/painel/ias') {
      const { salvarApi } = await import('./factory/ia-apis.ts');
      return enviar(res, 200, await salvarApi(b));
    }
    const mia = /^\/api\/painel\/ias\/([0-9a-f-]{36})\/(apagar|subir|testar)$/i.exec(pathname);
    if (mia) {
      const x = await import('./factory/ia-apis.ts');
      if (mia[2] === 'apagar') { await x.apagarApi(mia[1]); return enviar(res, 200, { ok: true }); }
      if (mia[2] === 'subir') { await x.subirApi(mia[1]); return enviar(res, 200, { ok: true }); }
      const api = await x.apiPorId(mia[1]);
      if (!api) return erro(res, 404, 'NOT_FOUND', 'API não encontrada (ou a chave precisa ser cadastrada de novo)');
      const sv = await import('./factory/servicos.ts');
      const resultados: { modelo: string; ok: boolean; detalhe: string }[] = [];
      const provar = async (rotulo: string, fn: () => Promise<string>) => {
        try {
          const d = await fn();
          resultados.push({ modelo: rotulo, ok: true, detalhe: d });
        } catch (e) {
          resultados.push({ modelo: rotulo, ok: false, detalhe: (e as Error).message.slice(0, 300) });
        }
      };
      if (api.servicos.includes('texto') && api.formato !== 'elevenlabs') {
        const { perguntar } = await carregarLlm();
        const ia = { id: api.id, nome: api.nome, formato: api.formato, url: api.url, chave: api.chave, modelos: api.modelos };
        for (const m of (api.modelos.length ? api.modelos : ['']).slice(0, 10)) {
          await provar(`texto · ${m || 'modelo padrão'}`, async () => {
            const t = await perguntar(ia, m, 'Responda em uma frase curta.', [{ role: 'user', text: 'Diga "funcionando".' }]);
            if (!t) throw new Error('resposta vazia');
            return t.slice(0, 120);
          });
        }
      }
      if (api.servicos.includes('voz') && (api.formato === 'elevenlabs' || api.formato === 'openai' || api.formato === 'beatapi')) {
        const f = { id: api.id, nome: api.nome, tipo: api.formato, url: api.url, chave: api.chave, modelos: api.modelosVoz, voz: api.voz };
        const vozCanal = (await (await import('./factory/db.ts')).pool.query<{ voice_id: string }>(
          `SELECT voice_id FROM voice_profiles ORDER BY created_at DESC LIMIT 1`).catch(() => ({ rows: [] as { voice_id: string }[] }))).rows[0]?.voice_id ?? '';
        for (const m of (api.modelosVoz.length ? api.modelosVoz : ['']).slice(0, 5)) {
          await provar(`narração · ${m || 'modelo padrão'}`, async () => `áudio de ${Math.round((await sv.falar(f, m, vozCanal, 'Teste de narração.')).length / 1024)} KB`);
        }
      }
      if (api.servicos.includes('imagem') && (api.formato === 'gemini' || api.formato === 'openai' || api.formato === 'beatapi')) {
        const f = { id: api.id, nome: api.nome, formato: api.formato, url: api.url, chave: api.chave, modelos: api.modelosImagem };
        const m = api.modelosImagem[0] || (api.formato === 'gemini' ? 'gemini-2.5-flash-image' : api.formato === 'beatapi' ? 'nano-banana-2' : 'gpt-image-1');
        await provar(`imagem · ${m}`, async () => `imagem de ${Math.round((await sv.gerarImagemCom(f, m, 'um farol numa costa rochosa ao entardecer, ilustração', '1:1')).bytes.length / 1024)} KB`);
      }
      return enviar(res, 200, { resultados });
    }
    if (pathname === '/api/painel/canais') {
      const r = await p.criarCanal(b);
      return enviar(res, r.status, r.body);
    }
    if (pathname === '/api/painel/videos') {
      const r = await p.criarVideo(b);
      return enviar(res, r.status, r.body);
    }
    if (pathname === '/api/painel/chat') {
      const a = await carregarAgentes();
      if (!a.ehAgente(b.agente)) return erro(res, 422, 'INVALID', 'agente desconhecido');
      return enviar(res, 200, await a.enviar(String(b.canalId ?? ''), b.agente, typeof b.texto === 'string' ? b.texto : ''));
    }
    if (pathname === '/api/painel/ideias/criar') {
      const a = await carregarAgentes();
      const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string') : [];
      return enviar(res, 201, await a.criarVideosDeIdeias(String(b.canalId ?? ''), ids));
    }
    const mi = /^\/api\/painel\/ideias\/([^/]+)\/(aprovar|rejeitar)$/.exec(pathname);
    if (mi) {
      const a = await carregarAgentes();
      await a.marcarIdeia(decodeURIComponent(mi[1]), mi[2] === 'aprovar' ? 'aprovada' : 'rejeitada');
      return enviar(res, 200, { ok: true });
    }
    const mr = /^\/api\/painel\/videos\/([^/]+)\/roteiro$/.exec(pathname);
    if (mr) {
      const { escreverRoteiroCompleto } = await import('./factory/roteiro.ts');
      return enviar(res, 200, await escreverRoteiroCompleto(decodeURIComponent(mr[1])));
    }
    const mc = /^\/api\/painel\/videos\/([^/]+)\/cancelar$/.exec(pathname);
    if (mc) {
      const r = await p.cancelarVideo(decodeURIComponent(mc[1]));
      return enviar(res, r.status, r.body);
    }
    const m = /^\/api\/painel\/videos\/([^/]+)\/(produzir|auditar|metadados|aprovar|publicar)$/.exec(pathname);
    if (m) {
      const r = await p.agir(decodeURIComponent(m[1]), m[2] as (typeof p.ACOES)[number]);
      return enviar(res, r.status, r.body);
    }
    return erro(res, 404, 'NOT_FOUND', 'rota inexistente');
  } catch (e) {
    const x = e as { status?: unknown; code?: unknown; name?: string };
    if (e instanceof Error && e.name === 'Error' && typeof x.status === 'number' && typeof x.code === 'string') return erro(res, x.status, x.code, e.message);
    if (e instanceof Error && /invalid input syntax for type uuid/.test(e.message)) return erro(res, 404, 'NOT_FOUND', 'não encontrado');
    console.error(`[painel] ${metodo} ${pathname}: ${(e as Error).message}`);
    return erro(res, 500, 'INTERNAL', 'erro interno');
  }
}
