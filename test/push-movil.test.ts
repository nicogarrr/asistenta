import {
  createDecipheriv,
  createECDH,
  createHmac,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  verify as verificar,
} from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderOnboardingHtml, renderOnboardingScript } from '../src/webui/onboarding.js';
import { endpointValido, ServicioPush } from '../src/webui/push.js';
import { renderServiceWorkerPwa } from '../src/webui/pwa.js';
import { startWebUi } from '../src/webui/server.js';

/** Suscripción como la de un navegador: par P-256 propio + secreto auth. */
function suscripcionNavegador(endpoint = 'https://push.example.test/enviar/abc') {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    privada: ecdh.getPrivateKey(),
    json: {
      endpoint,
      keys: {
        p256dh: ecdh.getPublicKey(null, 'uncompressed').toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
      },
    },
  };
}

function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, longitud: number): Buffer {
  const prk = createHmac('sha256', salt).update(ikm).digest();
  const bloques: Buffer[] = [];
  let anterior = Buffer.alloc(0);
  for (let i = 1; Buffer.concat(bloques).length < longitud; i += 1) {
    anterior = createHmac('sha256', prk)
      .update(Buffer.concat([anterior, info, Buffer.from([i])]))
      .digest();
    bloques.push(anterior);
  }
  return Buffer.concat(bloques).subarray(0, longitud);
}

/** Descifra como haría el navegador (RFC 8291): prueba de interoperabilidad. */
function descifrar(privadaUa: Buffer, authB64: string, cuerpo: Buffer): string {
  const salt = cuerpo.subarray(0, 16);
  const idLen = cuerpo[20] as number;
  const asPublica = cuerpo.subarray(21, 21 + idLen);
  const cifrado = cuerpo.subarray(21 + idLen);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(privadaUa);
  const uaPublica = ecdh.getPublicKey(null, 'uncompressed');
  const secreto = ecdh.computeSecret(asPublica);
  const ikm = hkdf(
    Buffer.from(authB64, 'base64url'),
    secreto,
    Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublica, asPublica]),
    32,
  );
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12);
  const descifrador = createDecipheriv('aes-128-gcm', cek, nonce);
  descifrador.setAuthTag(cifrado.subarray(cifrado.length - 16));
  const claro = Buffer.concat([
    descifrador.update(cifrado.subarray(0, cifrado.length - 16)),
    descifrador.final(),
  ]);
  expect(claro[claro.length - 1]).toBe(0x02);
  return claro.subarray(0, claro.length - 1).toString('utf8');
}

