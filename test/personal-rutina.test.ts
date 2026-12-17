import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { ArbitroAvisos } from '../src/arbitro-avisos.js';
import {
  aplicarRutinaCommand,
  franjaActiva,
  inferirSueno,
  parseHoraMin,
  parseRutinaCommand,
  proponerTrabajo,
  RutinaPersonal,
  revisionPersonal,
} from '../src/personal/rutina.js';
import { createCompromisosTool } from '../src/tools/compromisos.js';

const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
});
function mkDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  dbs.push(db);
  return db;
}
const TZ = 'Europe/Madrid';
// 2026-12-14 es lunes. 09:00 UTC = 10:00 en Madrid.
const LUN_10 = Date.UTC(2026, 11, 14, 9);
const H = 3_600_000;

it('franja que cruza la medianoche: la madrugada pertenece al día de inicio', () => {
  const sueno = { dias: [1], inicioMin: 23 * 60 + 30, finMin: 7 * 60 + 30 };
  expect(franjaActiva(sueno, 1, 23 * 60 + 45)).toBe(true); // lunes noche
  expect(franjaActiva(sueno, 2, 3 * 60)).toBe(true); // martes madrugada, empezó el lunes
  expect(franjaActiva(sueno, 2, 23 * 60 + 45)).toBe(false); // martes noche no está declarado
  expect(franjaActiva(sueno, 1, 3 * 60)).toBe(false); // lunes madrugada sería del domingo
});

it('declarar sustituye la misma franja y valida rangos', () => {
  const r = new RutinaPersonal(mkDb(), { timeZone: () => TZ });
  r.declarar('dueno', 'foco', [1, 2, 3, 4, 5], 9 * 60, 11 * 60);
  r.declarar('dueno', 'foco', [1, 2, 3, 4, 5], 10 * 60, 12 * 60);
  expect(r.declaradas('dueno')).toHaveLength(1);
  expect(r.declaradas('dueno')[0]?.inicioMin).toBe(600);
  expect(() => r.declarar('dueno', 'sueno', [1], 60, 60)).toThrow();
  expect(() => r.declarar('dueno', 'sueno', [], 60, 120)).toThrow();
  expect(r.momento('dueno', LUN_10 + H).enFoco).toBe(true); // lunes 11:00 Madrid
  expect(r.momento('otra', LUN_10 + H).enFoco).toBe(false); // por persona
});

it('timing por prioridad: foco frena normal, trabajo solo bajo, sueño todo lo no crítico', () => {
  const r = new RutinaPersonal(mkDb(), { timeZone: () => TZ });
  r.declarar('dueno', 'foco', [1], 9 * 60, 12 * 60);
  r.declarar('dueno', 'trabajo', [1], 9 * 60, 18 * 60);
  r.declarar('dueno', 'sueno', [1], 23 * 60, 7 * 60);
  expect(r.bloqueo('dueno', 'normal', LUN_10)).toBe('foco');
  expect(r.bloqueo('dueno', 'alta', LUN_10)).toBeNull();
  expect(r.bloqueo('dueno', 'baja', LUN_10 + 5 * H)).toBe('foco'); // 15:00, trabajo
  expect(r.bloqueo('dueno', 'normal', LUN_10 + 5 * H)).toBeNull();
  const noche = Date.UTC(2026, 11, 14, 23); // martes 00:00 Madrid, sueño del lunes
  expect(r.bloqueo('dueno', 'alta', noche)).toBe('silencio');
  expect(r.bloqueo('dueno', 'critica', noche)).toBeNull();
  // Próxima ventana normal desde las 10:00 = fin del foco, 12:00 Madrid = 11:00 UTC.
  expect(r.proximaVentana('dueno', 'normal', LUN_10)).toBe(Date.UTC(2026, 11, 14, 11));
});

function actividadDiaria(dias: number, horas: number[]): number[] {
  const out: number[] = [];
  for (let d = 0; d < dias; d++) {
    for (const h of horas) out.push(Date.UTC(2026, 10, 2 + d, h - 1)); // hora Madrid = UTC+1
  }
  return out;
}

