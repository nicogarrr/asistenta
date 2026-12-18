import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  contrasteRatio,
  PALETAS,
  PREFERENCIAS_POR_DEFECTO,
} from '../src/privacidad/accesibilidad.js';
import { ControlDatos } from '../src/privacidad/control-datos.js';
import { renderPaginaPrivacidad } from '../src/privacidad/pagina.js';
import { declaracionSalidas } from '../src/privacidad/salidas.js';

function renderConPrefs(
  overrides: Partial<typeof PREFERENCIAS_POR_DEFECTO> = {},
): string {
  const stateDir = mkdtempSync(join(tmpdir(), 'asistenta-privacidad-stark-'));
  try {
    const control = new ControlDatos(stateDir);
    return renderPaginaPrivacidad(control.inventario(), declaracionSalidas(), {
      ...PREFERENCIAS_POR_DEFECTO,
      ...overrides,
    });
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
}

describe('privacidad UI Stark: paleta, contraste y layout glassmorphic', () => {
  it('PALETAS.normal usa obsidiana/cian Stark con contraste WCAG AAA/AA', () => {
    expect(PALETAS.normal).toEqual({
      fondo: '#050a12',
      texto: '#eaf3fb',
      suave: '#98b4cc',
      acento: '#38f2e6',
      foco: '#38f2e6',
    });
    expect(contrasteRatio(PALETAS.normal.texto, PALETAS.normal.fondo)).toBeGreaterThanOrEqual(7);
    expect(contrasteRatio(PALETAS.normal.suave, PALETAS.normal.fondo)).toBeGreaterThanOrEqual(4.5);
    expect(contrasteRatio(PALETAS.normal.acento, PALETAS.normal.fondo)).toBeGreaterThanOrEqual(3);
    expect(contrasteRatio(PALETAS.normal.foco, PALETAS.normal.fondo)).toBeGreaterThanOrEqual(3);
  });

  it('envuelve la tabla en .tabla-wrap desplazable y usa variables glassmorphic', () => {
    const html = renderConPrefs();
    expect(html).toContain('--panel: #0b1522;');
    expect(html).toContain('--borde: rgba(130, 195, 235, 0.22);');
    expect(html).toMatch(/\.tabla-wrap\s*\{[^}]*overflow-x:\s*auto/s);
    expect(html).toContain('-webkit-overflow-scrolling: touch;');
    expect(html).toMatch(/<div class="tabla-wrap">\s*<table>[\s\S]*?<\/table>\s*<\/div>/);
    expect(html).toContain('href="/">Volver al panel</a>');
    expect(html).toContain('href="/voz">Hablar por voz</a>');
  });

  it('mantiene #campo-token a 16px y ningún font-size en px por debajo de 13px', () => {
    const html = renderConPrefs();
    expect(html).toMatch(/#campo-token\s*\{[^}]*font-size:\s*16px;/s);
    const tamanoPx = [...html.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)].map((m) =>
      Number(m[1]),
    );
    expect(tamanoPx.length).toBeGreaterThan(0);
    for (const px of tamanoPx) {
      expect(px).toBeGreaterThanOrEqual(13);
    }
  });

  it('garantiza una sola región aria-live, cero innerHTML y cero URLs externas', () => {
    const html = renderConPrefs();
    expect(html.match(/aria-live=/g)).toHaveLength(1);
    expect(html).not.toContain('innerHTML');
    expect(html).not.toMatch(/https?:\/\//i);
  });

  it('soporta prefers-contrast: more y modo contrasteAlto explícito', () => {
    const normal = renderConPrefs({ contrasteAlto: false });
    expect(normal).toContain('@media (prefers-contrast: more)');
    expect(normal).toContain('background-image: none;');

    const alto = renderConPrefs({ contrasteAlto: true });
    expect(alto).toContain('--fondo: #000000; --texto: #ffffff;');
    expect(alto).toContain('--panel: #000000; --panel-2: #000000; --borde: #ffffff;');
    expect(alto).toContain('backdrop-filter: none;');
  });
});
