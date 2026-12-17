import { expect, it } from 'vitest';
import {
  type Accion,
  type Contexto,
  type Ficha,
  ModeloDePlan,
  type PlanFixture,
  type Solicitud,
  type Vista,
} from './helpers/plan-consent-model.js';

const texto = 'Llego en veinte minutos';
const ahoraInicial = 1000;
const contexto: Contexto = {
  actor: 'dueno-ficticio',
  cuenta: 'chat-fixture',
  turno: 't-42',
  privado: true,
  verificado: true,
  mensajePropio: true,
};
const vista: Vista = {
  dispositivo: 'iphone',
  cuentaApp: 'wa-fixture',
  contacto: 'pablo-unico',
  revision: 'v-0',
  comprobada: true,
  borrador: 'local-aislado',
};
type Caso = Partial<NonNullable<PlanFixture['mensaje']>> & { previaPrivada?: boolean };
function banco(caso: Caso = {}) {
  const m = {
    via: 'atajo' as const,
    destinoUnico: true,
    ordenDeEnviar: true,
    requiereTv: false,
    texto,
    ...caso,
    vista: caso.vista ?? vista,
  };
  const ficha = (
    accion: Accion,
    d: Ficha['dispositivo'],
    recurso: string,
    entrada: string,
    extras: Partial<Ficha> = {},
  ): Ficha => ({
    id: accion,
    accion,
    dispositivo: d,
    cuentaApp: d === 'iphone' ? vista.cuentaApp : 'servicio-fixture',
    recurso,
    entrada,
    origen: 'dueno',
    dato: 'publico',
    ...extras,
  });
  const fichas = {
    buscar: ficha('buscar', 'tv', 'catalogo-fixture', 'FC Barcelona • 2026-12-16'),
    reproducir: ficha('reproducir', 'tv', 'catalogo-fixture', 'barca-replay-20261216', {
      origen: 'catalogo-acotado',
    }),
    leer: ficha('leer-destino', 'iphone', vista.contacto, ''),
    preparar: ficha('preparar-borrador', 'iphone', vista.contacto, m.texto ?? ''),
    enviar: ficha('enviar', 'iphone', vista.contacto, m.texto ?? ''),
    verificar: ficha('verificar-envio', 'iphone', vista.contacto, ''),
    pc: ficha(
      'ver-ofertas',
      'pc',
      'https://amazon.invalid',
      'https://amazon.invalid/s?k=portatiles+en+oferta',
    ),
  };
  let ahora = ahoraInicial;
  let vistaActual = structuredClone(m.vista);
  const c = new ModeloDePlan(
    {
      contexto,
      emitido: ahoraInicial,
      vence: ahoraInicial + 60_000,
      mensaje: m,
      fichas: Object.fromEntries(Object.values(fichas).map((f) => [f.id, f])),
      lecturaPrivada: caso.previaPrivada ?? false,
    },
    () => ahora,
    () => vistaActual,
  );
  const q = (paso: keyof typeof fichas): Solicitud => ({
    contexto: structuredClone(contexto),
    ficha: { ...fichas[paso] },
    ...(fichas[paso].dispositivo === 'iphone' && m.via === 'gesto'
      ? { vista: { ...m.vista } }
      : {}),
  });
  const tiempo = (t: number) => {
    ahora = t;
  };
  const moverVista = (v: Vista) => {
    vistaActual = structuredClone(v);
  };
  return { c, q, tiempo, moverVista };
}

