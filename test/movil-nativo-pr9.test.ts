import { generateKeyPairSync, verify as verificar } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  dispositivoNativoValido,
  jwtApns,
  payloadApns,
  payloadFcm,
  pushNativoActivo,
  ServicioPushNativo,
} from '../src/movil/push-nativo.js';
import { avisoLlamadaPush, ServicioPush } from '../src/webui/push.js';
import { startWebUi } from '../src/webui/server.js';

const TOKEN_APNS = 'a'.repeat(64);
const TOKEN_VOIP = 'b'.repeat(64);
const TOKEN_FCM = `fcm-token_${'x'.repeat(40)}`;

function claveP8() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    pem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    publicKey,
  };
}

function envApns(pem: string) {
  return {
    PA_PUSH_NATIVO: '1',
    PA_APNS_CLAVE_P8: '/fuera-del-repo/clave.p8',
    PA_APNS_KEY_ID: 'ABC123DEFG',
    PA_APNS_TEAM_ID: 'TEAM123456',
    _pem: pem,
  };
}

describe('push nativo APNs/FCM (PA_PUSH_NATIVO)', () => {
  it('apagado salvo 1 exacto: ni fichero, ni registro, ni red', async () => {
    expect(pushNativoActivo({})).toBe(false);
    expect(pushNativoActivo({ PA_PUSH_NATIVO: 'true' })).toBe(false);
    expect(pushNativoActivo({ PA_PUSH_NATIVO: '1' })).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'push-nativo-'));
    let red = 0;
    const servicio = new ServicioPushNativo({
      stateDir: dir,
      env: {},
      transporteApns: async () => {
        red += 1;
        return { status: 200, body: '' };
      },
    });
    expect(servicio.registrar({ tipo: 'apns', token: TOKEN_APNS }).ok).toBe(false);
    expect(await servicio.enviar(avisoLlamadaPush())).toMatchObject({ enviadas: 0 });
    expect(red).toBe(0);
    expect(existsSync(join(dir, 'push-nativo.json'))).toBe(false);
    expect(servicio.estado()).toMatchObject({ activo: false, dispositivos: [] });
  });

  it('encendido sin credenciales: registra (0600) pero no manda nada', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-nativo-'));
    const servicio = new ServicioPushNativo({ stateDir: dir, env: { PA_PUSH_NATIVO: '1' } });
    expect(servicio.registrar({ tipo: 'apns-voip', token: TOKEN_VOIP }, 'iPhone').ok).toBe(true);
    expect(servicio.registrar({ tipo: 'fcm', token: TOKEN_FCM }, 'Android').ok).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'push-nativo.json')).mode & 0o777).toBe(0o600);
    }
    const r = await servicio.enviar(avisoLlamadaPush('Asistenta', 'La pastilla'));
    expect(r).toMatchObject({ enviadas: 0, fallos: 0, sinCredenciales: 2 });
    // El estado nunca enseña tokens.
    expect(JSON.stringify(servicio.estado())).not.toContain(TOKEN_VOIP);
    expect(servicio.estado()).toMatchObject({
      activo: true,
      apnsConfigurado: false,
      fcmConfigurado: false,
    });
  });

  it('validación de tokens por plataforma', () => {
    expect(dispositivoNativoValido({ tipo: 'apns', token: TOKEN_APNS })).toBeTruthy();
    expect(dispositivoNativoValido({ tipo: 'apns', token: 'no-es-hex' })).toBeNull();
    expect(dispositivoNativoValido({ tipo: 'fcm', token: TOKEN_FCM })).toBeTruthy();
    expect(dispositivoNativoValido({ tipo: 'fcm', token: 'con espacios mal' })).toBeNull();
    expect(dispositivoNativoValido({ tipo: 'web', token: TOKEN_APNS })).toBeNull();
  });

  it('llamada iOS va por VoIP (topic .voip, sin alerta) y JWT ES256 válido', async () => {
    const { pem, publicKey } = claveP8();
    const jwt = jwtApns(pem, 'ABC123DEFG', 'TEAM123456', 1_700_000_000_000);
    const [cab, cuerpo, firma] = jwt.split('.');
    expect(JSON.parse(Buffer.from(cab ?? '', 'base64url').toString())).toMatchObject({
      alg: 'ES256',
      kid: 'ABC123DEFG',
    });
    expect(JSON.parse(Buffer.from(cuerpo ?? '', 'base64url').toString())).toMatchObject({
      iss: 'TEAM123456',
    });
    expect(
      verificar(
        'sha256',
        Buffer.from(`${cab}.${cuerpo}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(firma ?? '', 'base64url'),
      ),
    ).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), 'push-nativo-'));
    const peticiones: Array<{
      host: string;
      path: string;
      headers: Record<string, string>;
      body: string;
    }> = [];
    const servicio = new ServicioPushNativo({
      stateDir: dir,
      env: envApns(pem),
      leerFichero: () => pem,
      transporteApns: async (p) => {
        peticiones.push(p);
        return { status: 200, body: '' };
      },
    });
    servicio.registrar({ tipo: 'apns', token: TOKEN_APNS });
    servicio.registrar({ tipo: 'apns-voip', token: TOKEN_VOIP });
    const r = await servicio.enviar(avisoLlamadaPush('Asistenta', 'La pastilla'));
    expect(r.enviadas).toBe(1);
    expect(peticiones).toHaveLength(1);
    expect(peticiones[0]?.host).toBe('api.sandbox.push.apple.com');
    expect(peticiones[0]?.path).toBe(`/3/device/${TOKEN_VOIP}`);
    expect(peticiones[0]?.headers['apns-topic']).toBe('es.asistenta.app.voip');
    expect(peticiones[0]?.headers['apns-push-type']).toBe('voip');
    const cuerpoVoip = JSON.parse(peticiones[0]?.body ?? '{}');
    expect(cuerpoVoip).toMatchObject({ tipo: 'llamada', url: '/voz?llamar=1' });
    expect(cuerpoVoip.aps).toBeUndefined();
    // Aviso normal: solo alerta, nunca VoIP.
    peticiones.length = 0;
    await servicio.enviar({ titulo: 'Aprobación', cuerpo: 'Toca para decidir', tag: 'aprobacion' });
    expect(peticiones).toHaveLength(1);
    expect(peticiones[0]?.headers['apns-push-type']).toBe('alert');
    expect(JSON.parse(peticiones[0]?.body ?? '{}').aps.alert.title).toBe('Aprobación');
  });

  it('sin token VoIP, la llamada iOS cae a alerta con categoría LLAMADA; 410 poda', async () => {
    const { pem } = claveP8();
    const dir = mkdtempSync(join(tmpdir(), 'push-nativo-'));
    const servicio = new ServicioPushNativo({
      stateDir: dir,
      env: { ...envApns(pem), PA_APNS_ENTORNO: 'produccion' },
      leerFichero: () => pem,
      transporteApns: async (p) => {
        expect(p.host).toBe('api.push.apple.com');
        expect(JSON.parse(p.body).aps.category).toBe('LLAMADA');
        return { status: 410, body: '{"reason":"Unregistered"}' };
      },
    });
    servicio.registrar({ tipo: 'apns', token: TOKEN_APNS });
    const r = await servicio.enviar(avisoLlamadaPush());
    expect(r).toMatchObject({ enviadas: 0, caducadas: 1 });
    expect(servicio.estado().dispositivos).toHaveLength(0);
  });

  it('FCM: OAuth2 de cuenta de servicio, llamada solo-data y poda UNREGISTERED', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const cuenta = JSON.stringify({
      project_id: 'asistenta-prueba',
      client_email: 'push@asistenta-prueba.iam.gserviceaccount.com',
      private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    });
    const dir = mkdtempSync(join(tmpdir(), 'push-nativo-'));
    const llamadas: Array<{ url: string; body: string }> = [];
    let enviarStatus = 200;
    const servicio = new ServicioPushNativo({
      stateDir: dir,
      env: { PA_PUSH_NATIVO: '1', PA_FCM_CUENTA_SERVICIO: '/fuera/cuenta.json' },
      leerFichero: () => cuenta,
      fetch: (async (url: string, init?: { body?: string }) => {
        llamadas.push({ url: String(url), body: String(init?.body ?? '') });
        if (String(url).includes('oauth2.googleapis.com')) {
          return Response.json({ access_token: 'token-oauth', expires_in: 3600 });
        }
        return enviarStatus === 200
          ? Response.json({ name: 'projects/x/messages/1' })
          : Response.json({ error: { status: 'UNREGISTERED' } }, { status: enviarStatus });
      }) as typeof fetch,
    });
    servicio.registrar({ tipo: 'fcm', token: TOKEN_FCM });
    const r = await servicio.enviar(avisoLlamadaPush('Asistenta', 'La pastilla'));
    expect(r.enviadas).toBe(1);
    const envio = llamadas.find((l) => l.url.includes('fcm.googleapis.com'));
    expect(envio?.url).toContain('/v1/projects/asistenta-prueba/messages:send');
    const mensaje = JSON.parse(envio?.body ?? '{}').message;
    expect(mensaje.notification).toBeUndefined();
    expect(mensaje.android).toMatchObject({ priority: 'high' });
    expect(mensaje.data).toMatchObject({ tipo: 'llamada', url: '/voz?llamar=1' });
    enviarStatus = 404;
    const r2 = await servicio.enviar(avisoLlamadaPush());
    expect(r2).toMatchObject({ caducadas: 1 });
    expect(servicio.estado().dispositivos).toHaveLength(0);
    // Payload de aviso normal sí lleva notificación y canal.
    const aviso = payloadFcm({ titulo: 'Hola', cuerpo: 'Qué tal' }, TOKEN_FCM, 'id-1');
    expect(aviso.message.notification?.title).toBe('Hola');
    expect(payloadApns({ titulo: 'Hola', cuerpo: 'Qué tal' }, 'apns', 'id-1')).toMatchObject({
      tipo: 'aviso',
    });
  });

  it('ServicioPush suma el nativo y PA_PUSH=0 apaga también el nativo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-nativo-'));
    let nativos = 0;
    const nativo = {
      enviar: async () => {
        nativos += 1;
        return { enviadas: 1, caducadas: 0, fallos: 0 };
      },
    };
    const encendido = new ServicioPush({ stateDir: dir, env: {}, nativo });
    expect((await encendido.enviar(avisoLlamadaPush())).enviadas).toBe(1);
    const apagado = new ServicioPush({ stateDir: dir, env: { PA_PUSH: '0' }, nativo });
    expect((await apagado.enviar(avisoLlamadaPush())).enviadas).toBe(0);
    expect(nativos).toBe(1);
  });

  it('rutas del panel: estado sin tokens, registro con token y flag', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'push-nativo-'));
    const pushNativo = new ServicioPushNativo({ stateDir: dir, env: { PA_PUSH_NATIVO: '1' } });
    const deps = {
      token: 'token-prueba',
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({}),
      pushNativo,
    };
    const servidor = await startWebUi(deps);
    try {
      expect((await fetch(`${servidor.url}/api/push/nativo`)).status).toBe(401);
      const cab = { Authorization: 'Bearer token-prueba', 'Content-Type': 'application/json' };
      const alta = await fetch(`${servidor.url}/api/push/nativo/registrar`, {
        method: 'POST',
        headers: cab,
        body: JSON.stringify({
          dispositivo: { tipo: 'apns-voip', token: TOKEN_VOIP },
          etiqueta: 'iPhone',
        }),
      });
      expect(alta.status).toBe(200);
      const estado = await (
        await fetch(`${servidor.url}/api/push/nativo`, { headers: cab })
      ).json();
      expect(estado).toMatchObject({ activo: true, apnsConfigurado: false });
      expect(JSON.stringify(estado)).not.toContain(TOKEN_VOIP);
      const mala = await fetch(`${servidor.url}/api/push/nativo/registrar`, {
        method: 'POST',
        headers: cab,
        body: JSON.stringify({ dispositivo: { tipo: 'apns', token: 'mal' } }),
      });
      expect(mala.status).toBe(400);
    } finally {
      await servidor.close();
    }
  });
});

describe('proyectos nativos versionados (estructura, sin compilar)', () => {
  const leer = (ruta: string) => readFileSync(join(process.cwd(), ruta), 'utf8');

  it('Android: manifiesto, ConnectionService, FullScreenIntent y Bluetooth', () => {
    const manifiesto = leer('movil/android/app/src/main/AndroidManifest.xml');
    for (const trozo of [
      'android:scheme="asistenta"',
      'RECORD_AUDIO',
      'MANAGE_OWN_CALLS',
      'USE_FULL_SCREEN_INTENT',
      'BLUETOOTH_CONNECT',
      'BIND_TELECOM_CONNECTION_SERVICE',
      'AsistentaMessagingService',
    ]) {
      expect(manifiesto).toContain(trozo);
    }
    expect(
      leer('movil/android/app/src/main/java/es/asistenta/app/PresentadorLlamada.java'),
    ).toContain('setFullScreenIntent');
    expect(leer('movil/android/app/src/main/java/es/asistenta/app/AudioBluetooth.java')).toContain(
      'setCommunicationDevice',
    );
    expect(existsSync(join(process.cwd(), 'movil/android/gradlew'))).toBe(true);
  });

  it('iOS: CallKit/PushKit, entitlements, deep-link y permisos en Info.plist', () => {
    const swift = leer('movil/ios/App/App/AsistentaLlamada.swift');
    expect(swift).toContain('PKPushRegistry');
    expect(swift).toContain('reportNewIncomingCall');
    expect(swift).toContain('allowBluetooth');
    expect(leer('movil/ios/App/App/App.entitlements')).toContain('aps-environment');
    const plist = leer('movil/ios/App/App/Info.plist');
    expect(plist).toContain('<string>asistenta</string>');
    expect(plist).toContain('NSMicrophoneUsageDescription');
    expect(plist).toContain('<string>voip</string>');
    const proyecto = leer('movil/ios/App/App.xcodeproj/project.pbxproj');
    expect(proyecto).toContain('AsistentaLlamada.swift in Sources');
    expect(proyecto).toContain('CODE_SIGN_ENTITLEMENTS = App/App.entitlements');
  });

  it('cáscara y guía registran tokens solo con sesión del panel', () => {
    const www = leer('movil/www/index.html');
    expect(www).toContain('AsistentaLlamada');
    expect(www).toContain('activar-nativo');
    const guia = leer('src/webui/onboarding.ts');
    expect(guia).toContain('/api/push/nativo/registrar');
    expect(guia).toContain('asistenta://llamar');
  });
});
