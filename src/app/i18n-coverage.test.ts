/**
 * i18n coverage: every translation key referenced by the UI source (app shell, landing page,
 * 3D office) must exist in BOTH English and Brazilian Portuguese, and the dictionaries must
 * expose the exact same key sets. A missing key would otherwise silently fall back to English
 * (or, worse, render the raw key).
 */
import { describe, expect, it } from 'vitest';
import { appMessages } from '../i18n/app.ts';
import { commonMessages } from '../i18n/common.ts';
import { messages, type Messages } from '../i18n/index.ts';
import { landingMessages } from '../i18n/landing.ts';

const sources = import.meta.glob(['/src/app/**/*.{ts,tsx}', '/src/landing/**/*.{ts,tsx}', '/src/office/**/*.{ts,tsx}', '!**/*.test.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const en = messages.en;
const pt = messages['pt-BR'];
const allKeys = new Set([...Object.keys(en), ...Object.keys(pt)]);
/** First dotted segment of every known key ("app", "landing", "state", ...). */
const namespaces = new Set([...allKeys].map((k) => k.split('.')[0]));

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

/** Keys passed as a string literal to t('...') / translate(locale, '...'). */
function literalCalls(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/\bt\(\s*(['"])([\w.-]+)\1/g)) out.push(m[2]);
  for (const m of code.matchAll(/\btranslate\(\s*[\w.[\]'"-]+\s*,\s*(['"])([\w.-]+)\1/g)) out.push(m[2]);
  return out;
}

/** Template-literal keys such as t(`landing.faq.${id}.q`) → a regex over the dictionary keys. */
function templateCalls(code: string): { source: string; re: RegExp }[] {
  const out: { source: string; re: RegExp }[] = [];
  for (const m of code.matchAll(/\b(?:t|translate\([^,()]+,)\(?\s*`([^`]+)`/g)) {
    const tpl = m[1];
    if (!tpl.includes('${')) continue;
    const pattern = tpl
      .split(/\$\{[^}]*\}/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\w-]+');
    out.push({ source: tpl, re: new RegExp(`^${pattern}$`) });
  }
  return out;
}

/** Quoted string literals shaped like a key of a known namespace (e.g. noteKey: 'landing.x.y'). */
function keyLikeLiterals(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/(['"])([a-zA-Z]+(?:\.[\w-]+)+)\1/g)) {
    const key = m[2];
    if (namespaces.has(key.split('.')[0]) && !/\.(tsx?|css|m?js|json|html|svg|png)$/.test(key)) out.push(key);
  }
  return out;
}

describe('i18n dictionaries', () => {
  const dictionaries: [string, Messages][] = [
    ['common', commonMessages],
    ['app', appMessages],
    ['landing', landingMessages],
  ];

  for (const [name, dict] of dictionaries) {
    it(`${name}: en and pt-BR have the same key set and placeholders`, () => {
      const enKeys = Object.keys(dict.en).sort();
      const ptKeys = Object.keys(dict['pt-BR']).sort();
      expect(enKeys.filter((k) => !(k in dict['pt-BR'])), 'missing in pt-BR').toEqual([]);
      expect(ptKeys.filter((k) => !(k in dict.en)), 'missing in en').toEqual([]);
      for (const k of enKeys) expect(placeholders(dict['pt-BR'][k]), k).toEqual(placeholders(dict.en[k]));
    });

    it(`${name}: no empty translations`, () => {
      for (const locale of ['en', 'pt-BR'] as const) {
        for (const [k, v] of Object.entries(dict[locale])) expect(v.trim().length, `${locale} ${k}`).toBeGreaterThan(0);
      }
    });
  }

  it('merged dictionaries have identical key sets', () => {
    expect(Object.keys(pt).sort()).toEqual(Object.keys(en).sort());
  });
});

describe('i18n keys used in source files', () => {
  it('scans the UI source tree', () => {
    const files = Object.keys(sources);
    expect(files.some((f) => f.startsWith('/src/app/'))).toBe(true);
    expect(files.some((f) => f.startsWith('/src/landing/'))).toBe(true);
    expect(files.some((f) => f.startsWith('/src/office/'))).toBe(true);
    // Guard against the extraction regexes silently matching nothing.
    const code = Object.values(sources);
    expect(code.flatMap(literalCalls).length).toBeGreaterThan(100);
    expect(code.flatMap(templateCalls).length).toBeGreaterThan(5);
    expect(code.flatMap(keyLikeLiterals).length).toBeGreaterThan(100);
  });

  it('every literal t()/translate() key exists in en and pt-BR', () => {
    const missing: string[] = [];
    for (const [file, code] of Object.entries(sources)) {
      for (const key of literalCalls(code)) {
        if (!(key in en)) missing.push(`en: ${key} (${file})`);
        if (!(key in pt)) missing.push(`pt-BR: ${key} (${file})`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('every key-shaped string literal of a known namespace exists in en and pt-BR', () => {
    const missing: string[] = [];
    for (const [file, code] of Object.entries(sources)) {
      for (const key of keyLikeLiterals(code)) {
        if (!(key in en)) missing.push(`en: ${key} (${file})`);
        if (!(key in pt)) missing.push(`pt-BR: ${key} (${file})`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('every template-literal key prefix resolves to at least one key in each locale', () => {
    const unresolved: string[] = [];
    for (const [file, code] of Object.entries(sources)) {
      for (const { source, re } of templateCalls(code)) {
        if (!Object.keys(en).some((k) => re.test(k))) unresolved.push(`en: ${source} (${file})`);
        if (!Object.keys(pt).some((k) => re.test(k))) unresolved.push(`pt-BR: ${source} (${file})`);
      }
    }
    expect(unresolved).toEqual([]);
  });
});
