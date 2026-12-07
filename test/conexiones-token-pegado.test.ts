import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  avisoTokenPegado,
  detectarTokenPegado,
  manejarTokenPegado,
  type TipoToken,
} from '../src/conexiones/token-pegado.js';
import { log } from '../src/log.js';

const GH_PAT = `github_pat_${'A1b2C3d4E5'.repeat(3)}`;
const GH_CLASSIC = `ghp_${'a1B2c3D4e5'.repeat(3)}`;
const GOOGLE = `ya29.${'a0Af_b-c1'.repeat(4)}`;
const GOOGLE_REFRESH = `1//${'0gAbC-d_eF'.repeat(4)}`;
const AIZA = `AIza${'a'.repeat(35)}`;
const SK = `sk-${'ab12'.repeat(6)}`;
const SLACK = 'xoxb-1234567890-abcdef';
const AWS = `AKIA${'A'.repeat(16)}`;
const CLAVE_PRIVADA = '-----BEGIN OPENSSH PRIVATE KEY-----\nabc';

const CASOS: Array<[string, string, TipoToken]> = [
  ['github_pat', GH_PAT, 'GitHub'],
  ['ghp_', GH_CLASSIC, 'GitHub'],
  ['ghs_', `ghs_${'x'.repeat(30)}`, 'GitHub'],
  ['ya29', GOOGLE, 'Google'],
  ['refresh 1//', GOOGLE_REFRESH, 'Google'],
  ['AIza', AIZA, 'Google'],
  ['sk-', SK, 'otro'],
  ['slack', SLACK, 'otro'],
  ['aws', AWS, 'otro'],
  ['clave privada', CLAVE_PRIVADA, 'otro'],
];

