import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Fase 7 del troceo de cli.ts (2026-12-13): los comandos de servicios y
// del dueño (modelo/google/biblioteca/intenciones/invitación/noticias/
// metas/spotify/tailscale/obsidian/atajos/iphone/voz/altavoz/
// recordatorios) viven en daemon/comandos-varios.ts y los personales
// (memoria/exportar/perfil/calendario/skills/voice/steer/btw/compra) en
// daemon/comandos-personales.ts, con dependencias inyectadas; cli.ts solo
// los cablea y los registra en la tabla de comandos. Ninguna dependencia
// es tardía: todo lo que usan ya existía antes de cada bloque.

describe('comandos varios y personales fuera de cli.ts (fase 7)', () => {
  const cli = readFileSync(join(process.cwd(), 'src/cli.ts'), 'utf8');
  const varios = readFileSync(join(process.cwd(), 'src/daemon/comandos-varios.ts'), 'utf8');
  const personales = readFileSync(join(process.cwd(), 'src/daemon/comandos-personales.ts'), 'utf8');

  it('cli.ts cablea las factories y ya no contiene los cuerpos', () => {
    expect(cli).toContain('createComandosVarios({');
    expect(cli).toContain('createComandosPersonales({');
    expect(cli).not.toContain('const cmdModelo = async (');
    expect(cli).not.toContain('const cmdBiblioteca = async (');
    expect(cli).not.toContain('const cmdRecordatorios = async (');
    expect(cli).not.toContain('const cmdMemoria = async (');
    expect(cli).not.toContain('const cmdCalendario = async (');
    expect(cli).not.toContain('const cmdCompra = async (');
    expect(varios).toContain('const cmdModelo = async (');
    expect(varios).toContain('const cmdInvitacion = async (');
    expect(varios).toContain('const cmdRecordatorios = async (');
    expect(personales).toContain('const cmdMemoria = async (');
    expect(personales).toContain('const cmdPerfil = async (');
    expect(personales).toContain('const cmdCompra = async (');
  });

  it('los imports dinámicos se rebasaron a daemon/ (../)', () => {
    expect(varios).toContain("await import('../tools/google.js')");
    expect(varios).toContain("await import('../biblioteca.js')");
    expect(varios).not.toContain("await import('./");
    expect(personales).not.toContain("await import('./");
  });

  it('los módulos nuevos exportan sus factories', async () => {
    const v = await import('../src/daemon/comandos-varios.js');
    const p = await import('../src/daemon/comandos-personales.js');
    expect(typeof v.createComandosVarios).toBe('function');
    expect(typeof p.createComandosPersonales).toBe('function');
  });
});
