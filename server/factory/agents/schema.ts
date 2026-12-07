export type Campo =
  | { t: 'str'; min?: number; max?: number }
  | { t: 'int'; min?: number; max?: number }
  | { t: 'num'; min?: number; max?: number }
  | { t: 'bool' }
  | { t: 'enum'; valores: string[] }
  | { t: 'lista'; de: Campo; min?: number; max?: number }
  | { t: 'obj'; campos: Record<string, Campo> };

export interface Problema { caminho: string; motivo: string }

export function validar(v: unknown, c: Campo, caminho = '$'): Problema[] {
  const p: Problema[] = [];
  switch (c.t) {
    case 'str':
      if (typeof v !== 'string') return [{ caminho, motivo: 'nao e texto' }];
      if (c.min !== undefined && v.length < c.min) p.push({ caminho, motivo: `min ${c.min}` });
      if (c.max !== undefined && v.length > c.max) p.push({ caminho, motivo: `max ${c.max}` });
      return p;
    case 'int':
    case 'num':
      if (typeof v !== 'number' || !Number.isFinite(v)) return [{ caminho, motivo: 'nao e numero' }];
      if (c.t === 'int' && !Number.isInteger(v)) p.push({ caminho, motivo: 'nao e inteiro' });
      if (c.min !== undefined && v < c.min) p.push({ caminho, motivo: `min ${c.min}` });
      if (c.max !== undefined && v > c.max) p.push({ caminho, motivo: `max ${c.max}` });
      return p;
    case 'bool':
      return typeof v === 'boolean' ? [] : [{ caminho, motivo: 'nao e booleano' }];
    case 'enum':
      return c.valores.includes(v as string) ? [] : [{ caminho, motivo: `esperado ${c.valores.join('|')}` }];
    case 'lista': {
      if (!Array.isArray(v)) return [{ caminho, motivo: 'nao e lista' }];
      if (c.min !== undefined && v.length < c.min) p.push({ caminho, motivo: `min ${c.min} itens` });
      if (c.max !== undefined && v.length > c.max) p.push({ caminho, motivo: `max ${c.max} itens` });
      v.forEach((x, i) => p.push(...validar(x, c.de, `${caminho}[${i}]`)));
      return p;
    }
    case 'obj':
      if (!v || typeof v !== 'object' || Array.isArray(v)) return [{ caminho, motivo: 'nao e objeto' }];
      for (const [k, sub] of Object.entries(c.campos)) {
        p.push(...validar((v as Record<string, unknown>)[k], sub, `${caminho}.${k}`));
      }
      return p;
  }
}
