import { describe, expect, it, vi } from 'vitest';
import {
  ErrorNodo,
  type HelloNodo,
  type InvocacionNodo,
  PairingNodos,
  parseMensajeNodo,
  RegistroNodos,
  type ScopeNodo,
} from '../src/nodos/index.js';

function reloj(inicio = 1_000_000) {
  let ahora = inicio;
  return {
    ahora: () => ahora,
    avanzar: (ms: number) => {
      ahora += ms;
    },
  };
}

function hello(capacidades: HelloNodo['capacidades'] = ['talk', 'camera', 'location']): HelloNodo {
  return {
    tipo: 'hello',
    v: 1,
    nodoId: 'movil-nico',
    nombre: 'Móvil de Nico',
    plataforma: 'ios',
    capacidades,
  };
}

/** Pairing + registro con un nodo ya emparejado y registrado. */
function montaje(opciones: {
  scopes?: ScopeNodo[];
  capacidades?: HelloNodo['capacidades'];
  aprobadorGate?: ConstructorParameters<typeof RegistroNodos>[0]['aprobadorGate'];
  manejador?: (invocacion: InvocacionNodo, signal: AbortSignal) => Promise<unknown>;
  presenciaTtlMs?: number;
}) {
  const r = reloj();
  const pairing = new PairingNodos({ ahora: r.ahora });
  const registro = new RegistroNodos({
    pairing,
    aprobadorGate: opciones.aprobadorGate,
    presenciaTtlMs: opciones.presenciaTtlMs,
    ahora: r.ahora,
  });
  const { codigo } = pairing.emitirCodigo(opciones.scopes ?? ['talk', 'camera', 'location']);
  const { grant, token } = pairing.canjear(codigo, 'movil-nico');
  const manejador = vi.fn(opciones.manejador ?? (async () => ({ ok: true })));
  registro.registrar(hello(opciones.capacidades), token, manejador);
  return { r, pairing, registro, grant, token, manejador };
}

async function codigoError(promesa: Promise<unknown>): Promise<string> {
  try {
    await promesa;
  } catch (error) {
    if (error instanceof ErrorNodo) return error.codigo;
    throw error;
  }
  throw new Error('se esperaba un ErrorNodo y no llegó');
}

function codigoErrorSync(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof ErrorNodo) return error.codigo;
    throw error;
  }
  throw new Error('se esperaba un ErrorNodo y no llegó');
}

describe('protocolo de nodos', () => {
  it('acepta hello/heartbeat/result válidos y deduplica capacidades', () => {
    const mensaje = parseMensajeNodo({
      tipo: 'hello',
      v: 1,
      nodoId: 'reloj-1',
      nombre: 'Reloj',
      plataforma: 'watchos',
      capacidades: ['talk', 'talk', 'notifications'],
    });
    expect(mensaje).toMatchObject({ tipo: 'hello', capacidades: ['talk', 'notifications'] });
    expect(parseMensajeNodo({ tipo: 'heartbeat', v: 1, nodoId: 'reloj-1' }).tipo).toBe('heartbeat');
    expect(
      parseMensajeNodo({ tipo: 'result', v: 1, invocacionId: 'abc', ok: true, datos: 3 }),
    ).toMatchObject({ tipo: 'result', ok: true, datos: 3 });
  });

  it('rechaza versión, capacidad y tipos desconocidos', () => {
    expect(codigoErrorSync(() => parseMensajeNodo({ tipo: 'hello', v: 2 }))).toBe(
      'version-no-soportada',
    );
    expect(
      codigoErrorSync(() =>
        parseMensajeNodo({
          tipo: 'hello',
          v: 1,
          nodoId: 'movil-1',
          nombre: 'Móvil',
          plataforma: 'ios',
          capacidades: ['teletransporte'],
        }),
      ),
    ).toBe('capacidad-desconocida');
    expect(codigoErrorSync(() => parseMensajeNodo({ tipo: 'exec', v: 1 }))).toBe(
      'mensaje-invalido',
    );
    expect(codigoErrorSync(() => parseMensajeNodo('hola'))).toBe('mensaje-invalido');
    expect(
      codigoErrorSync(() =>
        parseMensajeNodo({
          tipo: 'hello',
          v: 1,
          nodoId: 'con espacios',
          nombre: 'Móvil',
          plataforma: 'ios',
          capacidades: ['talk'],
        }),
      ),
    ).toBe('mensaje-invalido');
  });
});

