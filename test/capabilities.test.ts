import { describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  deferredSpecs,
  desktopOnlyToolNames,
  LOADER_TOOL_NAME,
  machineToolNames,
  threadAllowToolNames,
} from '../src/core/capabilities.js';
import { MACHINE_TOOLS } from '../src/core/tool-registry.js';
import { DEFERRED_DEFAULTS, THREAD_ALLOW_TOOLS } from '../src/core/toolset.js';
import { checkPatch } from '../src/evolve/guard.js';
import { TOOL_ABILITIES } from '../src/funciones.js';
import { DESKTOP_ONLY_TOOLS } from '../src/platform.js';

// Valores exactos que tenían las cuatro listas sueltas antes del catálogo (main 76667ff).
// Si cambias el catálogo a propósito, actualiza esto en la misma PR: es el contrato.
const BEFORE = {
  machine: ['computer', 'shell', 'browser', 'checkout', 'write', 'media'],
  desktop: ['computer', 'windows', 'ocr', 'system', 'shell', 'media', 'tv', 'iphone'],
  threadAllow: [
    'read',
    'list',
    'fetch',
    'resumen_video',
    'resumen_pdf',
    'done',
    'preguntar',
    'memory',
    'reminder',
    'rutina',
    'latido',
    'tareas',
    'aviso_llegada',
    'compra',
    'temas',
    'agenda',
    'cuentas',
    'opengym',
    'book',
    'repartos',
    'objetivo',
    'compromisos',
    'gestion',
    'delegate',
    'equipo',
    'cargar_herramienta',
    'datos_es',
  ],
  // Núcleo siempre cargado (no diferido): read, list, fetch, done, preguntar, memory, reminder, cargar_herramienta (+ web).
  // Todo lo demás se carga bajo demanda para recortar ~85 % los tokens de schemas sin romper caché multi-turno.
  coreEager: [
    'read',
    'list',
    'fetch',
    'done',
    'preguntar',
    'memory',
    'reminder',
    'cargar_herramienta',
  ],
};

describe('catálogo de capacidades (P1)', () => {
  it('cada herramienta aparece una sola vez', () => {
    const names = CAPABILITIES.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('MACHINE_TOOLS sale del catálogo con los mismos nombres que antes', () => {
    expect([...MACHINE_TOOLS].sort()).toEqual([...BEFORE.machine].sort());
    expect(machineToolNames().sort()).toEqual([...BEFORE.machine].sort());
  });

  it('DESKTOP_ONLY_TOOLS sale del catálogo con los mismos nombres que antes', () => {
    expect([...DESKTOP_ONLY_TOOLS].sort()).toEqual([...BEFORE.desktop].sort());
    expect(desktopOnlyToolNames().sort()).toEqual([...BEFORE.desktop].sort());
  });

  it('THREAD_ALLOW_TOOLS conserva nombres y orden', () => {
    expect(THREAD_ALLOW_TOOLS).toEqual(BEFORE.threadAllow);
    expect(threadAllowToolNames()).toEqual(BEFORE.threadAllow);
    expect(THREAD_ALLOW_TOOLS).toContain(LOADER_TOOL_NAME);
  });

  it('DEFERRED_DEFAULTS difiere todas las herramientas de dominio y mantiene patrones clave', () => {
    const eager = CAPABILITIES.filter((c) => !c.deferred).map((c) => c.name);
    expect(eager).toEqual(BEFORE.coreEager);
    expect(Object.keys(DEFERRED_DEFAULTS)).toEqual(Object.keys(deferredSpecs()));
    expect(Object.keys(DEFERRED_DEFAULTS).length).toBeGreaterThanOrEqual(50);
    expect(DEFERRED_DEFAULTS.browser?.pattern.test('mira en booking.com')).toBe(true);
    expect(DEFERRED_DEFAULTS.media?.pattern.test('mándame una nota de voz')).toBe(true);
    expect(DEFERRED_DEFAULTS.delegate?.pattern.test('hazlo en paralelo')).toBe(true);
    expect(DEFERRED_DEFAULTS.browser?.pattern.test('¿qué tengo hoy?')).toBe(false);
    expect(DEFERRED_DEFAULTS.tv?.pattern.test('pon la tele y sube el volumen')).toBe(true);
    expect(DEFERRED_DEFAULTS.correo?.pattern.test('revisa mis correos de hoy')).toBe(true);
    expect(DEFERRED_DEFAULTS.computer?.pattern.test('hola, qué tal')).toBe(false);
  });

  it('iphone_orden se precarga al pedir la acción, no al charlar de ella', () => {
    const p = DEFERRED_DEFAULTS.iphone_orden?.pattern;
    expect(p).toBeDefined();
    for (const frase of [
      'manda un whatsapp a mamá diciendo que llego',
      'ponme una alarma a las siete',
      'pon un temporizador de diez minutos',
      'llama a Ana',
      'abre la app Spotify',
      'enciende la linterna',
      'activa el foco',
      'sube el brillo',
      'hazlo en mi iphone',
      'pon un recordatorio en el iphone para mañana',
    ]) {
      expect(p?.test(frase), frase).toBe(true);
    }
    for (const frase of [
      'mi hermana usa whatsapp todo el día',
      'qué es un temporizador de cocina',
      'la linterna del coche no funciona',
      'hola, qué tal',
    ]) {
      expect(p?.test(frase), frase).toBe(false);
    }
  });

  it('ninguna herramienta que mueve la máquina es libre en los hilos', () => {
    for (const c of CAPABILITIES) {
      if (c.machine) expect(c.threadAllow, c.name).toBeFalsy();
    }
    for (const name of [
      'computer',
      'shell',
      'browser',
      'checkout',
      'write',
      'media',
      'tv',
      'windows',
    ]) {
      expect(THREAD_ALLOW_TOOLS).not.toContain(name);
    }
  });

  it('la auto-mejora no puede volver libre una herramienta desde el catálogo', () => {
    const diff = [
      'diff --git a/src/core/capabilities.ts b/src/core/capabilities.ts',
      '--- a/src/core/capabilities.ts',
      '+++ b/src/core/capabilities.ts',
      "+  { name: 'checkout', machine: true, threadAllow: true },",
    ].join('\n');
    expect(checkPatch(diff).some((v) => v.rule.includes('herramientas libres'))).toBe(true);
  });
});

describe('mercadona (pedido semanal)', () => {
  it('está en el catálogo y en /funciones, sin ser libre en hilos ni de máquina', () => {
    expect(TOOL_ABILITIES.mercadona?.area).toBe('compras');
    expect(THREAD_ALLOW_TOOLS).not.toContain('mercadona');
    expect([...MACHINE_TOOLS]).not.toContain('mercadona');
  });

  it('«actualizarme» está en el catálogo y en lo que sé hacer (no es libre ni de máquina)', () => {
    const c = CAPABILITIES.find((x) => x.name === 'actualizarme');
    expect(c).toBeDefined();
    expect(c?.threadAllow).toBeFalsy();
    expect(c?.machine).toBeFalsy();
    expect(TOOL_ABILITIES.actualizarme?.area).toBe('sistema');
  });
});