describe('push a la PWA (PA_PUSH)', () => {
  it('encendido por defecto; solo PA_PUSH=0 apaga (ni clave, ni fichero, ni envío)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-'));
    for (const env of [{}, { PA_PUSH: '1' }, { PA_PUSH: 'true' }]) {
      const push = new ServicioPush({ stateDir: dir, env });
      expect(push.activo()).toBe(true);
      // Sin suscripción de ningún dispositivo no se manda nada: el permiso
      // sigue siendo del iPhone/móvil, no del flag.
      expect(await push.enviar({ titulo: 'x', cuerpo: 'y' })).toEqual({
        enviadas: 0,
        caducadas: 0,
        fallos: 0,
      });
    }
    const apagado = new ServicioPush({ stateDir: dir, env: { PA_PUSH: '0' } });
    expect(apagado.activo()).toBe(false);
    expect(apagado.clavePublica()).toBeNull();
    expect(apagado.suscribir(suscripcionNavegador().json).ok).toBe(false);
    expect(await apagado.enviar({ titulo: 'x', cuerpo: 'y' })).toEqual({
      enviadas: 0,
      caducadas: 0,
      fallos: 0,
    });
    expect(existsSync(join(dir, 'push.json'))).toBe(false);
  });

  it('encendido: suscribe, cifra el aviso (descifrable por el navegador) y firma VAPID', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-'));
    const navegador = suscripcionNavegador();
    const peticiones: Array<{ url: string; init: RequestInit }> = [];
    const push = new ServicioPush({
      stateDir: dir,
      env: { PA_PUSH: '1', PA_PUSH_CONTACTO: 'mailto:nico@example.test' },
      fetch: (async (url: string, init: RequestInit) => {
        peticiones.push({ url, init });
        return new Response(null, { status: 201 });
      }) as typeof fetch,
    });
    const clave = push.clavePublica();
    expect(clave).toBeTruthy();
    expect(Buffer.from(clave as string, 'base64url').length).toBe(65);
    expect(push.suscribir(navegador.json, 'iPhone').ok).toBe(true);
    // Re-suscribir el mismo endpoint no duplica.
    expect(push.suscribir(navegador.json, 'iPhone').ok).toBe(true);
    expect(push.listar()).toHaveLength(1);
    expect(JSON.stringify(push.listar())).not.toContain('push.example.test');

    const r = await push.enviar({
      titulo: 'Aprobación pendiente',
      cuerpo: 'Asistenta te pregunta algo.',
      url: '/#tarjeta-aprobaciones',
      tag: 'aprobacion',
      urgencia: 'high',
    });
    expect(r).toEqual({ enviadas: 1, caducadas: 0, fallos: 0 });
    expect(peticiones).toHaveLength(1);
    const { url, init } = peticiones[0] as { url: string; init: RequestInit };
    expect(url).toBe(navegador.json.endpoint);
    const cabeceras = init.headers as Record<string, string>;
    expect(cabeceras['Content-Encoding']).toBe('aes128gcm');
    expect(cabeceras.Urgency).toBe('high');
    // JWT VAPID verificable con la clave pública anunciada.
    const auth = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(cabeceras.Authorization ?? '');
    expect(auth?.[2]).toBe(clave);
    const [cab, cuerpoJwt, firma] = (auth?.[1] ?? '').split('.');
    const datos = JSON.parse(Buffer.from(cuerpoJwt as string, 'base64url').toString('utf8'));
    expect(datos.aud).toBe('https://push.example.test');
    expect(datos.sub).toBe('mailto:nico@example.test');
    const pub = Buffer.from(clave as string, 'base64url');
    const clavePublica = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: pub.subarray(1, 33).toString('base64url'),
        y: pub.subarray(33, 65).toString('base64url'),
      },
      format: 'jwk',
    });
    expect(
      verificar(
        'sha256',
        Buffer.from(`${cab}.${cuerpoJwt}`, 'utf8'),
        { key: clavePublica, dsaEncoding: 'ieee-p1363' },
        Buffer.from(firma as string, 'base64url'),
      ),
    ).toBe(true);
    // El cuerpo descifra al aviso exacto, con ruta propia.
    const texto = descifrar(
      navegador.privada,
      navegador.json.keys.auth,
      Buffer.from(init.body as Uint8Array),
    );
    expect(JSON.parse(texto)).toEqual({
      titulo: 'Aprobación pendiente',
      cuerpo: 'Asistenta te pregunta algo.',
      url: '/#tarjeta-aprobaciones',
      tag: 'aprobacion',
    });
    // El fichero de estado no es legible por otros (0600 en POSIX).
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'push.json')).mode & 0o777).toBe(0o600);
    }
    expect(readFileSync(join(dir, 'push.json'), 'utf8')).not.toContain('Aprobación');
  });

  it('410/404 borra la suscripción; un 500 la conserva y se cuenta como fallo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-'));
    const estados = [410, 500];
    const push = new ServicioPush({
      stateDir: dir,
      env: { PA_PUSH: '1' },
      fetch: (async () => new Response(null, { status: estados.shift() ?? 201 })) as typeof fetch,
    });
    push.suscribir(suscripcionNavegador('https://push.example.test/a').json);
    push.suscribir(suscripcionNavegador('https://push.example.test/b').json);
    const r = await push.enviar({ titulo: 'x', cuerpo: 'y' });
    expect(r).toEqual({ enviadas: 0, caducadas: 1, fallos: 1 });
    expect(push.listar()).toHaveLength(1);
  });

  it('endpoint: solo https público; nada de red local ni literales IP', () => {
    expect(endpointValido('https://fcm.googleapis.com/fcm/send/x')).toBe(true);
    expect(endpointValido('http://fcm.googleapis.com/x')).toBe(false);
    expect(endpointValido('https://127.0.0.1/x')).toBe(false);
    expect(endpointValido('https://localhost/x')).toBe(false);
    expect(endpointValido('https://pc.red.ts.net/x')).toBe(false);
    expect(endpointValido('https://usuario:clave@push.example.test/x')).toBe(false);
  });

  it('rutas del panel: con token y flag; apagado responde sin guardar nada', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-'));
    const navegador = suscripcionNavegador();
    let enviados = 0;
    const push = new ServicioPush({
      stateDir: dir,
      env: { PA_PUSH: '1' },
      fetch: (async () => {
        enviados += 1;
        return new Response(null, { status: 201 });
      }) as typeof fetch,
    });
    const deps = {
      token: 'token-de-prueba',
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
      push,
    };
    const servidor = await startWebUi(deps);
    try {
      const sinToken = await fetch(`${servidor.url}/api/push/clave`);
      expect(sinToken.status).toBe(401);
      const cab = { Authorization: 'Bearer token-de-prueba', 'Content-Type': 'application/json' };
      const clave = await (await fetch(`${servidor.url}/api/push/clave`, { headers: cab })).json();
      expect(clave.activo).toBe(true);
      expect(clave.clavePublica).toBeTruthy();
      const alta = await fetch(`${servidor.url}/api/push/suscribir`, {
        method: 'POST',
        headers: cab,
        body: JSON.stringify({ suscripcion: navegador.json, etiqueta: 'iPhone' }),
      });
      expect(alta.status).toBe(200);
      const prueba = await (
        await fetch(`${servidor.url}/api/push/prueba`, {
          method: 'POST',
          headers: cab,
          body: '{}',
        })
      ).json();
      expect(prueba).toMatchObject({ ok: true, enviadas: 1 });
      expect(enviados).toBe(1);
      const sw = await (await fetch(`${servidor.url}/sw.js`)).text();
      expect(sw).toContain("addEventListener('push'");
      expect(sw).toContain("addEventListener('notificationclick'");
    } finally {
      await servidor.close();
    }
  });

  it('el service worker pinta el aviso y la guía trae el botón de activar', () => {
    const sw = renderServiceWorkerPwa();
    expect(sw).toContain('showNotification');
    expect(sw).toContain("indexOf('/api/')");
    const html = renderOnboardingHtml();
    expect(html).toContain('id="guia-push"');
    const script = renderOnboardingScript();
    expect(script).toContain('/api/push/suscribir');
    expect(script).toContain('pushManager.subscribe');
    // La clave VAPID de un par recién generado también es un punto P-256 válido.
    const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    expect(publicKey.export({ format: 'jwk' }).crv).toBe('P-256');
  });
});

describe('aprobaciones → push', () => {
  it('al registrarse una aprobación sale un aviso corto sin la pregunta', async () => {
    const { ApprovalBroker } = await import('../src/approvals/broker.js');
    const { conectarPushAprobaciones } = await import('../src/webui/push.js');
    const dir = mkdtempSync(join(tmpdir(), 'push-'));
    const cuerpos: string[] = [];
    const push = new ServicioPush({
      stateDir: dir,
      env: { PA_PUSH: '1' },
      fetch: (async (_url: string, init: RequestInit) => {
        cuerpos.push(Buffer.from(init.body as Uint8Array).toString('latin1'));
        return new Response(null, { status: 201 });
      }) as typeof fetch,
    });
    const navegador = suscripcionNavegador();
    push.suscribir(navegador.json);
    const broker = new ApprovalBroker();
    const baja = conectarPushAprobaciones(broker, push);
    broker.register({
      tool: 'shell',
      reason: 'motivo interno',
      question: '¿Ejecuto el comando con el dato secreto?',
      resolve: () => {},
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(cuerpos).toHaveLength(1);
    expect(cuerpos[0]).not.toContain('secreto');
    baja();
  });
});
