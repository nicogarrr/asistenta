import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  contrasteRatio,
  cssAccesibilidad,
  normalizarPreferencias,
  PALETAS,
  PREFERENCIAS_POR_DEFECTO,
} from '../src/privacidad/accesibilidad.js';
import { ControlDatos } from '../src/privacidad/control-datos.js';
import { renderPaginaPrivacidad } from '../src/privacidad/pagina.js';
import { declaracionSalidas } from '../src/privacidad/salidas.js';
import {
  interpretarComandoPrivacidad,
  resumenInventarioParaVoz,
  resumenSalidasParaVoz,
} from '../src/privacidad/voz.js';

describe('accesibilidad: contraste medido, no prometido', () => {
  it('ambas paletas cumplen AA en texto y foco', () => {
    for (const paleta of [PALETAS.normal, PALETAS.contrasteAlto]) {
      expect(contrasteRatio(paleta.texto, paleta.fondo)).toBeGreaterThanOrEqual(4.5);
      expect(contrasteRatio(paleta.suave, paleta.fondo)).toBeGreaterThanOrEqual(4.5);
      expect(contrasteRatio(paleta.foco, paleta.fondo)).toBeGreaterThanOrEqual(3);
    }
    expect(
      contrasteRatio(PALETAS.contrasteAlto.texto, PALETAS.contrasteAlto.fondo),
    ).toBeGreaterThanOrEqual(7);
    expect(contrasteRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
  });

  it('el CSS trae foco visible, salto, texto grande y menos movimiento', () => {
    const css = cssAccesibilidad({
      textoGrande: true,
      contrasteAlto: true,
      reducirMovimiento: true,
      vozCompleta: true,
    });
    expect(css).toContain(':focus-visible { outline: 3px');
    expect(css).toContain('font-size: 125%');
    expect(css).toContain('min-height: 48px');
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('.saltar:focus');
    const porDefecto = cssAccesibilidad(PREFERENCIAS_POR_DEFECTO);
    expect(porDefecto).toContain('prefers-contrast: more');
    expect(porDefecto).toContain('min-height: 44px');
  });

  it('normalizar preferencias ignora lo que no sea booleano conocido', () => {
    expect(
      normalizarPreferencias({ textoGrande: true, inventado: true, contrasteAlto: 'sí' }),
    ).toEqual({
      ...PREFERENCIAS_POR_DEFECTO,
      textoGrande: true,
    });
    expect(normalizarPreferencias(null)).toEqual(PREFERENCIAS_POR_DEFECTO);
  });
});

describe('página /privacidad operable con teclado y lector de pantalla', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'asistenta-privacidad-pagina-'));
  const control = new ControlDatos(stateDir);
  const html = renderPaginaPrivacidad(
    control.inventario(),
    declaracionSalidas(),
    PREFERENCIAS_POR_DEFECTO,
  );
  rmSync(stateDir, { recursive: true, force: true });

  it('landmarks, salto, idioma y una sola región viva', () => {
    expect(html).toContain('<html lang="es">');
    expect(html).toContain('class="saltar" href="#contenido"');
    expect(html).toContain('<main id="contenido" tabindex="-1">');
    expect(html).toContain('<nav aria-label="Secciones">');
    expect(html.match(/aria-live=/g)).toHaveLength(1);
    expect(html).toContain('role="status" aria-live="polite"');
  });

  it('tabla con caption y encabezados; botones reales etiquetados', () => {
    expect(html).toContain('<caption>');
    expect(html).toContain('<th scope="col">Categoría</th>');
    expect(html).toContain('<th scope="row">Memoria</th>');
    expect(html).toContain('aria-label="Borrar Memoria"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toMatch(/<div[^>]+onclick/);
    // Todo botón es <button type="button">: alcanzable con Tabulador y Enter.
    const botones = html.match(/<button[^>]*>/g) ?? [];
    expect(botones.length).toBeGreaterThan(5);
    for (const boton of botones) expect(boton).toContain('type="button"');
  });

  it('casillas etiquetadas para cada preferencia', () => {
    for (const ajuste of ['textoGrande', 'contrasteAlto', 'reducirMovimiento', 'vozCompleta']) {
      expect(html).toContain(`data-ajuste="${ajuste}"`);
    }
    expect(html).toContain('<legend>');
  });
});

describe('voz como alternativa completa', () => {
  it('interpreta las frases del panel y nada más', () => {
    expect(interpretarComandoPrivacidad('¿Qué sabes de mí?')).toEqual({ tipo: 'inventario' });
    expect(interpretarComandoPrivacidad('pausa el aprendizaje')).toEqual({
      tipo: 'pausar-aprendizaje',
      pausar: true,
    });
    expect(interpretarComandoPrivacidad('reanuda el aprendizaje')).toEqual({
      tipo: 'pausar-aprendizaje',
      pausar: false,
    });
    expect(interpretarComandoPrivacidad('exporta mis datos')).toEqual({
      tipo: 'exportar',
      alcance: 'todo',
    });
    expect(interpretarComandoPrivacidad('borra la memoria')).toEqual({
      tipo: 'pedir-borrado',
      alcance: 'memoria',
    });
    expect(interpretarComandoPrivacidad('pon el texto grande')).toEqual({
      tipo: 'accesibilidad',
      ajuste: 'textoGrande',
      valor: true,
    });
    expect(interpretarComandoPrivacidad('qué sale a proveedores')).toEqual({ tipo: 'salidas' });
    expect(interpretarComandoPrivacidad('pon música')).toBeNull();
  });

  it('los resúmenes para voz son frases llanas sin tablas', () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'asistenta-privacidad-voz-'));
    try {
      const control = new ControlDatos(stateDir);
      const resumen = resumenInventarioParaVoz(control.inventario());
      expect(resumen).toContain('Todo vive en esta máquina');
      expect(resumen).not.toContain('|');
      expect(resumenSalidasParaVoz(declaracionSalidas())).toContain('Nunca salen');
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