describe('detectarTokenPegado', () => {
  for (const [nombre, token, tipo] of CASOS) {
    it(`${nombre}: suelto, con texto delante y detrás, y en varias líneas`, () => {
      expect(detectarTokenPegado(token)).toBe(tipo);
      expect(detectarTokenPegado(`toma: ${token} gracias`)).toBe(tipo);
      expect(detectarTokenPegado(`hola\n\n${token}\nfin`)).toBe(tipo);
    });
  }

  it('no salta con texto normal, ids o prefijos cortos', () => {
    for (const ok of [
      'hola, ¿qué PR hay abiertas en nicogarrr/asistenta?',
      'mi usuario es ghp_corto',
      'github_pat_corto',
      'ya29.corto',
      'el sk-8 de la lista',
      'task-id-abcdefghijklmnopqrstuvwxyz',
      'AIza demasiado corto',
      'https://github.com/nicogarrr/asistenta/pull/123',
      'resumen de 2026-12-08 10:00',
      '',
    ])
      expect(detectarTokenPegado(ok), ok).toBeNull();
  });

  it('una palabra pegada a letras antes del prefijo no cuenta (no es el inicio de un token)', () => {
    expect(detectarTokenPegado(`xghp_${'a'.repeat(30)}`)).toBeNull();
    expect(detectarTokenPegado(`x${AIZA}`)).toBeNull();
  });

  it('límites de longitud y variantes (cada una en su borde)', () => {
    expect(detectarTokenPegado(`github_pat_${'a'.repeat(20)}`)).toBe('GitHub');
    expect(detectarTokenPegado(`github_pat_${'a'.repeat(19)}`)).toBeNull();
    expect(detectarTokenPegado(`AIza${'a'.repeat(35)}`)).toBe('Google');
    expect(detectarTokenPegado(`AIza${'a'.repeat(34)}`)).toBeNull();
    expect(detectarTokenPegado(`pk-${'a'.repeat(16)}`)).toBe('otro');
    expect(detectarTokenPegado(`rk-${'a'.repeat(16)}`)).toBe('otro');
    expect(detectarTokenPegado(`sk-${'a'.repeat(15)}`)).toBeNull();
    for (const v of ['b', 'a', 'p', 'r', 's'])
      expect(detectarTokenPegado(`xox${v}-1234567890`), v).toBe('otro');
    expect(detectarTokenPegado('xoxb-123456789')).toBeNull();
    for (const v of ['p', 'o', 'u', 's', 'r'])
      expect(detectarTokenPegado(`gh${v}_${'a'.repeat(20)}`), v).toBe('GitHub');
    expect(detectarTokenPegado(`gho_${'a'.repeat(19)}`)).toBeNull();
    expect(detectarTokenPegado(`ya29.${'a'.repeat(20)}`)).toBe('Google');
    expect(detectarTokenPegado(`ya29.${'a'.repeat(19)}`)).toBeNull();
    expect(detectarTokenPegado(`1//${'a'.repeat(30)}`)).toBe('Google');
    expect(detectarTokenPegado(`1//${'a'.repeat(29)}`)).toBeNull();
    expect(detectarTokenPegado(`AKIA${'A'.repeat(16)}`)).toBe('otro');
    expect(detectarTokenPegado(`AKIA${'A'.repeat(15)}`)).toBeNull();
    expect(detectarTokenPegado('-----BEGIN PRIVATE KEY-----')).toBe('otro');
    expect(detectarTokenPegado('-----BEGIN RSA PRIVATE KEY-----')).toBe('otro');
    expect(detectarTokenPegado(`x_github_pat_${'a'.repeat(30)}`)).toBeNull();
    expect(detectarTokenPegado(`xgithub_pat_${'a'.repeat(30)}`)).toBeNull();
  });

  it('un token a mitad del tope (carácter ~19 500) todavía se detecta', () => {
    expect(detectarTokenPegado(`${'a '.repeat(9_750)} ${GH_PAT}`)).toBe('GitHub');
  });

  it('solo mira los primeros 20 000 caracteres (y no tarda con textos enormes)', () => {
    const largo = `${'a '.repeat(10_001)}${GH_PAT}`;
    expect(detectarTokenPegado(largo)).toBeNull();
    expect(detectarTokenPegado(`${'a '.repeat(9_000)}${GH_PAT}`)).toBe('GitHub');
    const t0 = Date.now();
    detectarTokenPegado('a'.repeat(200_000));
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe('avisoTokenPegado', () => {
  it('texto fijo por tipo, nunca repite el token y manda a la terminal', () => {
    for (const [, token, tipo] of CASOS) {
      const a = avisoTokenPegado(tipo);
      expect(a).not.toContain(token);
      expect(a).toContain('pa conexiones conectar github');
      expect(a).toContain('dalo por filtrado');
    }
    expect(avisoTokenPegado('GitHub')).toContain('Personal access tokens');
    expect(avisoTokenPegado('Google')).toContain('Accesos de terceros');
    expect(avisoTokenPegado('otro')).toContain('una clave o un token');
    expect(avisoTokenPegado('GitHub')).toContain('un token de GitHub');
  });
});

describe('manejarTokenPegado', () => {
  function espias(o: { borraFalla?: boolean; avisaFalla?: boolean } = {}) {
    const borrar = vi.fn(async () => {
      if (o.borraFalla) throw new Error(`fallo ${GH_PAT}`);
    });
    const avisar = vi.fn(async (_t: string) => {
      if (o.avisaFalla) throw new Error(`fallo ${GH_PAT}`);
    });
    return { borrar, avisar };
  }

  it('sin token: devuelve false y no toca nada', async () => {
    const e = espias();
    expect(await manejarTokenPegado({ texto: 'hola', ...e })).toBe(false);
    expect(e.borrar).not.toHaveBeenCalled();
    expect(e.avisar).not.toHaveBeenCalled();
  });

  it('con token: borra, avisa UNA vez con texto fijo (sin el token) y devuelve true', async () => {
    const e = espias();
    expect(await manejarTokenPegado({ texto: `mira ${GH_PAT}`, ...e })).toBe(true);
    expect(e.borrar).toHaveBeenCalledTimes(1);
    expect(e.avisar).toHaveBeenCalledTimes(1);
    const dicho = e.avisar.mock.calls[0]?.[0] ?? '';
    expect(dicho).toBe(avisoTokenPegado('GitHub'));
    expect(dicho).not.toContain('github_pat');
  });

  it('borra ANTES de avisar', async () => {
    const orden: string[] = [];
    await manejarTokenPegado({
      texto: GOOGLE,
      borrar: async () => void orden.push('borrar'),
      avisar: async () => void orden.push('avisar'),
    });
    expect(orden).toEqual(['borrar', 'avisar']);
  });

  it('si no se puede borrar o avisar: sigue devolviendo true y el log no lleva el mensaje ni el token', async () => {
    const aviso = vi.spyOn(log, 'warn');
    try {
      for (const o of [
        { borraFalla: true },
        { avisaFalla: true },
        { borraFalla: true, avisaFalla: true },
      ]) {
        const e = espias(o);
        expect(await manejarTokenPegado({ texto: `x ${GH_PAT} y`, ...e })).toBe(true);
        expect(e.avisar).toHaveBeenCalledTimes(1);
      }
      const volcado = JSON.stringify(aviso.mock.calls);
      expect(volcado).not.toContain('github_pat');
      expect(volcado).not.toContain(GH_PAT);
      expect(aviso).toHaveBeenCalled();
      expect(JSON.stringify(aviso.mock.calls.at(-1))).toContain('GitHub');
    } finally {
      aviso.mockRestore();
    }
  });
});

describe('cableado en onMessage (guarda textual)', () => {
  it('el corte va justo tras comprobar autorización y antes de beginInbound, la mención y los atajos', () => {
    const cli = readFileSync(join(import.meta.dirname, '..', 'src', 'cli.ts'), 'utf8');
    const ini = cli.indexOf('onMessage: async (inbound) => {');
    const corte = cli.indexOf('manejarTokenPegado({', ini);
    expect(ini).toBeGreaterThan(-1);
    expect(corte).toBeGreaterThan(ini);
    expect(cli.slice(ini, corte)).toContain('if (!inbound.authorised) return;');
    expect(cli.slice(ini, corte).length).toBeLessThan(600);
    expect(cli.indexOf('sinMencionDelBot(inbound.text)', ini)).toBeGreaterThan(corte);
    expect(cli.indexOf('beginInbound(inbound', ini)).toBeGreaterThan(corte);
    const bloque = cli.slice(corte, cli.indexOf('\n        return;', corte) + 20);
    expect(bloque).toContain("inbound.channel === 'telegram' && inbound.messageId");
    expect(bloque).toContain('telegram.deleteMessage(inbound.chatId, inbound.messageId)');
    expect(bloque).toContain('texto: inbound.text');
    expect(bloque).toMatch(/\)\s*return;/);
  });
});
