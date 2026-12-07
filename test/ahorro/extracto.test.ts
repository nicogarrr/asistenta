import { describe, expect, it } from 'vitest';
import { groupSubscriptions } from '../../src/ahorro/detector.js';
import {
  comercioDeConcepto,
  parseExtractoCsv,
  parseFechaExtracto,
  parseImporteExtracto,
} from '../../src/ahorro/extracto.js';

const HEAD = 'Fecha operación;Concepto;Importe;Saldo';

describe('parseImporteExtracto', () => {
  it('lee las formas españolas y las de punto decimal', () => {
    expect(parseImporteExtracto('-12,99')).toBe(-1299);
    expect(parseImporteExtracto('12.99')).toBe(1299);
    expect(parseImporteExtracto('-1.234,56')).toBe(-123456);
    expect(parseImporteExtracto('-9')).toBe(-900);
    expect(parseImporteExtracto('+5,00')).toBe(500);
  });
  it('no adivina lo ambiguo, raro o con divisa', () => {
    for (const bad of ['(12,00)', '12,99 €', '$12.99', '1.234', '12,999', '', 'abc', '--5,00']) {
      expect(parseImporteExtracto(bad)).toBeNull();
    }
  });
});

describe('parseFechaExtracto', () => {
  it('día/mes/año y año-mes-día', () => {
    expect(parseFechaExtracto('05/03/2026')).toBe(Date.UTC(2026, 2, 5));
    expect(parseFechaExtracto('5-3-26')).toBe(Date.UTC(2026, 2, 5));
    expect(parseFechaExtracto('2026-03-05')).toBe(Date.UTC(2026, 2, 5));
  });
  it('una fecha que no existe es null', () => {
    expect(parseFechaExtracto('31/02/2026')).toBeNull();
    expect(parseFechaExtracto('hoy')).toBeNull();
  });
});

describe('comercioDeConcepto', () => {
  it('quita números y ruido de operación', () => {
    expect(comercioDeConcepto('COMPRA TARJ. 4512 NETFLIX.COM')).toBe('extracto:netflix');
    expect(comercioDeConcepto('RECIBO DOMICILIACIÓN SPOTIFY AB 0023')).toBe('extracto:spotify');
  });
  it('sin letras útiles no hay comercio', () => {
    expect(comercioDeConcepto('1234 5678')).toBeNull();
  });
});

