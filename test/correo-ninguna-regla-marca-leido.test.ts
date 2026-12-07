/**
 * Ninguna regla de correo marca como leído. Nico: el correo nunca se borra ni se marca
 * leído. La acción `leido` existía en el esquema con la etiqueta «marcar como leído», pero
 * lo que hace `limpiar` con ella es MOVER a Asistenta/Limpieza (cleanup.ts). La etiqueta
 * mentía sobre una escritura. Ahora una regla nueva `leido` se guarda como `limpieza` y se
 * avisa; las ya guardadas siguen funcionando y se rotulan con lo que hacen.
 */
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addRule, loadRules, RULE_ACTION_LABEL } from '../src/mail/rules.js';
import { createMailRulesTool } from '../src/tools/mail-rules.js';

const tmp = () => join(mkdtempSync(join(tmpdir(), 'pa-reglas-')), 'rules.json');

function sources(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('ninguna regla marca leído', () => {
  it('una regla nueva «leido» se guarda como «limpieza»', () => {
    const file = tmp();
    const saved = addRule({ texto: 'x', remitente: 'linkedin', accion: 'leido' }, file);
    expect(typeof saved).toBe('object');
    expect(loadRules(file)[0]?.accion).toBe('limpieza');
  });

  it('la etiqueta de una regla «leido» ya guardada no promete marcar leído', () => {
    expect(RULE_ACTION_LABEL.leido).not.toMatch(/^marcar como le/);
    expect(RULE_ACTION_LABEL.leido).toMatch(/mover/);
    expect(RULE_ACTION_LABEL.leido).toMatch(/no marca/);
  });

  it('crear con «leído» por la herramienta lo dice claro', async () => {
    const file = tmp();
    const tool = createMailRulesTool({ account: async () => null, rulesFile: file });
    const r = await tool.execute('t', {
      action: 'crear',
      remitente: 'linkedin',
      accion: 'leido',
    } as never);
    const text = (r.content[0] as { text: string }).text;
    expect(text).toMatch(/no marco como leído/i);
    expect(loadRules(file)[0]?.accion).toBe('limpieza');
  });

  it('en src/ nada escribe flags de correo (\\Seen) ni borra para siempre', () => {
    const bad = /messageFlags(Add|Set|Remove)|messageDelete|\.expunge\(/;
    // Sin comentarios: move.ts los nombra para decir que NO existen.
    const code = (f: string) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
        .join('\n');
    const hits = sources('src').filter((f) => bad.test(code(f)));
    expect(hits).toEqual([]);
  });
});