describe('pairing de nodos', () => {
  it('código corto de un solo uso: canjea, da grant con scopes y quema el código', () => {
    const pairing = new PairingNodos();
    const { codigo, scopes } = pairing.emitirCodigo(['talk', 'camera.snapshot']);
    expect(codigo).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(scopes).toEqual(['talk', 'camera.snapshot']);
    // Tecleado en minúsculas y sin guión también vale.
    const { grant, token } = pairing.canjear(codigo.toLowerCase().replace('-', ''), 'movil-nico');
    expect(grant.nodoId).toBe('movil-nico');
    expect(grant.scopes).toEqual(['talk', 'camera.snapshot']);
    expect(token.length).toBeGreaterThan(20);
    expect(pairing.verificarToken(token, 'movil-nico').grantId).toBe(grant.grantId);
    // Un solo uso: el mismo código ya no canjea nada.
    expect(codigoErrorSync(() => pairing.canjear(codigo, 'otro-nodo'))).toBe('pairing-invalido');
    // Ni el código ni el token aparecen en las vistas públicas.
    expect(JSON.stringify(pairing.listarGrants())).not.toContain(token);
  });

  it('caduca, se quema a los cinco intentos y emitir otro invalida el anterior', () => {
    const r = reloj();
    const pairing = new PairingNodos({ ahora: r.ahora });
    const primero = pairing.emitirCodigo(['talk'], { ttlMs: 60_000 });
    const segundo = pairing.emitirCodigo(['talk']);
    expect(codigoErrorSync(() => pairing.canjear(primero.codigo, 'movil-nico'))).toBe(
      'pairing-invalido',
    );
    r.avanzar(5 * 60_000 + 1);
    expect(codigoErrorSync(() => pairing.canjear(segundo.codigo, 'movil-nico'))).toBe(
      'pairing-caducado',
    );

    const quemado = pairing.emitirCodigo(['talk']);
    for (let i = 0; i < 4; i++) {
      expect(codigoErrorSync(() => pairing.canjear('AAAA-AAAA', 'movil-nico'))).toBe(
        'pairing-invalido',
      );
    }
    expect(codigoErrorSync(() => pairing.canjear('AAAA-AAAA', 'movil-nico'))).toBe(
      'pairing-quemado',
    );
    // Ni siquiera el código bueno vale ya.
    expect(codigoErrorSync(() => pairing.canjear(quemado.codigo, 'movil-nico'))).toBe(
      'pairing-invalido',
    );
  });

  it('scopes: pedir menos intersecta, pedir más no amplía y sin intersección deniega', () => {
    const pairing = new PairingNodos();
    const a = pairing.emitirCodigo(['camera', 'talk']);
    const canjeA = pairing.canjear(a.codigo, 'movil-nico', ['camera.snapshot']);
    expect(canjeA.grant.scopes).toEqual(['camera.snapshot']);

    const b = pairing.emitirCodigo(['camera.snapshot']);
    const canjeB = pairing.canjear(b.codigo, 'movil-nico', ['camera', 'location']);
    expect(canjeB.grant.scopes).toEqual(['camera.snapshot']);

    const c = pairing.emitirCodigo(['talk']);
    expect(codigoErrorSync(() => pairing.canjear(c.codigo, 'movil-nico', ['location']))).toBe(
      'sin-scope',
    );
    expect(codigoErrorSync(() => pairing.emitirCodigo(['root' as ScopeNodo]))).toBe(
      'scope-invalido',
    );
    expect(codigoErrorSync(() => pairing.emitirCodigo([]))).toBe('scope-invalido');
  });

  it('grant caduca y revocar corta token y autorización; revocarNodo revoca todos', () => {
    const r = reloj();
    const pairing = new PairingNodos({ ahora: r.ahora });
    const { codigo } = pairing.emitirCodigo(['talk'], { grantTtlMs: 60_000 });
    const { grant, token } = pairing.canjear(codigo, 'movil-nico');
    expect(pairing.autorizarComando(grant.grantId, 'movil-nico', 'talk.speak').grantId).toBe(
      grant.grantId,
    );
    expect(
      codigoErrorSync(() =>
        pairing.autorizarComando(grant.grantId, 'movil-nico', 'camera.snapshot'),
      ),
    ).toBe('sin-scope');
    r.avanzar(60_001);
    expect(codigoErrorSync(() => pairing.verificarToken(token, 'movil-nico'))).toBe(
      'grant-caducado',
    );

    const otro = pairing.emitirCodigo(['talk']);
    const canje = pairing.canjear(otro.codigo, 'movil-nico');
    expect(pairing.revocarNodo('movil-nico')).toBe(1);
    expect(codigoErrorSync(() => pairing.verificarToken(canje.token, 'movil-nico'))).toBe(
      'grant-revocado',
    );
    expect(pairing.revocar(canje.grant.grantId)).toBe(true);
    expect(pairing.revocar('no-existe')).toBe(false);
    // Token de un nodo presentado por otro: denegado.
    const tercero = pairing.emitirCodigo(['talk']);
    const canje3 = pairing.canjear(tercero.codigo, 'movil-nico');
    expect(codigoErrorSync(() => pairing.verificarToken(canje3.token, 'otro-nodo'))).toBe(
      'grant-invalido',
    );
  });
});

