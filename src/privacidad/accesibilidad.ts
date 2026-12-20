/**
 * Preferencias de accesibilidad del panel: texto grande, contraste alto,
 * menos movimiento y voz como alternativa completa. Son preferencias del
 * dueño guardadas en local (privacidad.json); el CSS se genera desde aquí
 * para que la página de privacidad y cualquier otra superficie compartan
 * los mismos valores, y los pares de color se comprueban con la fórmula
 * WCAG en los tests (texto ≥ 4,5:1, foco ≥ 3:1).
 */

export interface PreferenciasAccesibilidad {
  /** Texto al 125 % y objetivos táctiles de al menos 48 px. */
  textoGrande: boolean;
  /** Paleta de contraste alto (texto ≥ 7:1 sobre el fondo). */
  contrasteAlto: boolean;
  /** Sin animaciones ni transiciones. */
  reducirMovimiento: boolean;
  /** Todo lo del panel se puede pedir y escuchar por voz. */
  vozCompleta: boolean;
}

export const PREFERENCIAS_POR_DEFECTO: PreferenciasAccesibilidad = {
  textoGrande: false,
  contrasteAlto: false,
  reducirMovimiento: false,
  vozCompleta: true,
};

const CLAVES = Object.keys(PREFERENCIAS_POR_DEFECTO) as Array<keyof PreferenciasAccesibilidad>;

/** Normaliza lo que venga de disco o de la API: solo booleanos conocidos. */
export function normalizarPreferencias(input: unknown): PreferenciasAccesibilidad {
  const salida = { ...PREFERENCIAS_POR_DEFECTO };
  if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    for (const clave of CLAVES) {
      if (typeof record[clave] === 'boolean') salida[clave] = record[clave];
    }
  }
  return salida;
}

/** Paletas declaradas: los tests miden su contraste real, no su intención. */
export const PALETAS = {
  normal: {
    fondo: '#050a12',
    texto: '#eaf3fb',
    suave: '#98b4cc',
    acento: '#38f2e6',
    foco: '#38f2e6',
  },
  contrasteAlto: {
    fondo: '#000000',
    texto: '#ffffff',
    suave: '#f2f2f2',
    acento: '#ffd700',
    foco: '#ffd700',
  },
} as const;

function luminancia(hex: string): number {
  const canal = (valor: number): number => {
    const c = valor / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return 0.2126 * canal((n >> 16) & 255) + 0.7152 * canal((n >> 8) & 255) + 0.0722 * canal(n & 255);
}

/** Ratio de contraste WCAG entre dos colores hex (1 a 21). */
export function contrasteRatio(a: string, b: string): number {
  const [claro, oscuro] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
  return ((claro ?? 0) + 0.05) / ((oscuro ?? 0) + 0.05);
}

/**
 * CSS de accesibilidad para una página del panel. Siempre incluye foco
 * visible grueso y respeto a `prefers-reduced-motion`/`prefers-contrast`
 * del sistema, aunque el dueño no haya tocado nada: la preferencia del
 * sistema manda si la suya está apagada.
 */
export function cssAccesibilidad(prefs: PreferenciasAccesibilidad): string {
  const paleta = prefs.contrasteAlto ? PALETAS.contrasteAlto : PALETAS.normal;
  const lineas = [
    ':root {',
    '  color-scheme: dark;',
    `  --fondo: ${paleta.fondo}; --texto: ${paleta.texto}; --suave: ${paleta.suave};`,
    `  --acento: ${paleta.acento}; --foco: ${paleta.foco};`,
    `  font-size: ${prefs.textoGrande ? '125%' : '100%'};`,
    '}',
    'body { background: var(--fondo); color: var(--texto); }',
    ':focus-visible { outline: 3px solid var(--foco); outline-offset: 2px; }',
    `button, a, input, select, summary { min-height: ${prefs.textoGrande ? '48px' : '44px'}; }`,
    '.solo-lector { position: absolute; width: 1px; height: 1px; overflow: hidden;',
    '  clip: rect(0 0 0 0); white-space: nowrap; }',
    '.saltar { position: absolute; left: -9999px; }',
    '.saltar:focus { left: 16px; top: 16px; z-index: 10; background: var(--fondo);',
    '  color: var(--texto); padding: 8px 12px; }',
  ];
  if (prefs.reducirMovimiento) {
    lineas.push('* { animation: none !important; transition: none !important; }');
  }
  lineas.push(
    '@media (prefers-reduced-motion: reduce) {',
    '  * { animation: none !important; transition: none !important; }',
    '}',
  );
  if (!prefs.contrasteAlto) {
    const alto = PALETAS.contrasteAlto;
    lineas.push(
      '@media (prefers-contrast: more) {',
      `  :root { --fondo: ${alto.fondo}; --texto: ${alto.texto}; --suave: ${alto.suave};`,
      `    --acento: ${alto.acento}; --foco: ${alto.foco}; }`,
      '}',
    );
  }
  return lineas.join('\n');
}