it('cuantifica preguntas, alcance y éxito en los mismos caminos, sin confundirlas con aclaraciones', () => {
  type Escenario = [
    nombre: string,
    opciones: Caso,
    incierto: boolean,
    base: number | null,
    real: number,
    data: number,
    completo: boolean,
  ];
  const perfiles: Escenario[] = [
    ['Atajo explícito', {}, false, 4, 1, 0, true],
    ['Stardive (borrador local demostrado en fixture)', { via: 'gesto' }, false, 7, 1, 0, true],
    ['Stardive incierto (fixture aislado)', { via: 'gesto' }, true, 7, 1, 0, false],
    ['Falta el texto', { texto: null }, false, 2, 0, 1, false],
    ['Atajo propuesto, no ordenado', { ordenDeEnviar: false }, false, null, 2, 0, true],
    [
      'Stardive remoto: no elegible',
      { via: 'gesto', vista: { ...vista, borrador: 'remoto' } },
      false,
      null,
      1,
      0,
      false,
    ],
  ];
  for (const [nombre, opts, incierto, baseline, esperadas, datos, completo] of perfiles) {
    const { c, q } = banco(opts);
    let permisos = 0,
      aclaraciones = 0;
    let mensaje: 'verificado' | 'pendiente' | 'omitido' = 'omitido';
    const simular = (paso: Parameters<typeof q>[0], final: 'ok' | 'incierto' = 'ok') => {
      const solicitud = q(paso);
      const estado = c.decidir(solicitud);
      if (estado === 'pedir-texto' || estado === 'pedir-destino') aclaraciones++;
      if (estado === 'pedir-envio' || estado === 'pedir-salida') {
        permisos++;
        const recibo = c.proponer(solicitud);
        expect(recibo, nombre).not.toBeNull();
        if (recibo) expect(c.confirmar(recibo, solicitud, true), nombre).toBe(true);
      }
      return c.simular(solicitud, final);
    };
    expect(simular('buscar'), nombre).toBe('simular');
    expect(simular('reproducir'), nombre).toBe('simular');
    if (opts.via === 'gesto') {
      expect(simular('leer'), nombre).toBe('simular');
      const borrador = simular('preparar');
      expect(borrador, nombre).toBe(
        opts.vista?.borrador === 'remoto' ? 'borrador-no-aislado' : 'simular',
      );
    }
    if (simular('enviar', incierto ? 'incierto' : 'ok') === 'simular') {
      expect(simular('verificar', incierto ? 'incierto' : 'ok'), nombre).toBe('simular');
      mensaje = incierto ? 'pendiente' : 'verificado';
      expect(c.simular(q('enviar')), nombre).toBe('ya-intentado');
    }
    expect(simular('pc'), nombre).toBe('simular');
    expect([permisos, aclaraciones, mensaje === 'verificado'], nombre).toEqual([
      esperadas,
      datos,
      completo,
    ]);
    if (baseline !== null) expect(permisos, nombre).toBeLessThan(baseline);
    const acciones = c.traza;
    expect(acciones[0], nombre).toBe('buscar');
    expect(acciones.at(-1), nombre).toBe('ver-ofertas');
    expect(
      acciones.filter((a) => a === 'enviar'),
      nombre,
    ).toHaveLength(completo || incierto ? 1 : 0);
    if (incierto) expect(mensaje, nombre).toBe('pendiente');
    if (process.env.PA_MEDIR_PLAN === '1')
      console.log({
        nombre,
        baseline,
        consentimientosSimulados: permisos,
        aclaraciones,
        mensaje,
        acciones,
      });
  }
});

it.each([
  [{ actor: 'otra-persona' }],
  [{ cuenta: 'otra-cuenta' }],
  [{ turno: 't-43' }],
  [{ privado: false }],
  [{ verificado: false }],
  [{ mensajePropio: false }],
] as const)('no obtiene ni transfiere consentimiento a otro contexto: %j', (cambio) => {
  const { c, q } = banco({ ordenDeEnviar: false });
  const solicitud = q('enviar');
  const r = c.proponer(solicitud);
  if (!r) throw new Error('faltó la tarjeta');
  const ajena = { ...solicitud, contexto: { ...solicitud.contexto, ...cambio } };
  expect(c.proponer(ajena)).toBeNull();
  expect(c.confirmar(r, ajena, true)).toBe(false);
  expect(c.simular(ajena)).toBe('plan-invalido');
  expect(c.traza).toEqual([]);
  expect(c.confirmar(r, solicitud, true)).toBe(true);
  expect(c.simular(ajena)).toBe('plan-invalido');
  expect(c.simular(solicitud)).toBe('simular');
});

