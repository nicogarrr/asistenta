import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guard anti-caducidad de la documentación (auditoría 2026-12-12): el README
 * infravaloraba el producto porque describía como «sin cablear / en PR
 * abierta» piezas que ya estaban en main (ahorro, conexiones, freno de
 * presupuesto, cliente de GerarAI, señuelo). Este test ata las afirmaciones
 * del README al cableado real de src/cli.ts: si una pieza está cableada, el
 * README no puede decir que no lo está, y tiene que nombrar cómo se activa.
 * Además: índice de docs completo, enlaces relativos que resuelven, paridad
 * de secciones EN/ES y cifra de tests honesta con margen.
 */

const root = join(import.meta.dirname, '..');
const leer = (rel: string) => readFileSync(join(root, rel), 'utf8');
// Troceo PR5: el cableado del daemon vive en cli.ts + daemon/*-serve/comandos-locales.
const cli =
  leer('src/cli.ts') +
  leer('src/daemon/thread-tools.ts') +
  leer('src/daemon/comandos-locales.ts') +
  leer('src/daemon/canales-serve.ts') +
  leer('src/daemon/superficie-serve.ts');
const readmes = [
  { fichero: 'README.md', texto: leer('README.md') },
  { fichero: 'README.es.md', texto: leer('README.es.md') },
];

/** Pieza cableada en cli.ts -> frases que el README ya no puede decir y
 *  marcador que sí tiene que aparecer (cómo se activa / dónde vive). */
const CABLEADAS = [
  {
    pieza: 'ahorro',
    enCli: 'AhorroEscaneo',
    caducado:
      /not connected to the daemon|not wired|unwired|sin cablear|sin conectar al daemon|no está conectado al daemon|aún no están conectadas/i,
    debeDecir: 'PA_AHORRO_ESCANEO=1',
  },
  {
    pieza: 'conexiones',
    enCli: 'comandoConexiones',
    caducado:
      /readers and the `\/conexiones` panel are in open PRs|lectores y el panel `\/conexiones` están en PRs abiertas|none of these is merged|ninguna está fusionada/i,
    debeDecir: '/conexiones',
  },
  {
    pieza: 'freno de presupuesto',
    enCli: 'BudgetBrakeStore',
    caducado:
      /budget with a real brake.*not in `main`|presupuesto diario con freno real.*aún no está en `main`/i,
    debeDecir: 'PA_BUDGET_MODO=frenar',
  },
  {
    pieza: 'cliente de GerarAI',
    enCli: 'createGerarAiTool',
    caducado: /there is no GerarAI read client|no hay cliente de lectura de GerarAI/i,
    debeDecir: 'docs/gerarai-cliente.md',
  },
  {
    pieza: 'señuelo',
    enCli: 'arrancaSenuelo',
    caducado: /decoy server.*open PR|servidor señuelo.*pull request abierta/i,
    debeDecir: 'PA_SENUELO=1',
  },
];

describe('README al día con el cableado de cli.ts', () => {
  for (const { pieza, enCli, caducado, debeDecir } of CABLEADAS) {
    it(`${pieza}: cableada en cli.ts y el README no dice lo contrario`, () => {
      // Si algún día se descablea, este expect avisa de revisar la tabla,
      // en vez de dejar que el guard pase en silencio.
      expect(cli, `${pieza} ya no aparece en el cableado del daemon: revisa este guard`).toContain(
        enCli,
      );
      for (const { fichero, texto } of readmes) {
        expect(texto, `${fichero} describe ${pieza} como no cableada`).not.toMatch(caducado);
        expect(texto, `${fichero} no nombra ${debeDecir} (${pieza})`).toContain(debeDecir);
      }
    });
  }

  it('el cuadro de estado lleva fecha de revisión', () => {
    expect(readmes[0]?.texto).toMatch(/Current status \(rechecked \d{1,2} \w{3} \d{4}\)/);
    expect(readmes[1]?.texto).toMatch(/Estado actual \(revisado el \d{1,2} \w{3} \d{4}\)/);
  });

  it('la cifra de archivos de test es honesta (margen del 10 %)', () => {
    const reales = readdirSync(join(root, 'test'), { recursive: true }).filter((f) =>
      String(f).endsWith('.test.ts'),
    ).length;
    for (const { fichero, texto } of readmes) {
      const m = texto.match(/([\d.,]+) (?:test files|archivos de test)/);
      expect(m, `${fichero} no dice cuántos archivos de test hay`).not.toBeNull();
      const dichos = Number((m?.[1] ?? '').replace(/[.,]/g, ''));
      expect(
        Math.abs(dichos - reales) / reales,
        `${fichero} dice ${dichos} y hay ${reales}: actualiza la cifra`,
      ).toBeLessThanOrEqual(0.1);
    }
  });

  it('paridad EN/ES: mismo número de secciones ##', () => {
    const secciones = readmes.map(({ texto }) => texto.match(/^## /gm)?.length ?? 0);
    expect(secciones[0]).toBeGreaterThan(10);
    expect(secciones[1]).toBe(secciones[0]);
  });

  it('licencia MIT coherente: LICENSE, package.json y README', () => {
    expect(leer('LICENSE')).toContain('MIT License');
    expect(JSON.parse(leer('package.json')).license).toBe('MIT');
    for (const { texto } of readmes) expect(texto).toContain('MIT');
  });
});

describe('índice y enlaces de docs', () => {
  it('toda guía de docs/ está en el índice docs/README.md', () => {
    const indice = leer('docs/README.md');
    const enlazadas = new Set([...indice.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)].map((m) => m[1]));
    const guias = readdirSync(join(root, 'docs')).filter(
      (f) => f.endsWith('.md') && f !== 'README.md',
    );
    expect(guias.length).toBeGreaterThan(50);
    expect(
      guias.filter((g) => !enlazadas.has(g)),
      'añade estas guías a docs/README.md',
    ).toEqual([]);
  });

  it('ningún enlace relativo (ni img src) de un .md apunta a un fichero ausente', () => {
    const md: string[] = [];
    const anda = (dir: string) => {
      for (const nombre of readdirSync(dir)) {
        if (
          nombre === '.git' ||
          nombre === '.venv' ||
          nombre === 'node_modules' ||
          nombre === 'vendor'
        )
          continue;
        const p = join(dir, nombre);
        try {
          if (statSync(p).isDirectory()) anda(p);
          else if (nombre.endsWith('.md')) md.push(p);
        } catch {
          // En Windows algunos enlaces del árbol vendor no se pueden recorrer.
        }
      }
    };
    anda(root);
    expect(md.length).toBeGreaterThan(50);
    const rotos: string[] = [];
    for (const fichero of md) {
      const texto = readFileSync(fichero, 'utf8');
      const destinos = [
        ...texto.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g),
        ...texto.matchAll(/<img[^>]+src="([^"]+)"/g),
      ].map((m) => m[1] ?? '');
      for (const destino of destinos) {
        if (/^(https?:|mailto:|#|data:)/.test(destino)) continue;
        const limpio = decodeURIComponent(destino.split('#')[0] ?? '');
        if (!limpio) continue;
        if (!existsSync(join(dirname(fichero), limpio)))
          rotos.push(`${fichero.slice(root.length + 1)} -> ${destino}`);
      }
    }
    expect(rotos, 'enlaces rotos: corrige el destino o retira el enlace').toEqual([]);
  });
});
