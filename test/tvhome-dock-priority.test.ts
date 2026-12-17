/**
 * DOCK_PRIORITY (los primeros tiles del dock del Home de Nico) tiene que usar
 * ids del catalogo APPS: un id que no existe no falla, pero silenciosamente NO
 * prioriza (bug real 2026-11-02: «com.nuvio.tv»/«com.movistarplus.es.iptv»
 * ya no eran los ids instalados y el foco inicial caia en otro tile).
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  APPS,
  DOCK_PRIORITY,
  dockIndex,
  dockInventory,
  dockWindow,
  HOMEBREW_ID,
  libraryApps,
  sortDockByPriority,
  type AppItem as Tile,
  visibleDock,
} from '../tools/tv-home/src/lib/apps.js';

const CATALOGO: Tile[] = Object.values(APPS).flat();

describe('dock del Home de Nico', () => {
  it('cada id prioritario existe en el catalogo', () => {
    const ids = new Set(CATALOGO.map((a: Tile) => a.id));
    for (const id of DOCK_PRIORITY) {
      expect(ids.has(id), `${id} no esta en el catalogo APPS`).toBe(true);
    }
  });

  it('sin orden guardado el dock empieza por Nuvio, Netflix y Movistar Plus+', () => {
    const sorted = sortDockByPriority(CATALOGO);
    expect(sorted.slice(0, 3).map((a: Tile) => a.id)).toEqual([
      'space.nuvio.webos',
      'netflix',
      'com.telefonica.app.nux',
    ]);
  });

  it('el resto conserva su orden relativo (sort estable)', () => {
    const sorted = sortDockByPriority(CATALOGO);
    const resto = sorted.filter((a: Tile) => !DOCK_PRIORITY.includes(a.id));
    const esperado = CATALOGO.filter((a: Tile) => !DOCK_PRIORITY.includes(a.id));
    expect(resto.map((a: Tile) => a.id)).toEqual(esperado.map((a: Tile) => a.id));
  });
});

describe('Home con mando y cambios del catálogo', () => {
  it('solo el ID oficial activa Nuvio y cada acceso aparece una vez', () => {
    const copia = { id: 'preview', title: 'Nuvio TV' };
    const oficial = { id: 'space.nuvio.webos' };
    const demo = { id: 'otros', title: 'Otros' };
    expect(dockInventory([copia])).toEqual({ installed: new Map(), extra: [] });
    const result = dockInventory([null, {}, oficial, oficial, copia, demo, demo]);
    expect([...result.installed.keys()]).toEqual([oficial.id, demo.id]);
    expect(result.extra).toEqual([{ ...demo, color: '#8ea2ff' }]);
    expect(() => dockInventory(null)).toThrow('Inventario');
  });

  it('Homebrew se muestra por id real, no por el nombre, sin saltarse un orden manual', () => {
    const { installed, extra } = dockInventory([
      { id: 'preview', title: 'Homebrew Channel' },
      { id: HOMEBREW_ID, title: 'HBC' },
      { id: HOMEBREW_ID },
      { id: 'com.limelight.webos' },
      { id: 'com.aurora.gamestream' },
      { id: 'otra.app', title: 'Otra' },
      { id: 'oculta', title: 'Oculta', visible: false },
      { id: 'internal.settings', title: 'Ajustes' },
    ]);
    const apps = [...CATALOGO, ...extra];
    const hidden = new Set<string>();
    const dock = visibleDock(apps, hidden);
    expect(dock[3]?.id).toBe(HOMEBREW_ID);
    expect(extra.map((a) => a.id)).toEqual(['otra.app']);
    expect(libraryApps(dock, installed, hidden).map((a) => a.title)).toEqual([
      'Homebrew Channel',
      'Moonlight TV',
      'Aurora',
      'Otra',
    ]);
    const manual = visibleDock(apps, hidden, true);
    expect(dockIndex(manual, HOMEBREW_ID)).toBeGreaterThan(
      dockIndex(manual, 'com.limelight.webos'),
    );
    hidden.add(HOMEBREW_ID);
    hidden.add('com.limelight.webos');
    expect(libraryApps(visibleDock(apps, hidden), installed, hidden)).toEqual(extra);
  });

  it('tras ocultar una app, OK sigue sobre Ajustes y no salta a una aplicación distinta', () => {
    const apps = [...CATALOGO, { id: 'demo', title: 'Prueba', color: '#888' }];
    const before = visibleDock(apps, new Set());
    const after = visibleDock(apps, new Set(['com.limelight.webos']));
    const id = 'internal.settings';
    expect(after[dockIndex(before, id)]?.id).toBe('demo');
    expect(after[dockIndex(after, id)]?.id).toBe(id);
    expect(dockIndex(after, 'desinstalada')).toBe(0);
  });

  it('Ajustes sigue accesible hasta si la copia guardada oculta todas las apps', () => {
    const visible = visibleDock(CATALOGO, new Set(CATALOGO.map((a) => a.id)));
    expect(visible.map((a) => a.id)).toEqual(['internal.settings']);
  });

  it('monta solo una ventana con margen y el foco a la vista de principio a fin', () => {
    for (const count of [1, 3, 5, 6, 208]) {
      for (let i = 0; i < count; i++) {
        const { start, end, first, visible } = dockWindow(count, i);
        expect(start).toBeGreaterThanOrEqual(0);
        expect(start).toBeLessThanOrEqual(first);
        expect(first).toBeLessThanOrEqual(i);
        expect(first + visible).toBeGreaterThan(i);
        expect(first + visible).toBeLessThanOrEqual(end);
        expect(end).toBeLessThanOrEqual(count);
        expect(end - start).toBeLessThanOrEqual(11);
      }
    }
  });

  it('no pide iconos ausentes del paquete y respeta los dos tamaños del manifiesto webOS', () => {
    const root = new URL('../tools/tv-home/public/', import.meta.url);
    for (const app of CATALOGO) {
      if (app.icon) expect(existsSync(new URL(app.icon, root)), app.icon).toBe(true);
    }
    const manifest = JSON.parse(readFileSync(new URL('appinfo.json', root), 'utf8'));
    for (const [file, side] of [
      [manifest.icon, 80],
      [manifest.largeIcon, 130],
    ] as const) {
      const png = readFileSync(new URL(file, root));
      expect(png.toString('ascii', 1, 4)).toBe('PNG');
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([side, side]);
    }
  });
});
