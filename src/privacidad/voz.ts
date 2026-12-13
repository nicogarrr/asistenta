/**
 * Voz como alternativa completa al panel de privacidad: todo lo que se
 * puede tocar con teclado o ratón se puede pedir hablando o escribiendo
 * una frase, y la respuesta es texto llano listo para leer en voz alta.
 * El borrado por voz sigue siendo en dos pasos con la palabra exacta.
 */
import { CATEGORIAS } from './categorias.js';
import type { Inventario } from './control-datos.js';
import type { DeclaracionSalidas } from './salidas.js';

export type AccionPrivacidad =
  | { tipo: 'inventario' }
  | { tipo: 'salidas' }
  | { tipo: 'exportar'; alcance: string }
  | { tipo: 'pedir-borrado'; alcance: string }
  | { tipo: 'pausar-aprendizaje'; pausar: boolean }
  | {
      tipo: 'accesibilidad';
      ajuste: 'textoGrande' | 'contrasteAlto' | 'reducirMovimiento';
      valor: boolean;
    };

function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[¿?¡!.,;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function alcanceEn(texto: string): string {
  if (/\b(todo|todas|todos)\b/.test(texto)) return 'todo';
  for (const categoria of CATEGORIAS) {
    const nombre = normalizar(categoria.nombre);
    if (texto.includes(categoria.id) || texto.includes(nombre.split(' ')[0] ?? '')) {
      return categoria.id;
    }
  }
  return 'todo';
}

/** Interpreta una frase de privacidad; null = no es para este panel. */
export function interpretarComandoPrivacidad(textoCrudo: string): AccionPrivacidad | null {
  const texto = normalizar(textoCrudo);
  if (!texto) return null;
  if (/(pausa|para|deten|deja de aprender)/.test(texto) && texto.includes('aprend')) {
    return { tipo: 'pausar-aprendizaje', pausar: true };
  }
  if (/(reanuda|reactiva|vuelve a aprender|sigue aprendiendo)/.test(texto)) {
    return { tipo: 'pausar-aprendizaje', pausar: false };
  }
  if (texto.includes('texto grande') || texto.includes('letra grande')) {
    return {
      tipo: 'accesibilidad',
      ajuste: 'textoGrande',
      valor: !/(quita|apaga|normal)/.test(texto),
    };
  }
  if (texto.includes('contraste')) {
    return {
      tipo: 'accesibilidad',
      ajuste: 'contrasteAlto',
      valor: !/(quita|apaga|normal)/.test(texto),
    };
  }
  if (texto.includes('movimiento') || texto.includes('animaciones')) {
    return {
      tipo: 'accesibilidad',
      ajuste: 'reducirMovimiento',
      valor: !/(activa|permite|con animaciones)/.test(texto),
    };
  }
  if (/(exporta|descarga|dame una copia de mis datos)/.test(texto)) {
    return { tipo: 'exportar', alcance: alcanceEn(texto) };
  }
  if (
    /(borra|elimina|olvida)/.test(texto) &&
    /(datos|memoria|conversaciones|todo|aprendizaje|tareas|objetivos|auditoria|creados|conexiones|copias)/.test(
      texto,
    )
  ) {
    return { tipo: 'pedir-borrado', alcance: alcanceEn(texto) };
  }
  if (/(que sale|a quien|proveedores|sale de mi|sale a)/.test(texto)) return { tipo: 'salidas' };
  if (/(que sabes de mi|que datos|mis datos|que guardas|privacidad)/.test(texto)) {
    return { tipo: 'inventario' };
  }
  return null;
}

function tamanoLegible(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kilobytes`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} megabytes`;
}

/** Resumen del inventario para leer en voz alta, sin tablas ni cifras crudas. */
export function resumenInventarioParaVoz(inventario: Inventario): string {
  const conDatos = inventario.categorias.filter((c) => c.existe);
  const partes = conDatos.map(
    (c) =>
      `${c.nombre}: ${c.ficheros} fichero${c.ficheros === 1 ? '' : 's'}, ${tamanoLegible(c.bytes)}.`,
  );
  const pausa = inventario.aprendizajePausado
    ? 'El aprendizaje está en pausa.'
    : 'El aprendizaje está activo; puedes decir «pausa el aprendizaje».';
  return [
    'Todo vive en esta máquina, salvo las salidas declaradas.',
    ...partes,
    pausa,
    'Puedes pedirme exportar tus datos, borrar una categoría o saber qué sale a proveedores.',
  ].join(' ');
}

export function resumenSalidasParaVoz(salidas: DeclaracionSalidas): string {
  const destinos = [...new Set(salidas.porDefecto.map((s) => s.destino))];
  return [
    salidas.resumen,
    `Por defecto sale algo hacia: ${destinos.join('; ')}.`,
    `Nunca salen de esta máquina: ${salidas.nuncaSalen.join(', ')}.`,
  ].join(' ');
}