describe('parseExtractoCsv', () => {
  const mensual = [
    HEAD,
    '05/01/2026;COMPRA TARJ. 4512 NETFLIX.COM;-12,99;1000,00',
    '05/02/2026;COMPRA TARJ. 4512 NETFLIX.COM;-12,99;900,00',
    '05/03/2026;COMPRA TARJ. 4512 NETFLIX.COM;-12,99;800,00',
    '07/03/2026;NOMINA EMPRESA SL;1500,00;2300,00',
    '10/03/2026;DEVOLUCION AMAZON PEDIDO;24,50;2324,50',
  ].join('\n');

  it('cargos y reembolso entran; el ingreso se ignora', () => {
    const r = parseExtractoCsv(mensual);
    expect(r.error).toBeUndefined();
    expect(r.filas).toBe(5);
    expect(r.signals.filter((s) => s.kind === 'charge')).toHaveLength(3);
    expect(r.signals.filter((s) => s.kind === 'refund')).toHaveLength(1);
    expect(r.ignoradas).toBe(1);
  });

  it('tres cargos iguales cada mes dan una suscripción mensual de confianza baja (neutral)', () => {
    const subs = groupSubscriptions(parseExtractoCsv(mensual).signals);
    expect(subs).toHaveLength(1);
    expect(subs[0]).toMatchObject({
      merchant: 'extracto:netflix',
      cents: 1299,
      period: 'mensual',
      charges: 3,
      confidence: 'baja',
    });
  });

  it('dos cargos no bastan sin más pruebas', () => {
    const csv = [HEAD, '05/01/2026;NETFLIX;-12,99;1', '05/02/2026;NETFLIX;-12,99;1'].join('\n');
    expect(groupSubscriptions(parseExtractoCsv(csv).signals)).toEqual([]);
  });

  it('lo ilegible se cuenta y no entra', () => {
    const csv = [
      HEAD,
      '05/01/2026;NETFLIX;(12,99);1',
      '31/02/2026;NETFLIX;-12,99;1',
      '05/01/2026;1234;-12,99;1',
    ].join('\n');
    const r = parseExtractoCsv(csv);
    expect(r.signals).toEqual([]);
    expect(r.descartadas).toEqual({ importe: 1, fecha: 1, divisa: 0, sinConcepto: 1 });
  });

  it('columna de divisa distinta de EUR descarta la fila', () => {
    const csv = ['Fecha,Descripcion,Importe,Divisa', '2026-01-05,NETFLIX,-12.99,USD'].join('\n');
    const r = parseExtractoCsv(csv);
    expect(r.signals).toEqual([]);
    expect(r.descartadas.divisa).toBe(1);
  });

  it('columnas separadas de cargo y abono, y campos entre comillas', () => {
    const csv = [
      'Fecha;Descripción;Cargo;Abono',
      '05/01/2026;"GIMNASIO; CLUB X";29,90;',
      '06/01/2026;Reembolso tienda;;10,00',
    ].join('\n');
    const r = parseExtractoCsv(csv);
    expect(r.signals.map((s) => [s.kind, s.merchant, s.cents])).toEqual([
      ['charge', 'extracto:gimnasio club', 2990],
      ['refund', 'extracto:reembolso tienda', 1000],
    ]);
  });

  it('cabecera desconocida, vacío y tamaño: error fijo, sin señales', () => {
    expect(parseExtractoCsv('a;b;c\n1;2;3').error).toMatch(/cabecera/);
    expect(parseExtractoCsv('  \n').error).toMatch(/vacío/);
    expect(parseExtractoCsv('x'.repeat(5_000_001)).error).toMatch(/grande/);
  });

  it('propiedad: el orden de las filas no cambia las suscripciones', () => {
    const lines = mensual.split('\n');
    const head = lines[0] as string;
    const body = lines.slice(1);
    const a = groupSubscriptions(parseExtractoCsv(mensual).signals);
    for (let k = 0; k < 20; k++) {
      const shuffled = [...body].sort(() => Math.random() - 0.5);
      const b = groupSubscriptions(parseExtractoCsv([head, ...shuffled].join('\n')).signals);
      expect(b).toEqual(a);
    }
  });

  it('no guarda ni devuelve el texto del extracto', () => {
    const r = parseExtractoCsv(mensual);
    expect(JSON.stringify(r)).not.toContain('NOMINA');
    expect(JSON.stringify(r)).not.toContain('4512');
  });

  it('más de 20.000 filas: se lee hasta el tope y se marca `truncado`', () => {
    const fila = (n: number) => `05/01/2026;COMERCIO ${'x'.repeat(3)}${n % 7};-1,00;1`;
    const mk = (n: number) => [HEAD, ...Array.from({ length: n }, (_, k) => fila(k))].join('\n');
    const justo = parseExtractoCsv(mk(20_000));
    expect(justo.filas).toBe(20_000);
    expect(justo.truncado).toBe(false);
    const pasado = parseExtractoCsv(mk(20_001));
    expect(pasado.filas).toBe(20_000);
    expect(pasado.truncado).toBe(true);
  });

  it('un concepto entre comillas con salto de línea es UNA fila', () => {
    const csv = [
      HEAD,
      '05/01/2026;"NETFLIX\nSUSCRIPCION ""PREMIUM""";-12,99;1',
      '06/01/2026;SPOTIFY;-9,99;1',
    ].join('\n');
    const r = parseExtractoCsv(csv);
    expect(r.filas).toBe(2);
    expect(r.signals.map((x) => x.merchant)).toEqual([
      'extracto:netflix suscripcion',
      'extracto:spotify',
    ]);
  });

  it('un abono negativo es ambiguo: descartado y contado', () => {
    const csv = ['Fecha;Descripción;Cargo;Abono', '05/01/2026;TIENDA;;-10,00'].join('\n');
    const r = parseExtractoCsv(csv);
    expect(r.signals).toEqual([]);
    expect(r.descartadas.importe).toBe(1);
  });

  it('divisa GBP (en mayúsculas o minúsculas) se descarta; «eur» en minúsculas entra', () => {
    const csv = [
      'Fecha,Descripcion,Importe,Divisa',
      '2026-01-05,NETFLIX,-12.99,GBP',
      '2026-01-06,NETFLIX,-12.99,gbp',
      '2026-01-07,NETFLIX,-12.99,eur',
    ].join('\n');
    const r = parseExtractoCsv(csv);
    expect(r.descartadas.divisa).toBe(2);
    expect(r.signals).toHaveLength(1);
  });

  it('filas idénticas son cargos distintos (el índice de fila entra en el id)', () => {
    const csv = [HEAD, '05/01/2026;NETFLIX;-12,99;1', '05/01/2026;NETFLIX;-12,99;1'].join('\n');
    const ids = parseExtractoCsv(csv).signals.map((x) => x.msgId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('el resultado declara el formato de fecha y cuenta las de día <= 12', () => {
    const csv = [
      HEAD,
      '05/01/2026;NETFLIX;-12,99;1',
      '25/01/2026;NETFLIX;-12,99;1',
      '2026-01-07;NETFLIX;-12,99;1',
    ].join('\n');
    const r = parseExtractoCsv(csv);
    expect(r.formatoFecha).toBe('dd/mm/aaaa');
    expect(r.fechasConDiaMenorQue13).toBe(1);
  });

  it('con el comercio real en el extracto, solo sale el comercio normalizado', () => {
    const r = parseExtractoCsv(
      [HEAD, '05/01/2026;COMPRA TARJ. 4512 NETFLIX.COM REF 998877;-12,99;1234,56'].join('\n'),
    );
    const out = JSON.stringify(r);
    expect(out).toContain('extracto:netflix');
    for (const raw of ['4512', 'COMPRA', '998877', '1234,56', 'concepto']) {
      expect(out).not.toContain(raw);
    }
  });

  it('frontera del día 13: 12/01 cuenta como ambigua, 13/01 no', () => {
    const f = (d: string) => parseExtractoCsv([HEAD, `${d};NETFLIX;-12,99;1`].join('\n'));
    expect(f('12/01/2026').fechasConDiaMenorQue13).toBe(1);
    expect(f('13/01/2026').fechasConDiaMenorQue13).toBe(0);
    expect(f('13/01/2026').signals[0]?.at).toBe(Date.UTC(2026, 0, 13));
    expect(f('12/01/2026').signals[0]?.at).toBe(Date.UTC(2026, 0, 12));
  });

  it('comillas escapadas ("") dentro de un campo no parten la fila ni se pierden', () => {
    const r = parseExtractoCsv([HEAD, '05/01/2026;"CLUB ""VIP""; MADRID";-29,90;1'].join('\n'));
    expect(r.filas).toBe(1);
    expect(r.comillaSinCerrar).toBe(false);
    expect(r.signals[0]?.merchant).toBe('extracto:club vip');
  });

  it('una comilla escapada dentro del importe se conserva: el importe es ilegible, no «-12,99»', () => {
    const r = parseExtractoCsv([HEAD, '05/01/2026;NETFLIX;"-12""99";1'].join('\n'));
    expect(r.signals).toEqual([]);
    expect(r.descartadas.importe).toBe(1);
  });

  it('una comilla sin cerrar se señala; lo anterior sigue leyéndose', () => {
    const csv = [
      HEAD,
      '05/01/2026;NETFLIX;-12,99;1',
      '06/01/2026;"SPOTIFY;-9,99;1',
      '07/01/2026;HBO;-5,00;1',
    ].join('\n');
    const r = parseExtractoCsv(csv);
    expect(r.comillaSinCerrar).toBe(true);
    expect(r.signals[0]?.merchant).toBe('extracto:netflix');
    expect(r.filas).toBe(2);
  });

  it('sin comillas abiertas, comillaSinCerrar es false', () => {
    expect(
      parseExtractoCsv([HEAD, '05/01/2026;NETFLIX;-12,99;1'].join('\n')).comillaSinCerrar,
    ).toBe(false);
  });
});
