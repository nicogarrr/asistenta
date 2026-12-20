import { describe, expect, it } from 'vitest';
import {
  agruparSuperficie,
  perfilProducto,
  productoCommand,
  renderSuperficie,
  resumenSuperficie,
  SUPERFICIE_PRODUCTO,
  superficieJson,
} from '../src/producto/superficie.js';

describe('superficie de producto', () => {
  it('tiene una clasificación completa, sin ids duplicados y con las tres capas', () => {
    const ids = SUPERFICIE_PRODUCTO.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    const grupos = agruparSuperficie();
    expect(grupos.esencial.length).toBeGreaterThanOrEqual(8);
    expect(grupos.complemento.length).toBeGreaterThanOrEqual(10);
    expect(grupos.experimental.length).toBeGreaterThanOrEqual(8);
    expect(resumenSuperficie().total).toBe(SUPERFICIE_PRODUCTO.length);
    for (const id of [
      'telegram',
      'panel',
      'modelo',
      'memoria',
      'recordatorios',
      'web',
      'pc',
      'copias',
    ]) {
      expect(
        grupos.esencial.some((f) => f.id === id),
        id,
      ).toBe(true);
    }
  });

  it('el perfil por defecto es esencial y solo avanzado cambia de perfil', () => {
    expect(perfilProducto({})).toBe('esencial');
    expect(perfilProducto({ PA_PRODUCT_PROFILE: ' Avanzado ' })).toBe('avanzado');
    expect(perfilProducto({ PA_PRODUCT_PROFILE: 'otra-cosa' })).toBe('esencial');
  });

  it('la salida de texto agrupa las capas y no expone secretos', () => {
    const texto = renderSuperficie({
      PA_PRODUCT_PROFILE: 'avanzado',
      PA_WEB_TOKEN: 'secreto-que-no-sale',
    });
    expect(texto).toContain('Perfil actual: avanzado');
    expect(texto).toContain('ESENCIAL');
    expect(texto).toContain('COMPLEMENTOS');
    expect(texto).toContain('EXPERIMENTAL');
    expect(texto).toContain('Telegram');
    expect(texto).toContain('Orbit');
    expect(texto).not.toContain('secreto-que-no-sale');
  });

  it('pa producto --json devuelve la superficie estructurada y rechaza opciones raras', () => {
    const salida: string[] = [];
    expect(
      productoCommand(['--json'], {
        env: { PA_PRODUCT_PROFILE: 'esencial' },
        write: (t) => salida.push(t),
      }),
    ).toBe(0);
    const datos = JSON.parse(salida.join(''));
    expect(datos.perfil).toBe('esencial');
    expect(datos.categorias.map((c: { categoria: string }) => c.categoria)).toEqual([
      'esencial',
      'complemento',
      'experimental',
    ]);
    expect(datos.resumen.total).toBe(SUPERFICIE_PRODUCTO.length);
    expect(superficieJson({}).perfil).toBe('esencial');

    const error: string[] = [];
    expect(productoCommand(['--otra'], { write: (t) => error.push(t) })).toBe(2);
    expect(error.join('')).toContain('Uso: pa producto');
  });
});
