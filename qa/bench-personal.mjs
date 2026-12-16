/**
 * node --import tsx qa/bench-personal.mjs
 * Rutina aprendida, silencio y reloj local, sin red ni estado real.
 * La latencia es orientativa. Los resultados funcionales sí se comprueban.
 */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { wallClock } from '../src/datecontext.ts';
import { RutinaPersonal } from '../src/personal/rutina.ts';

const ZONE = 'Europe/Madrid';
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 13, 0); // 01:00 en Madrid, 42 días sin cambio de hora
const samples = 11;

function medir(tarea) {
  for (let i = 0; i < 2; i++) tarea();
  const ms = [];
  for (let i = 0; i < samples; i++) {
    const inicio = performance.now();
    tarea();
    ms.push(performance.now() - inicio);
  }
  ms.sort((a, b) => a - b);
  return {
    medianaMs: Number(ms[Math.floor(samples / 2)].toFixed(3)),
    p90Ms: Number(ms[Math.ceil(samples * 0.9) - 1].toFixed(3)),
  };
}

const db = new DatabaseSync(':memory:');
try {
  const rutina = new RutinaPersonal(db, { timeZone: () => ZONE });
  let marcas = 0;
  for (let dia = 1; dia <= 42; dia++) {
    for (const hora of [8, 9, 10, 11, 13, 17, 20, 22]) {
      for (const minuto of [2, 15, 59]) {
        rutina.registrarActividad('dueno', NOW - dia * DAY + ((hora - 1) * 60 + minuto) * 60_000);
        marcas++;
      }
    }
  }
  const franjas = rutina.aprendidas('dueno', NOW);
  assert.equal(franjas.sueno?.inicioMin, 23 * 60);
  assert.equal(franjas.sueno?.finMin, 8 * 60);
  assert.equal(franjas.trabajoPropuesto?.inicioMin, 8 * 60);
  const fechas = Array.from({ length: 1_000 }, (_, i) => new Date(NOW + i * 60_000));
  const reloj1000 = medir(() => {
    let suma = 0;
    for (const fecha of fechas) suma += wallClock(fecha, ZONE).minute;
    assert.equal(suma, 29_100);
  });
  const bloqueo = medir(() => {
    assert.equal(rutina.bloqueo('dueno', 'normal', NOW), 'silencio');
  });
  const ventana = medir(() => {
    assert.equal(rutina.proximaVentana('dueno', 'normal', NOW), NOW + 7 * 3_600_000);
  });
  console.log(
    JSON.stringify({ node: process.version, samples, marcas, reloj1000, bloqueo, ventana }),
  );
} finally {
  db.close();
}