describe('registro e invocación de nodos', () => {
  it('registra solo si los scopes cubren lo anunciado e invoca lo no sensible sin Gate', async () => {
    const { registro, manejador } = montaje({});
    expect(registro.listar()).toHaveLength(1);
    expect(registro.disponible('movil-nico')).toBe(true);
    const resultado = await registro.invocar({
      nodoId: 'movil-nico',
      comando: 'talk.speak',
      params: { texto: 'hola' },
      idempotencyKey: 'saludo-1',
    });
    expect(resultado).toMatchObject({
      comando: 'talk.speak',
      datos: { ok: true },
      repetida: false,
    });
    expect(manejador).toHaveBeenCalledTimes(1);
    const invocacion = manejador.mock.calls[0]?.[0] as InvocacionNodo;
    expect(invocacion).toMatchObject({
      tipo: 'invoke',
      v: 1,
      comando: 'talk.speak',
      params: { texto: 'hola' },
      idempotencyKey: 'saludo-1',
    });

    // Anunciar cámara con grant solo de talk deniega el registro entero.
    const pairing = new PairingNodos();
    const registro2 = new RegistroNodos({ pairing });
    const { codigo } = pairing.emitirCodigo(['talk']);
    const { token } = pairing.canjear(codigo, 'movil-nico');
    expect(
      codigoErrorSync(() => registro2.registrar(hello(['talk', 'camera']), token, async () => 1)),
    ).toBe('sin-scope');
    expect(registro2.listar()).toHaveLength(0);
  });

  it('sensible sin Gate, con Gate que deniega o que explota: fail-closed y sin tocar el nodo', async () => {
    for (const aprobadorGate of [
      undefined,
      async () => false,
      async () => {
        throw new Error('telegram caído');
      },
    ]) {
      const { registro, manejador } = montaje({ aprobadorGate });
      expect(
        await codigoError(
          registro.invocar({
            nodoId: 'movil-nico',
            comando: 'camera.snapshot',
            idempotencyKey: 'foto-1',
          }),
        ),
      ).toBe('gate-denegado');
      expect(manejador).not.toHaveBeenCalled();
      // La denegación no consume la clave: con Gate que aprueba, la misma
      // clave puede invocarse de verdad en un registro nuevo.
    }
    const { registro, manejador } = montaje({ aprobadorGate: async () => true });
    const foto = await registro.invocar({
      nodoId: 'movil-nico',
      comando: 'camera.snapshot',
      idempotencyKey: 'foto-1',
    });
    expect(foto.datos).toEqual({ ok: true });
    expect(manejador).toHaveBeenCalledTimes(1);
  });

  it('la Gate ve la invocación exacta y escalar a sensible también pregunta', async () => {
    const solicitudes: unknown[] = [];
    const { registro } = montaje({
      aprobadorGate: async (solicitud) => {
        solicitudes.push(solicitud);
        return true;
      },
    });
    await registro.invocar({
      nodoId: 'movil-nico',
      comando: 'location.get',
      idempotencyKey: 'donde-1',
    });
    await registro.invocar({
      nodoId: 'movil-nico',
      comando: 'talk.speak',
      params: { texto: 'ojo' },
      idempotencyKey: 'aviso-1',
      sensible: true,
    });
    expect(solicitudes).toHaveLength(2);
    expect(solicitudes[0]).toMatchObject({
      nodoId: 'movil-nico',
      comando: 'location.get',
      idempotencyKey: 'donde-1',
    });
    expect(solicitudes[1]).toMatchObject({ comando: 'talk.speak', params: { texto: 'ojo' } });
  });

  it('idempotencia: repetir no re-ejecuta, en paralelo comparte y otra huella es conflicto', async () => {
    let entregas = 0;
    const { registro } = montaje({
      manejador: async () => {
        entregas += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { entregas };
      },
    });
    const peticion = {
      nodoId: 'movil-nico',
      comando: 'talk.speak' as const,
      params: { texto: 'hola' },
      idempotencyKey: 'saludo-1',
    };
    const [a, b] = await Promise.all([registro.invocar(peticion), registro.invocar(peticion)]);
    expect(entregas).toBe(1);
    expect([a.repetida, b.repetida].sort()).toEqual([false, true]);
    const c = await registro.invocar(peticion);
    expect(c).toMatchObject({ repetida: true, datos: { entregas: 1 } });
    expect(entregas).toBe(1);
    expect(await codigoError(registro.invocar({ ...peticion, params: { texto: 'otro' } }))).toBe(
      'idempotencia-conflicto',
    );
    expect(await codigoError(registro.invocar({ ...peticion, idempotencyKey: '  ' }))).toBe(
      'params-invalidos',
    );
  });

  it('timeout aborta, queda registrado y la misma clave no re-ejecuta a ciegas', async () => {
    let entregas = 0;
    let abortado = false;
    const { registro } = montaje({
      manejador: async (_invocacion, signal) => {
        entregas += 1;
        await new Promise((resolve) => setTimeout(resolve, 300));
        abortado = signal.aborted;
        return { tarde: true };
      },
    });
    const peticion = {
      nodoId: 'movil-nico',
      comando: 'talk.speak' as const,
      params: { texto: 'hola' },
      idempotencyKey: 'lento-1',
      timeoutMs: 100,
    };
    expect(await codigoError(registro.invocar(peticion))).toBe('timeout');
    expect(await codigoError(registro.invocar(peticion))).toBe('timeout');
    expect(entregas).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(abortado).toBe(true);
    expect(
      await codigoError(registro.invocar({ ...peticion, idempotencyKey: 'x', timeoutMs: 5 })),
    ).toBe('params-invalidos');
  });

  it('presencia caducada, nodo desconocido, capacidad no anunciada y grant revocado cortan', async () => {
    const { r, pairing, registro, grant, manejador } = montaje({ presenciaTtlMs: 30_000 });
    expect(
      await codigoError(
        registro.invocar({ nodoId: 'fantasma', comando: 'talk.speak', idempotencyKey: 'a' }),
      ),
    ).toBe('nodo-no-registrado');
    expect(
      await codigoError(
        registro.invocar({ nodoId: 'movil-nico', comando: 'canvas.present', idempotencyKey: 'b' }),
      ),
    ).toBe('capacidad-desconocida');
    r.avanzar(30_001);
    expect(registro.disponible('movil-nico')).toBe(false);
    expect(
      await codigoError(
        registro.invocar({ nodoId: 'movil-nico', comando: 'talk.speak', idempotencyKey: 'c' }),
      ),
    ).toBe('nodo-no-disponible');
    expect(registro.heartbeat('movil-nico')).toBe(true);
    expect(registro.heartbeat('fantasma')).toBe(false);
    pairing.revocar(grant.grantId);
    expect(
      await codigoError(
        registro.invocar({ nodoId: 'movil-nico', comando: 'talk.speak', idempotencyKey: 'd' }),
      ),
    ).toBe('grant-revocado');
    expect(manejador).not.toHaveBeenCalled();
    expect(registro.desregistrar('movil-nico')).toBe(true);
    expect(registro.listar()).toHaveLength(0);
  });

  it('scope de comando concreto: registra la capacidad pero solo invoca ese comando', async () => {
    const { registro } = montaje({
      scopes: ['camera.snapshot'],
      capacidades: ['camera'],
      aprobadorGate: async () => true,
    });
    const foto = await registro.invocar({
      nodoId: 'movil-nico',
      comando: 'camera.snapshot',
      idempotencyKey: 'foto-1',
    });
    expect(foto.datos).toEqual({ ok: true });
    expect(
      await codigoError(
        registro.invocar({
          nodoId: 'movil-nico',
          comando: 'camera.clip',
          idempotencyKey: 'clip-1',
        }),
      ),
    ).toBe('sin-scope');
  });

  it('error del nodo se envuelve y params no serializables se rechazan antes de entregar', async () => {
    const { registro, manejador } = montaje({
      manejador: async () => {
        throw new Error('cámara ocupada');
      },
      aprobadorGate: async () => true,
    });
    await expect(
      registro.invocar({ nodoId: 'movil-nico', comando: 'camera.snapshot', idempotencyKey: 'f1' }),
    ).rejects.toMatchObject({ codigo: 'error-nodo' });
    const circular: Record<string, unknown> = {};
    circular.yo = circular;
    expect(
      await codigoError(
        registro.invocar({
          nodoId: 'movil-nico',
          comando: 'talk.speak',
          params: circular,
          idempotencyKey: 'f2',
        }),
      ),
    ).toBe('params-invalidos');
    expect(manejador).toHaveBeenCalledTimes(1);
  });
});