it('sueño aprendido de la actividad, sin inventarlo con pocos días', () => {
  const actividad = actividadDiaria(14, [8, 10, 13, 17, 20, 22]);
  const sueno = inferirSueno(actividad, TZ);
  expect(sueno).not.toBeNull();
  expect(sueno?.inicioMin).toBe(23 * 60);
  expect(sueno?.finMin).toBe(8 * 60);
  expect(sueno?.confianza).toBeGreaterThan(0.9);
  expect(inferirSueno(actividadDiaria(5, [8, 20]), TZ)).toBeNull();
});

it('el sueño debe tocar la madrugada aunque la pausa diurna sea más larga', () => {
  const actividad = actividadDiaria(14, [6, 8, 18, 19, 21, 22]);
  // De 9 a 18 sin actividad y de 23 a 6 sin actividad. Solo el segundo es sueño.
  expect(inferirSueno(actividad, TZ)).toMatchObject({ inicioMin: 23 * 60, finMin: 6 * 60 });
});

it('solo aprende de turnos humanos del dueño y de marcas ya ocurridas de cada persona', () => {
  const db = mkDb();
  const r = new RutinaPersonal(db, { timeZone: () => TZ, ownerId: () => 42 });
  const ahora = Date.UTC(2026, 10, 16, 12);
  const actividad = actividadDiaria(14, [8, 10, 13, 17, 20, 22]);
  // No hay columna de texto: el cálculo necesita solo marcas, rol y ámbito.
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, scope TEXT);
    CREATE TABLE session_turns (session_id TEXT, role TEXT, at INTEGER);
    INSERT INTO sessions VALUES ('grupo','telegram:group:42'), ('otro','telegram:dm:421'),
      ('dueño','telegram:cuenta:42:123#viajes'), ('local','local#main');`);
  const add = db.prepare('INSERT INTO session_turns VALUES (?,?,?)');
  for (const at of actividad) {
    add.run('otro', 'user', at);
    add.run('grupo', 'user', at);
    add.run('dueño', 'assistant', at);
    r.registrarActividad('otra', at + 30 * 24 * H);
  }
  expect(r.aprendidas('dueno', ahora).sueno).toBeNull();
  expect(r.aprendidas('otra', ahora).sueno).toBeNull();
  for (const [i, at] of actividad.entries()) {
    add.run(i < actividad.length / 2 ? 'dueño' : 'local', 'user', at);
  }
  expect(r.aprendidas('dueno', ahora).sueno).toMatchObject({ inicioMin: 1380, finMin: 480 });
  expect(r.aprendidas('otra', ahora).sueno).toBeNull();
  expect(
    new RutinaPersonal(db, { timeZone: () => TZ }).aprendidas('dueno', ahora).sueno,
  ).toBeNull();
});

it('trabajo solo se propone; lo declarado gana al sueño aprendido', () => {
  const actividad = actividadDiaria(14, [9, 11, 13, 15, 17, 21]);
  expect(proponerTrabajo(actividad, TZ)?.inicioMin).toBe(9 * 60);
  const db = mkDb();
  const r = new RutinaPersonal(db, { timeZone: () => TZ });
  for (const at of actividad) r.registrarActividad('dueno', at);
  const ahora = Date.UTC(2026, 10, 16, 12);
  expect(
    r.efectivas('dueno', ahora).some((f) => f.tipo === 'sueno' && f.origen === 'aprendido'),
  ).toBe(true);
  expect(r.efectivas('dueno', ahora).some((f) => f.tipo === 'trabajo')).toBe(false); // propuesta, no aplicada
  r.declarar('dueno', 'sueno', [0, 1, 2, 3, 4, 5, 6], 0, 6 * 60);
  const efectivas = r.efectivas('dueno', ahora);
  expect(efectivas.filter((f) => f.tipo === 'sueno')).toHaveLength(1);
  expect(efectivas.find((f) => f.tipo === 'sueno')?.origen).toBe('declarado');
});

it('presupuesto personal: tope propio y estrechamiento por descartes', () => {
  const r = new RutinaPersonal(mkDb(), { timeZone: () => TZ });
  const now = LUN_10;
  expect(r.presupuesto('dueno', 12, now)).toBe(12);
  r.fijarPresupuesto('dueno', 5);
  expect(r.presupuesto('dueno', 12, now)).toBe(5);
  expect(r.presupuesto('otra', 12, now)).toBe(12);
  r.registrarDescarte('dueno', 'feed', now);
  r.registrarDescarte('dueno', 'ojo', now);
  expect(r.presupuesto('dueno', 12, now)).toBe(4); // 2 descartes netos = -1
  r.registrarAceptado('dueno', 'feed', now);
  expect(r.presupuesto('dueno', 12, now)).toBe(5);
  expect(() => r.fijarPresupuesto('dueno', 0)).toThrow();
});

it('3 descartes del carril en 48 h lo pausan una semana; un aceptado despausa', () => {
  const r = new RutinaPersonal(mkDb(), { timeZone: () => TZ });
  const now = LUN_10;
  for (let i = 0; i < 3; i++) r.registrarDescarte('dueno', 'feed', now - i * H);
  expect(r.carrilPausado('dueno', 'feed', now)).toBe(true);
  expect(r.carrilPausado('dueno', 'ojo', now)).toBe(false);
  expect(r.carrilPausado('otra', 'feed', now)).toBe(false);
  expect(r.carrilPausado('dueno', 'feed', now + 8 * 24 * H)).toBe(false);
  r.registrarAceptado('dueno', 'feed', now + H);
  expect(r.carrilPausado('dueno', 'feed', now + 2 * H)).toBe(false);
});

it('la pausa dura siete días completos aunque los descartes ya salieron de sus 48 h', () => {
  const db = mkDb();
  const r = new RutinaPersonal(db, { timeZone: () => TZ });
  for (const h of [-47, -24, 0]) r.registrarDescarte('dueno', 'feed', LUN_10 + h * H);
  // Simulamos un reinicio del proceso a mitad de la pausa.
  const nueva = new RutinaPersonal(db, { timeZone: () => TZ });
  expect(nueva.carrilPausado('dueno', 'feed', LUN_10 + 3 * 24 * H)).toBe(true);
  expect(nueva.carrilPausado('dueno', 'feed', LUN_10 + 7 * 24 * H - 1)).toBe(true);
  expect(nueva.carrilPausado('dueno', 'feed', LUN_10 + 7 * 24 * H)).toBe(false);
  nueva.registrarAceptado('dueno', 'feed', LUN_10 + 4 * 24 * H);
  expect(nueva.carrilPausado('dueno', 'feed', LUN_10 + 3 * 24 * H)).toBe(true);
  expect(nueva.carrilPausado('dueno', 'feed', LUN_10 + 4 * 24 * H)).toBe(false);
  expect(nueva.descartesNetos('dueno', LUN_10 - 1)).toBe(2);
});

it('un descarte aislado no renueva la pausa y tres descartes dispersos no la activan', () => {
  const r = new RutinaPersonal(mkDb());
  for (const h of [-49, -30, 0]) r.registrarDescarte('dueno', 'ojo', LUN_10 + h * H);
  expect(r.carrilPausado('dueno', 'ojo', LUN_10)).toBe(false);
  for (const h of [-1, 0, 0, 3 * 24]) r.registrarDescarte('dueno', 'feed', LUN_10 + h * H);
  expect(r.carrilPausado('dueno', 'feed', LUN_10 + 4 * 24 * H)).toBe(true);
  expect(r.carrilPausado('dueno', 'feed', LUN_10 + 8 * 24 * H)).toBe(false);
});

it('encuentra huecos de un minuto sin arrastrar segundos y respeta el salto de marzo', () => {
  const r = new RutinaPersonal(mkDb(), { timeZone: () => TZ });
  r.declarar('dueno', 'foco', [1], 9 * 60, 10 * 60 + 1);
  r.declarar('dueno', 'sueno', [1], 10 * 60 + 2, 13 * 60);
  expect(r.proximaVentana('dueno', 'normal', LUN_10 + 39_125)).toBe(LUN_10 + 60_000);
  expect(r.proximaVentana('dueno', 'alta', LUN_10 + 39_125)).toBe(LUN_10 + 39_125);
  r.declarar('dueno', 'sueno', [6], 23 * 60, 2 * 60 + 30);
  // A la 01:59:30 CET el siguiente minuto es ya 03:00 CEST.
  expect(r.proximaVentana('dueno', 'normal', Date.UTC(2026, 2, 29, 0, 59, 30))).toBe(
    Date.UTC(2026, 2, 29, 1),
  );
});

it('árbitro: rutina, descartes y presupuesto por persona en todos los carriles', () => {
  const db = mkDb();
  let now = LUN_10;
  const arbitro = new ArbitroAvisos({
    db,
    now: () => now,
    pace: () => 'normal',
    quiet: () => ({ startHour: 22, endHour: 8 }),
    timeZone: () => TZ,
  });
  arbitro.personal.declarar('dueno', 'foco', [1], 9 * 60, 12 * 60);
  expect(arbitro.intentar({ carril: 'feed', prioridad: 'normal' })).toEqual({
    permitido: false,
    motivo: 'foco',
  });
  // Otra persona sin foco no hereda el bloqueo ni el presupuesto del dueño.
  const ajeno = arbitro.intentar({ carril: 'feed', prioridad: 'normal', persona: 'otra' });
  expect(ajeno.permitido).toBe(true);
  if (ajeno.permitido) ajeno.reserva.confirmar();
  now += 3 * H; // 13:00 Madrid, fuera de foco
  for (let i = 0; i < 3; i++) arbitro.personal.registrarDescarte('dueno', 'feed', now - i * H);
  expect(arbitro.intentar({ carril: 'feed', prioridad: 'normal' })).toEqual({
    permitido: false,
    motivo: 'descartes',
  });
  expect(arbitro.intentar({ carril: 'feed', prioridad: 'alta' }).permitido).toBe(true);
  // Presupuesto personal 1: lo normal ya no cabe (reserva de alta), otra persona sí.
  arbitro.personal.fijarPresupuesto('dueno', 1);
  expect(arbitro.intentar({ carril: 'ojo', prioridad: 'normal' })).toEqual({
    permitido: false,
    motivo: 'presupuesto',
  });
});

it('comando de rutina en llano', () => {
  expect(parseRutinaCommand('sueno 23:30-07:30')).toEqual({
    kind: 'declarar',
    tipo: 'sueno',
    dias: [0, 1, 2, 3, 4, 5, 6],
    inicioMin: 23 * 60 + 30,
    finMin: 7 * 60 + 30,
  });
  expect(parseRutinaCommand('foco 09:00-11:00 lun-vie')).toMatchObject({ dias: [1, 2, 3, 4, 5] });
  expect(parseRutinaCommand('presupuesto 5')).toEqual({ kind: 'presupuesto', valor: 5 });
  expect(parseRutinaCommand('inventado 1-2').kind).toBe('error');
  const r = new RutinaPersonal(mkDb(), { timeZone: () => TZ });
  const texto = aplicarRutinaCommand(
    r,
    'dueno',
    parseRutinaCommand('foco 09:00-11:00 lun-vie'),
    LUN_10,
  );
  expect(texto).toContain('foco: 09:00–11:00 lun–vie');
  expect(texto).toContain('Ahora estás en: foco');
});

it.each([
  ['duermo de las 23:30 a las 7:30 entre semana', 'sueno', 1410, 450, [1, 2, 3, 4, 5]],
  ['trabajo de 9 a 18 de lunes a viernes', 'trabajo', 540, 1080, [1, 2, 3, 4, 5]],
  ['foco 9h30 – 11h30 lunes, miércoles y viernes', 'foco', 570, 690, [1, 3, 5]],
  ['sueño 23.30-7.30 todos los días', 'sueno', 1410, 450, [0, 1, 2, 3, 4, 5, 6]],
  ['libre 9h–12h sábado y domingo', 'libre', 540, 720, [6, 0]],
] as const)('entiende horarios cotidianos «%s»', (texto, tipo, inicioMin, finMin, dias) => {
  expect(parseRutinaCommand(texto)).toEqual({ kind: 'declarar', tipo, inicioMin, finMin, dias });
});

it('los horarios incompletos y modificaciones ambiguas no alteran la rutina', () => {
  expect(parseHoraMin('7:')).toBeNull();
  expect(parseHoraMin('7.')).toBeNull();
  for (const texto of [
    'foco 9-11 constructor',
    'foco 9-11 lunes a nadie',
    'borrar foco lunes',
    'presupuesto 6 o 7',
  ]) {
    expect(parseRutinaCommand(texto).kind).toBe('error');
  }
});

it('la revisión usa fechas locales y ordena los plazos por instante aunque cambie el huso', () => {
  const r = new RutinaPersonal(mkDb(), { timeZone: () => 'Asia/Kathmandu' });
  r.declarar('dueno', 'foco', [1], 14 * 60, 16 * 60 + 1);
  const revision = revisionPersonal({
    objetivos: [],
    compromisos: [
      { titulo: 'Tren', venceAt: '2026-12-14T20:00:00Z', actualizadoAt: null },
      { titulo: 'Vuelo', venceAt: '2026-12-15T00:00:00+05:45', actualizadoAt: null },
    ],
    rutina: r,
    now: LUN_10,
  });
  expect(revision.pidenDecision[0]).toContain('Vuelo');
  expect(revision.pidenDecision[1]).toContain('2026-12-15');
  expect(revision.texto).toContain('16:01');
});

it('revisión personal: bloqueados, vencidos y estancados en orden, con ventana', () => {
  const r = new RutinaPersonal(mkDb(), { timeZone: () => TZ });
  r.declarar('dueno', 'foco', [1], 9 * 60, 12 * 60);
  const revision = revisionPersonal({
    objetivos: [
      { titulo: 'Mudanza', estado: 'blocked', actualizadoAt: null, bloqueo: 'falta tu sí' },
      {
        titulo: 'Inglés',
        estado: 'active',
        actualizadoAt: '2026-11-01T00:00:00Z',
        siguientePaso: 'clase de prueba',
      },
      { titulo: 'Al día', estado: 'active', actualizadoAt: '2026-12-13T00:00:00Z' },
    ],
    compromisos: [
      { titulo: 'Reserva tren', venceAt: '2026-12-10T00:00:00Z', actualizadoAt: null },
      { titulo: 'Papeles', venceAt: null, actualizadoAt: '2026-11-01T00:00:00Z' },
    ],
    rutina: r,
    persona: 'dueno',
    now: LUN_10,
  });
  expect(revision.pidenDecision[0]).toContain('bloqueado «Mudanza»');
  expect(revision.pidenDecision[1]).toContain('vencido «Reserva tren»');
  expect(revision.texto).toContain('sin movimiento en 43 d');
  expect(revision.texto).not.toContain('«Al día» sin');
  expect(revision.revisarAt).toBe(Date.UTC(2026, 11, 14, 11)); // fin del foco
});

it('herramienta compromisos: revision y rutina cableadas', async () => {
  const db = mkDb();
  const rutinaDb = mkDb();
  const tool = createCompromisosTool({ db, rutinaDb, scopeOf: () => 'chat-1' });
  const apuntar = await tool.execute('1', {
    action: 'apuntar',
    tipo: 'reserva',
    titulo: 'Vuelo',
    vence: '2026-01-01T00:00:00Z',
  });
  expect(apuntar.isError).toBeFalsy();
  const revision = await tool.execute('2', { action: 'revision' });
  const texto = (revision.content[0] as { text: string }).text;
  expect(texto).toContain('Revisión personal');
  expect(texto).toContain('vencido «Vuelo»');
  const rutina = await tool.execute('3', { action: 'rutina', nota: 'sueno 23:30-07:30' });
  expect((rutina.content[0] as { text: string }).text).toContain('sueno: 23:30–07:30');
  // La franja quedó en la base del árbitro, no en la de compromisos.
  expect(new RutinaPersonal(rutinaDb).declaradas('dueno')).toHaveLength(1);
});