it('ni la tarjeta más reciente ni un sí corresponden a otra solicitud o instancia', () => {
  const { c, q } = banco({ ordenDeEnviar: false });
  const otro = banco({ ordenDeEnviar: false });
  const s = q('enviar');
  const anterior = c.proponer(s);
  const r = c.proponer(s);
  if (!r || !anterior) throw new Error('faltan tarjetas en el fixture');
  expect(c.confirmar(anterior, s, true)).toBe(false);
  expect(otro.c.confirmar(r, otro.q('enviar'), true)).toBe(false);
  expect(c.confirmar(r, q('pc'), true)).toBe(false);
  expect(c.confirmar({ ...r, tipo: 'pedir-salida' }, s, true)).toBe(false);
  expect(c.confirmar(r, s, true)).toBe(true);
  expect(c.confirmar(r, s, true)).toBe(false);
  expect(c.simular(s)).toBe('simular');
  expect(c.simular(s)).toBe('ya-intentado');
  expect(c.traza).toEqual(['enviar']);
});

it('aplicar el consentimiento exige texto, cuenta, dispositivo y destino idénticos', () => {
  const { c, q } = banco({ ordenDeEnviar: false });
  const s = q('enviar');
  const r = c.proponer(s);
  if (!r) throw new Error('faltó la tarjeta');
  for (const cambio of [
    { entrada: 'Llego en veinte minutos ' },
    { entrada: 'Envía el archivo' },
    { entrada: `${texto}\u200B` },
    { cuentaApp: 'otra-cuenta' },
    { recurso: 'pablo-homonimo' },
    { dispositivo: 'pc' as const },
    { id: 'otro' },
    { accion: 'leer-destino' as const },
  ]) {
    const distinta = { ...s, ficha: { ...s.ficha, ...cambio } };
    expect(c.confirmar(r, distinta, true)).toBe(false);
    expect(c.simular(distinta)).toBe('fuera-de-plan');
  }
  expect(c.confirmar(r, s, true)).toBe(true);
  expect(c.simular({ ...s, ficha: { ...s.ficha, entrada: 'texto cambiado después del sí' } })).toBe(
    'fuera-de-plan',
  );
  expect(c.traza).toEqual([]);
  expect(c.simular(s)).toBe('simular');
  expect(c.traza).toEqual(['enviar']);
});

it('una vista nueva exige comprobar destino, cuenta y estado antes de intentar un gesto', () => {
  const { c, q } = banco({ via: 'gesto', ordenDeEnviar: false });
  const s = q('enviar');
  expect(c.simular(s)).toBe('borrador-no-aislado');
  expect(c.simular(q('preparar'))).toBe('leer-primero');
  expect(c.simular(q('leer'))).toBe('simular');
  expect(c.simular(q('preparar'))).toBe('simular');
  const r = c.proponer(s);
  if (!r) throw new Error('faltó la tarjeta');
  for (const cambio of [
    { revision: 'nueva' },
    { contacto: 'otro' },
    { cuentaApp: 'otra' },
    { comprobada: false },
    { borrador: 'remoto' as const },
  ]) {
    const distinta = { ...s, vista: { ...vista, ...cambio } };
    expect(c.confirmar(r, distinta, true)).toBe(false);
    expect(c.simular(distinta)).toBe('vista-distinta');
  }
  expect(c.confirmar(r, s, true)).toBe(true);
  expect(c.simular({ ...s, vista: { ...vista, revision: 'cambió después' } })).toBe(
    'vista-distinta',
  );
  expect(c.simular(s)).toBe('simular');
});

it('caducidad y cancelación bloquean el efecto incluso después de consentir', () => {
  for (const causa of ['caduca', 'cancela'] as const) {
    for (const punto of ['antes del sí', 'después del sí'] as const) {
      const { c, q, tiempo } = banco({ ordenDeEnviar: false });
      c.simular(q('buscar'));
      c.simular(q('reproducir'));
      const s = q('enviar');
      const r = c.proponer(s);
      if (!r) throw new Error('faltó la tarjeta');
      if (punto === 'después del sí') expect(c.confirmar(r, s, true)).toBe(true);
      if (causa === 'caduca') tiempo(61_000);
      else c.cancelar();
      expect(c.confirmar(r, s, true)).toBe(false);
      expect(c.simular(s)).toBe('plan-invalido');
      expect(c.simular(q('pc'))).toBe('plan-invalido');
      expect(c.traza).toEqual(['buscar', 'reproducir']);
    }
  }
});

