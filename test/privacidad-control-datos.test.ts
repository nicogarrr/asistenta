import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CATEGORIAS, esRutaSegura } from '../src/privacidad/categorias.js';
import {
  aprendizajePausadoEn,
  ControlDatos,
  PALABRA_BORRADO,
} from '../src/privacidad/control-datos.js';
import { declaracionSalidas } from '../src/privacidad/salidas.js';

describe('control de datos personales', () => {
  let stateDir: string;
  let control: ControlDatos;

  beforeEach(() => {
    stateDir = mkdtempSync(join(tmpdir(), 'asistenta-privacidad-'));
    mkdirSync(join(stateDir, 'memoria'), { recursive: true });
    writeFileSync(join(stateDir, 'memoria', 'perfil.md'), 'Le gusta el café.\n');
    writeFileSync(join(stateDir, 'tareas.json'), '{"tareas":[]}');
    writeFileSync(join(stateDir, 'panel-token'), 'token-secreto-de-prueba');
    control = new ControlDatos(stateDir);
  });

  afterEach(() => {
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('el registro declara origen y salidas, y las rutas son seguras', () => {
    for (const categoria of CATEGORIAS) {
      expect(categoria.origen.length, categoria.id).toBeGreaterThan(10);
      expect(categoria.notaBorrado.length, categoria.id).toBeGreaterThan(10);
      for (const ruta of categoria.rutas) expect(esRutaSegura(ruta), ruta).toBe(true);
    }
    expect(esRutaSegura('../fuera')).toBe(false);
    expect(esRutaSegura('/etc/passwd')).toBe(false);
    const secreto = CATEGORIAS.find((c) => c.sensibilidad === 'secreto');
    expect(secreto?.exportable).toBe(false);
    expect(secreto?.borrable).toBe(false);
  });

  it('inventario: qué sabe, de dónde, cuánto ocupa y qué sale', () => {
    const inventario = control.inventario();
    expect(inventario.localPorDefecto).toBe(true);
    const memoria = inventario.categorias.find((c) => c.id === 'memoria');
    expect(memoria?.existe).toBe(true);
    expect(memoria?.ficheros).toBe(1);
    expect(memoria?.bytes).toBeGreaterThan(0);
    expect(memoria?.origen).toContain('contaste');
    expect(memoria?.salidas.length).toBeGreaterThan(0);
    const tareas = inventario.categorias.find((c) => c.id === 'tareas');
    expect(tareas?.salidas).toEqual([]);
    expect(inventario.totales.ficheros).toBeGreaterThanOrEqual(3);
  });

  it('exportar todo nunca incluye credenciales y declara lo omitido', () => {
    const exportacion = control.exportar('todo');
    expect(exportacion.contenido).toContain('Le gusta el café.');
    expect(exportacion.contenido).not.toContain('token-secreto-de-prueba');
    expect(exportacion.omitidos.map((o) => o.ruta)).toContain('credenciales');
    expect(exportacion.nombreFichero).toMatch(/^asistenta-datos-todo-\d{4}-\d{2}-\d{2}\.json$/);
  });

  it('exportar una categoría secreta se rechaza; una normal, solo esa', () => {
    expect(() => control.exportar('credenciales')).toThrow(/no se exporta/);
    const solo = control.exportar('tareas');
    expect(solo.contenido).toContain('tareas.json');
    expect(solo.contenido).not.toContain('perfil.md');
    expect(() => control.exportar('inventada')).toThrow(/desconocida/);
  });

  it('borrar exige token vivo y la palabra exacta, y el token es de un uso', () => {
    const { token, frase } = control.pedirConfirmacionBorrado('memoria');
    expect(frase).toContain(PALABRA_BORRADO);
    const mal = control.ejecutarBorrado(token, 'borrar');
    expect(mal.ok).toBe(false);
    expect(existsSync(join(stateDir, 'memoria', 'perfil.md'))).toBe(true);
    // El token ya se consumió aunque la palabra fallara.
    const reuso = control.ejecutarBorrado(token, PALABRA_BORRADO);
    expect(reuso.ok).toBe(false);
    const bueno = control.pedirConfirmacionBorrado('memoria');
    const hecho = control.ejecutarBorrado(bueno.token, PALABRA_BORRADO);
    expect(hecho.ok).toBe(true);
    expect(existsSync(join(stateDir, 'memoria'))).toBe(false);
    expect(existsSync(join(stateDir, 'tareas.json'))).toBe(true);
  });

  it('borrar todo deja credenciales y ajustes, y lo declara', () => {
    control.pausarAprendizaje(true);
    const { token } = control.pedirConfirmacionBorrado('todo');
    const hecho = control.ejecutarBorrado(token, PALABRA_BORRADO);
    expect(hecho.ok).toBe(true);
    expect(hecho.excluidas).toContain('credenciales');
    expect(hecho.excluidas).toContain('ajustes');
    expect(existsSync(join(stateDir, 'panel-token'))).toBe(true);
    expect(existsSync(join(stateDir, 'tareas.json'))).toBe(false);
    expect(control.aprendizajePausado()).toBe(true);
  });

  it('la confirmación caduca y una categoría no borrable se rechaza al pedirla', () => {
    let ahora = 1_000_000;
    const conReloj = new ControlDatos(stateDir, { now: () => ahora });
    const { token } = conReloj.pedirConfirmacionBorrado('tareas');
    ahora += 121_000;
    expect(conReloj.ejecutarBorrado(token, PALABRA_BORRADO).ok).toBe(false);
    expect(existsSync(join(stateDir, 'tareas.json'))).toBe(true);
    expect(() => control.pedirConfirmacionBorrado('credenciales')).toThrow(/no se borra/);
  });

  it('pausar el aprendizaje persiste y se lee sin instanciar el panel', () => {
    expect(aprendizajePausadoEn(stateDir)).toBe(false);
    control.pausarAprendizaje(true);
    expect(aprendizajePausadoEn(stateDir)).toBe(true);
    expect(new ControlDatos(stateDir).aprendizajePausado()).toBe(true);
    control.pausarAprendizaje(false);
    expect(aprendizajePausadoEn(stateDir)).toBe(false);
  });

  it('ajustes ilegibles pausan el aprendizaje en vez de reanudarlo en silencio', () => {
    writeFileSync(join(stateDir, 'privacidad.json'), '{roto');
    expect(aprendizajePausadoEn(stateDir)).toBe(true);
  });

  it('declaración de salidas: local por defecto y nunca-sale explícito', () => {
    const salidas = declaracionSalidas({ proveedorModelo: 'opencode' });
    expect(salidas.localPorDefecto).toBe(true);
    expect(salidas.porDefecto.some((s) => s.destino.includes('opencode'))).toBe(true);
    expect(salidas.soloSiLoEnciendes.some((s) => s.categoria === 'conexiones')).toBe(true);
    expect(salidas.nuncaSalen).toContain('aprendizaje');
    expect(salidas.nuncaSeExporta).toContain('credenciales');
  });
});
