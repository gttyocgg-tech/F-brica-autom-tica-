/**
 * Fábrica de vídeos: funções (agentes), canais e dados de demonstração.
 * Tudo aqui é SIMULADO enquanto o servidor de agentes não existir.
 */
import type { DemoProfile } from '../data/demo.ts';

export type RoleId = 'modelagem' | 'designer' | 'pauteiro' | 'roteirista' | 'narrador' | 'editor' | 'auditor' | 'publicador' | 'mordomo';

export interface RoleDef {
  id: RoleId;
  name: string;
  /** Cor fixa da função (a mesma em todos os canais). */
  color: string;
  role: string;
  tasks: string[];
  /** Ferramentas fictícias mostradas em "Usando ...". */
  tools: string[];
}

/** Ordem igual à referência: Designer, Pauteiro, Roteirista, Narrador, Editor, Auditor, Mordomo. */
export const ROLES: readonly RoleDef[] = [
  {
    id: 'modelagem',
    name: 'Modelagem',
    color: '#F43F5E',
    role: 'DNA do canal',
    tasks: ['Ler o canal de referência', 'Analisar capas uma por uma', 'Analisar cenas quadro a quadro', 'Medir cortes, som e narração', 'Montar o DNA do canal'],
    tools: ['YouTube', 'IA que enxerga', 'ffmpeg', 'Transcrição'],
  },
  {
    id: 'designer',
    name: 'Designer',
    color: '#E879A6',
    role: 'Capa · Banner',
    tasks: ['Preparar referências de capa', 'Organizar imagens com licença', 'Salvar capa na pasta', 'Montar banner do canal'],
    tools: ['Hub IA', 'Licenças', 'Pillow'],
  },
  {
    id: 'pauteiro',
    name: 'Pauteiro',
    color: '#F2C14E',
    role: 'Pesquisa · Pauta',
    tasks: ['Analisar nicho e subnicho', 'Comparar idiomas do tema', 'Extrair fórmula do vídeo de referência', 'Listar ideias de pauta'],
    tools: ['YouTube API', 'Gemini', 'Dark Radar'],
  },
  {
    id: 'roteirista',
    name: 'Roteirista',
    color: '#A78BFA',
    role: 'Roteiro',
    tasks: ['Escrever gancho do vídeo', 'Escrever roteiro com fontes', 'Corrigir pontos do Auditor', 'Ajustar tom do canal'],
    tools: ['Gemini', 'Fontes', 'Guia de estilo'],
  },
  {
    id: 'narrador',
    name: 'Narrador',
    color: '#F59E6B',
    role: 'Narração',
    tasks: ['Gerar narração do capítulo', 'Conferir pronúncia de nomes', 'Ajustar pausas', 'Exportar áudio'],
    tools: ['ElevenLabs', 'edge-tts', 'ffmpeg'],
  },
  {
    id: 'editor',
    name: 'Editor',
    color: '#3CC9B0',
    role: 'Edição · Render',
    tasks: ['Montar cenas do vídeo', 'Sincronizar legenda', 'Renderizar vídeo', 'Suavizar cortes'],
    tools: ['ffmpeg', 'Hub IA', 'Licenças'],
  },
  {
    id: 'auditor',
    name: 'Auditor',
    color: '#E5575B',
    role: 'Revisão · 99%',
    tasks: ['Auditar roteiro', 'Auditar edição', 'Checar diretrizes do YouTube', 'Checar originalidade', 'Conferir licenças'],
    tools: ['Fontes', 'ffmpeg', 'Diretrizes YT'],
  },
  {
    id: 'publicador',
    name: 'Publicador',
    color: '#60A5FA',
    role: 'Título · Descrição · Postagem',
    tasks: ['Preparar título e descrição', 'Conferir a capa do vídeo', 'Enviar 1 hora antes e programar no YouTube'],
    tools: ['YouTube API', 'Capa', 'Tags'],
  },
  {
    id: 'mordomo',
    name: 'Mordomo',
    color: '#8FA3B8',
    role: 'Pastas · Limpeza',
    tasks: ['Criar pastas do vídeo', 'Nomear pastas por agente', 'Limpar arquivos antigos', 'Organizar a casa'],
    tools: ['Arquivos', 'Lixeira 7 dias'],
  },
];

export interface ChannelDef {
  id: string;
  name: string;
  /** Cor da barra do cartão do canal. */
  color: string;
  /** Funções ativas neste canal (demo). */
  roles: RoleId[];
}

/** Demo: a casa tem 10 mesas (8 + 2). */
export const DEMO_CHANNELS: readonly ChannelDef[] = [
  { id: 'carros', name: 'Canal de Carros', color: '#E5575B', roles: ['designer', 'pauteiro', 'roteirista', 'narrador', 'editor', 'auditor', 'publicador', 'mordomo'] },
  { id: 'historia', name: 'Canal de História', color: '#F2A93B', roles: ['pauteiro', 'roteirista'] },
];

export function factoryProfiles(channels: readonly ChannelDef[] = DEMO_CHANNELS): DemoProfile[] {
  const out: DemoProfile[] = [];
  for (const ch of channels) {
    for (const rid of ch.roles) {
      const r = ROLES.find((x) => x.id === rid)!;
      out.push({
        id: `${ch.id}-${r.id}`,
        sessionId: `fab-${ch.id}-${r.id}`,
        agentName: r.name,
        agentRole: r.role,
        projectName: ch.name,
        model: 'demo',
        color: r.color,
        tasks: r.tasks,
        tools: r.tools,
        permissionTools: r.tools.slice(0, 1),
      });
    }
  }
  return out;
}

export function channelColor(name: string | null): string {
  return DEMO_CHANNELS.find((c) => c.name === name)?.color ?? '#6FA8DC';
}

/** Função de um agente da fábrica a partir da chave (ex.: demo:fab-carros-auditor). */
export function roleOfKey(key: string): RoleId | null {
  const m = /fab-[a-z0-9]+-(modelagem|designer|pauteiro|roteirista|narrador|editor|auditor|publicador|mordomo)$/.exec(key);
  return (m?.[1] as RoleId | undefined) ?? null;
}