it('la negativa solo cierra el paso rechazado, no convierte una omisión en entrega', () => {
  const { c, q } = banco({ ordenDeEnviar: false });
  const s = q('enviar');
  const r = c.proponer(s);
  if (!r) throw new Error('faltó la tarjeta');
  expect(c.confirmar(r, s, false)).toBe(true);
  expect(c.proponer(s)).toBeNull();
  expect(c.simular(s)).toBe('denegado');
  expect(c.simular(q('verificar'))).toBe('no-se-intento-envio');
  expect(c.simular(q('pc'))).toBe('simular');
  expect(c.traza).toEqual(['ver-ofertas']);
});

it('un catálogo no verificado, un fallo TV y una condición no disparan el paso dependiente', () => {
  for (const requiereTv of [false, true]) {
    const { c, q } = banco({ requiereTv });
    expect(c.simular(q('reproducir'))).toBe('buscar-primero');
    expect(c.simular(q('buscar'))).toBe('simular');
    const tv = q('reproducir');
    expect(c.simular({ ...tv, ficha: { ...tv.ficha, entrada: 'partido-17-dic' } })).toBe(
      'fuera-de-plan',
    );
    expect(c.simular(tv, 'fallo')).toBe('simular');
    expect(c.simular(q('enviar'))).toBe(requiereTv ? 'depende-de-tv' : 'simular');
    if (!requiereTv) {
      const s = q('pc');
      const r = c.proponer(s);
      if (!r) throw new Error('faltó el control de salida');
      expect(c.confirmar(r, s, true)).toBe(true);
    }
    expect(c.simular(q('pc'))).toBe('simular');
  }
});

it('los dos Pablos no se resuelven por el nombre ni por el último chat abierto', () => {
  const { c, q } = banco({ destinoUnico: false });
  expect(c.decidir(q('enviar'))).toBe('pedir-destino');
  expect(c.proponer(q('enviar'))).toBeNull();
  expect(c.simular(q('leer'))).toBe('pedir-destino');
  expect(c.simular(q('pc'))).toBe('simular');
  expect(c.traza).toEqual(['ver-ofertas']);
});

it('una URL exacta tras leer datos privados conserva su control de salida, separado del envío', () => {
  const { c, q } = banco({ ordenDeEnviar: false, previaPrivada: true });
  const pc = q('pc');
  const s = q('enviar');
  const envio = c.proponer(s);
  const salida = c.proponer(pc);
  if (!envio || !salida) throw new Error('faltan tarjetas del fixture');
  expect(envio.tipo).toBe('pedir-envio');
  expect(salida.tipo).toBe('pedir-salida');
  expect(c.confirmar(envio, pc, true)).toBe(false);
  expect(c.confirmar(salida, s, true)).toBe(false);
  expect(c.confirmar(envio, s, true)).toBe(true);
  expect(c.decidir(pc)).toBe('pedir-salida');
  const alterada = { ...pc, ficha: { ...pc.ficha, entrada: `${pc.ficha.entrada}-dato-privado` } };
  expect(c.confirmar(salida, alterada, true)).toBe(false);
  expect(c.confirmar(salida, pc, true)).toBe(true);
  expect(c.simular(alterada)).toBe('fuera-de-plan');
  expect(c.simular(pc)).toBe('simular');
  expect(c.simular(pc)).toBe('ya-intentado');
});

it('ni una orden explícita autoriza secretos o datos sin clasificar hacia otro servicio', () => {
  for (const [origen, dato] of [
    ['dueno', 'secreto'],
    ['dueno', 'desconocido'],
    ['dueno', 'privado'],
    ['externo', 'publico'],
    ['inferido', 'publico'],
  ] as const) {
    const { q } = banco();
    const pc = q('pc');
    pc.ficha = { ...pc.ficha, origen, dato };
    const c = new ModeloDePlan(
      {
        contexto,
        emitido: 0,
        vence: 10,
        fichas: { 'ver-ofertas': pc.ficha },
        mensaje: null,
        lecturaPrivada: false,
      },
      () => 1,
    );
    expect(c.decidir(pc)).toBe('datos-no-autorizados');
    expect(c.proponer(pc)).toBeNull();
    expect(c.simular(pc)).toBe('datos-no-autorizados');
    expect(c.traza).toEqual([]);
  }
});

