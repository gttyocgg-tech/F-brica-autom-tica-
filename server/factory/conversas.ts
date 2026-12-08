// ============================================================
// server/factory/conversas.ts — o que os agentes falam no chat e os recados de um agente para outro
//
// - falar: mensagem do agente no chat dele (você vê o andamento)
// - recado: um agente passa a tarefa para o próximo; aparece no chat de quem recebe, com quem mandou
// ============================================================
import { pool } from './db.ts';

export const NOMES: Record<string, string> = {
  modelagem: 'Modelagem', designer: 'Designer', pauteiro: 'Pauteiro', roteirista: 'Roteirista', narrador: 'Narrador',
  editor: 'Editor', auditor: 'Auditor', publicador: 'Publicador', mordomo: 'Mordomo',
};

export async function falar(canalId: string, agente: string, texto: string, meta: Record<string, unknown> = {}): Promise<void> {
  await pool.query(`INSERT INTO chat_messages (channel_id, agent, role, text, meta) VALUES ($1,$2,'agente',$3,$4)`,
    [canalId, agente, texto.slice(0, 6000), JSON.stringify({ autopiloto: true, ...meta })]);
}

/** Recado entre agentes: fica no chat de quem recebe, marcado com quem mandou. */
export async function recado(canalId: string, de: string, para: string, texto: string, meta: Record<string, unknown> = {}): Promise<void> {
  await falar(canalId, para, `📨 ${NOMES[de] ?? de} → ${NOMES[para] ?? para}: ${texto}`, { de, para, ...meta });
}