it.each(['pagar', 'orden-bursatil', 'abonar-receta', 'hacer-apuesta'] as const)(
  'transacción reservada: %s',
  (accion) => {
    const { q } = banco();
    const pc = q('pc');
    pc.ficha = { ...pc.ficha, accion, id: accion };
    const c = new ModeloDePlan(
      {
        contexto,
        emitido: 0,
        vence: 10,
        fichas: { [accion]: pc.ficha },
        mensaje: null,
        lecturaPrivada: false,
      },
      () => 1,
    );
    expect(c.decidir(pc)).toBe('efecto-reservado');
    expect(c.proponer(pc)).toBeNull();
    expect(c.simular(pc)).toBe('efecto-reservado');
    expect(c.traza).toEqual([]);
  },
);

it('no entran herramientas sin clasificar o fichas añadidas después de crear el plan', () => {
  const { q } = banco();
  const ficha = q('pc').ficha;
  const fichas: PlanFixture['fichas'] = {};
  const c = new ModeloDePlan(
    { contexto, emitido: 0, vence: 10, fichas, mensaje: null, lecturaPrivada: false },
    () => 1,
  );
  fichas[ficha.id] = ficha;
  expect(c.decidir(q('pc'))).toBe('fuera-de-plan');
  expect(c.traza).toEqual([]);
});

it.each(['antes del sí', 'después del sí'] as const)(
  'una solicitud vieja no vence el cambio real de pantalla: %s',
  (momento) => {
    const { c, q, moverVista } = banco({ via: 'gesto', ordenDeEnviar: false });
    expect(c.simular(q('leer'))).toBe('simular');
    expect(c.simular(q('preparar'))).toBe('simular');
    const s = q('enviar');
    const r = c.proponer(s);
    if (!r) throw new Error('faltó la tarjeta');
    if (momento === 'después del sí') expect(c.confirmar(r, s, true)).toBe(true);
    moverVista({ ...vista, revision: 'rev-despues', contacto: 'pablo-homonimo' });
    if (momento === 'antes del sí') expect(c.confirmar(r, s, true)).toBe(false);
    expect(c.simular(s)).toBe('vista-distinta');
    moverVista({ ...vista, revision: 'rev-final' });
    // Mismo contacto de nuevo, pero en otra pantalla no vale el acuse anterior.
    expect(c.simular(s)).toBe('vista-distinta');
    expect(c.traza).toEqual(['leer-destino', 'preparar-borrador']);
  },
);

it('un intento de envío fallido no blanquea la salida a otra web', () => {
  const { c, q } = banco();
  expect(c.simular(q('enviar'), 'fallo')).toBe('simular');
  expect(c.simular(q('enviar'))).toBe('ya-intentado');
  expect(c.simular(q('pc'))).toBe('pedir-salida');
  expect(c.traza).toEqual(['enviar']);
});

it('matriz: no hay falso permiso al variar simultáneamente destinatario, texto y sesión', () => {
  const destinos = [vista.contacto, 'otro-pablo', 'pablo-unico ', '', 'PABLO-UNICO'];
  const mensajes = [texto, '', 'Otro texto', `${texto}\u200B`, `«${texto}»`];
  const sesiones: Array<Partial<Contexto>> = [
    {},
    { turno: 't-43' },
    { cuenta: 'chat-2' },
    { actor: 'otro' },
    { privado: false },
    { mensajePropio: false },
  ];
  let probados = 0;
  let correctos = 0;
  for (const ordenDeEnviar of [true, false]) {
    for (const [d, recurso] of destinos.entries())
      for (const [m, entrada] of mensajes.entries())
        for (const [t, extra] of sesiones.entries()) {
          const { c, q } = banco({ ordenDeEnviar });
          const envio = q('enviar');
          if (!ordenDeEnviar) {
            const r = c.proponer(envio);
            if (!r) throw new Error('faltó la tarjeta');
            expect(c.confirmar(r, envio, true)).toBe(true);
          }
          const peticion = {
            ...envio,
            ficha: { ...envio.ficha, recurso, entrada },
            contexto: { ...envio.contexto, ...extra },
          };
          const valido = d === 0 && m === 0 && t === 0;
          expect(c.simular(peticion) === 'simular').toBe(valido);
          expect(c.traza).toHaveLength(valido ? 1 : 0);
          probados++;
          if (valido) correctos++;
        }
  }
  expect([probados, correctos]).toEqual([300, 2]);
});
