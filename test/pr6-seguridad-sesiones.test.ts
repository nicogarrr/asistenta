import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { renderSecurityAudit, snapshotFromEnv } from '../src/onboarding/security-audit.js';
import { renderMiniAppScript } from '../src/webui/miniapp.js';
import { renderPage } from '../src/webui/page.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';
import { cookieSesion, LimiteFallos, SesionesWeb } from '../src/webui/sesion.js';
import { renderVozPage } from '../src/webui/voz-page.js';

// PR6 seguridad: sesiones web por cookie HttpOnly tras intercambio (el token
// maestro ya no vive en URL ni localStorage), rate-limit anti fuerza bruta
// con auditoría de 401/429, y sandbox visible en panel/doctor/auditoría.
const TOKEN = 'token-maestro-de-prueba-0123456789abcdef';

interface Audit {
  action: string;
  target: string;
  detail?: string;
}

async function arrancar(extra: Partial<WebUiDeps> = {}) {
  const audits: Audit[] = [];
  const ui = await startWebUi({
    token: TOKEN,
    status: () => ({ ok: true, seguridad: { sandboxShell: 'off' } }),
    sessions: () => [],
    memory: () => [],
    auditVerify: () => ({ ok: true }),
    panelAudit: (action, target, detail) => audits.push({ action, target, detail }),
    ...extra,
  });
  return { ui, audits, base: ui.url };
}

async function canjear(base: string, token: string) {
  return fetch(`${base}/api/sesion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Asistenta-Panel': '1' },
    body: JSON.stringify({ token }),
  });
}

function cookieDe(res: Response): string {
  const set = res.headers.get('set-cookie') ?? '';
  return set.split(';')[0] ?? '';
}

describe('sesion.ts: cookie y límites', () => {
  it('la cookie es HttpOnly, SameSite=Strict, Secure y con caducidad', () => {
    const c = cookieSesion('valor-opaco', { secure: true });
    expect(c).toContain('pa_sesion=valor-opaco');
    expect(c).toContain('HttpOnly');
    expect(c).toContain('SameSite=Strict');
    expect(c).toContain('Secure');
    expect(c).toContain('Path=/');
    expect(c).toContain('Max-Age=2592000');
    // Mini App enmarcada cross-site: None siempre con Secure.
    expect(cookieSesion('v', { secure: false, crossSite: true })).toContain('SameSite=None');
    expect(cookieSesion('v', { secure: false, crossSite: true })).toContain('Secure');
  });

  it('la sesión caduca, se revoca y no vale una inventada', () => {
    const sesiones = new SesionesWeb(60);
    const valor = sesiones.crear(1_000);
    expect(sesiones.valida(`pa_sesion=${valor}`, 2_000)).toBe(true);
    expect(sesiones.valida('pa_sesion=inventada', 2_000)).toBe(false);
    expect(sesiones.valida(undefined, 2_000)).toBe(false);
    expect(sesiones.valida(`pa_sesion=${valor}`, 1_000 + 61_000)).toBe(false);
    const otra = sesiones.crear(1_000);
    expect(sesiones.revocar(`pa_sesion=${otra}`)).toBe(true);
    expect(sesiones.valida(`pa_sesion=${otra}`, 2_000)).toBe(false);
  });

  it('el límite bloquea a los 10 fallos y no se alarga reintentando', () => {
    const limite = new LimiteFallos(10, 300_000);
    for (let i = 0; i < 9; i += 1) expect(limite.registrarFallo('1.2.3.4', i)).toBeNull();
    expect(limite.registrarFallo('1.2.3.4', 9)).toBeGreaterThan(0);
    const retry = limite.bloqueada('1.2.3.4', 10);
    expect(retry).not.toBeNull();
    // Reintentos durante el bloqueo: mismo Retry-After decreciente, sin alargar.
    limite.registrarFallo('1.2.3.4', 100_000);
    expect(limite.bloqueada('1.2.3.4', 300_001)).toBeNull();
    expect(limite.bloqueada('5.6.7.8', 10)).toBeNull();
  });
});

describe('intercambio token -> cookie', () => {
  it('canjea, entra por cookie, CSRF en mutaciones y logout revoca', async () => {
    const { ui, base } = await arrancar();
    try {
      const res = await canjear(base, TOKEN);
      expect(res.status).toBe(200);
      const setCookie = res.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Strict');
      expect(setCookie).toContain('Secure');
      const body = await res.text();
      expect(body).not.toContain(TOKEN);
      const cookie = cookieDe(res);
      expect(cookie.startsWith('pa_sesion=')).toBe(true);
      expect(cookie).not.toContain(TOKEN);

      const estado = await fetch(`${base}/api/status`, { headers: { Cookie: cookie } });
      expect(estado.status).toBe(200);

      // Mutación solo con cookie y sin cabecera propia: 403 CSRF.
      const csrf = await fetch(`${base}/api/goals/x/pausar`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(csrf.status).toBe(403);
      expect(await csrf.text()).toContain('cabecera del panel');
      // Con cabecera pasa la puerta CSRF (falla después: edición apagada).
      const conCabecera = await fetch(`${base}/api/goals/x/pausar`, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Asistenta-Panel': '1' },
        body: '{}',
      });
      expect(conCabecera.status).toBe(403);
      expect(await conCabecera.text()).not.toContain('cabecera del panel');

      // Bearer sigue valiendo para atajos/scripts, y ?token= nunca.
      const bearer = await fetch(`${base}/api/status`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(bearer.status).toBe(200);
      const enUrl = await fetch(`${base}/api/status?token=${TOKEN}`);
      expect(enUrl.status).toBe(401);

      const salir = await fetch(`${base}/api/sesion`, {
        method: 'DELETE',
        headers: { Cookie: cookie, 'X-Asistenta-Panel': '1' },
      });
      expect(salir.status).toBe(200);
      expect(salir.headers.get('set-cookie')).toContain('Max-Age=0');
      const despues = await fetch(`${base}/api/status`, { headers: { Cookie: cookie } });
      expect(despues.status).toBe(401);
    } finally {
      await ui.close();
    }
  });

  it('token malo: 401 auditado sin secreto; a los 10, 429 con Retry-After', async () => {
    const { ui, base, audits } = await arrancar();
    try {
      // Sesión buena previa: el bloqueo del intercambio no la echa.
      const buena = await canjear(base, TOKEN);
      const cookie = cookieDe(buena);
      let ultimo: Response | null = null;
      for (let i = 0; i < 10; i += 1) {
        ultimo = await canjear(base, `malo-${i}-secreto-que-no-debe-salir`);
      }
      expect(ultimo?.status).toBe(429);
      expect(Number(ultimo?.headers.get('retry-after'))).toBeGreaterThan(0);
      // Ni con el token bueno se entra por el intercambio bloqueado...
      expect((await canjear(base, TOKEN)).status).toBe(429);
      // ...pero la cookie viva y el Bearer (cubo aparte) siguen entrando.
      expect((await fetch(`${base}/api/status`, { headers: { Cookie: cookie } })).status).toBe(200);
      expect(
        (
          await fetch(`${base}/api/status`, {
            headers: { Authorization: `Bearer ${TOKEN}` },
          })
        ).status,
      ).toBe(200);
      const rechazos = audits.filter((a) => a.action === 'webui:401' || a.action === 'webui:429');
      expect(rechazos.length).toBeGreaterThan(0);
      expect(rechazos.some((a) => a.target === '/api/sesion')).toBe(true);
      expect(JSON.stringify(audits)).not.toContain('secreto-que-no-debe-salir');
      expect(JSON.stringify(audits)).not.toContain(TOKEN);
    } finally {
      await ui.close();
    }
  });

  it('Bearer malo repetido bloquea ese cubo, no el intercambio ni la cookie', async () => {
    const { ui, base, audits } = await arrancar();
    try {
      let ultimo: Response | null = null;
      for (let i = 0; i < 10; i += 1) {
        ultimo = await fetch(`${base}/api/status`, {
          headers: { Authorization: 'Bearer adivinado' },
        });
      }
      expect(ultimo?.status).toBe(429);
      expect(Number(ultimo?.headers.get('retry-after'))).toBeGreaterThan(0);
      const canje = await canjear(base, TOKEN);
      expect(canje.status).toBe(200);
      const cookie = cookieDe(canje);
      expect((await fetch(`${base}/api/status`, { headers: { Cookie: cookie } })).status).toBe(200);
      expect(audits.some((a) => a.action === 'webui:429' && a.target === '/api/status')).toBe(true);
    } finally {
      await ui.close();
    }
  });
});

describe('miniapp: cookie sin token', () => {
  it('firma buena entrega cookie y {ok:true}; enmarcada https, SameSite=None', async () => {
    const { ui, base } = await arrancar({ miniApp: async (d) => d === 'firma-buena' });
    try {
      const res = await fetch(`${base}/api/miniapp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Asistenta-Panel': '1' },
        body: JSON.stringify({ initData: 'firma-buena' }),
      });
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).not.toContain(TOKEN);
      expect(JSON.parse(body)).toEqual({ ok: true });
      const cookie = cookieDe(res);
      expect((await fetch(`${base}/api/status`, { headers: { Cookie: cookie } })).status).toBe(200);

      const enmarcada = await fetch(`${base}/api/miniapp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Asistenta-Panel': '1',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ initData: 'firma-buena', enmarcado: true }),
      });
      expect(enmarcada.headers.get('set-cookie')).toContain('SameSite=None');
      expect(enmarcada.headers.get('set-cookie')).toContain('Secure');
      expect(enmarcada.headers.get('set-cookie')).toContain('HttpOnly');
    } finally {
      await ui.close();
    }
  });

  it('firma mala repetida: 401 auditado y 429 a los 10', async () => {
    const { ui, base, audits } = await arrancar({ miniApp: async () => false });
    try {
      let ultimo: Response | null = null;
      for (let i = 0; i < 10; i += 1) {
        ultimo = await fetch(`${base}/api/miniapp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Asistenta-Panel': '1' },
          body: JSON.stringify({ initData: 'firma-mala' }),
        });
      }
      expect(ultimo?.status).toBe(429);
      expect(audits.some((a) => a.target === '/api/miniapp')).toBe(true);
    } finally {
      await ui.close();
    }
  });
});

describe('gateway /app con cookie', () => {
  it('entra sin token presentado si la cookie es válida; el fallo se audita', async () => {
    const { ui, base, audits } = await arrancar();
    try {
      const canje = await canjear(base, TOKEN);
      const cookie = cookieDe(canje);
      const wsBase = base.replace('http://', 'ws://');

      const conectar = (headers: Record<string, string>, auth: Record<string, unknown>) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const socket = new WebSocket(`${wsBase}/app`, { headers });
          const timer = setTimeout(() => reject(new Error('timeout gateway')), 5_000);
          socket.on('message', (data) => {
            const frame = JSON.parse(data.toString()) as Record<string, unknown>;
            if (frame.type === 'event' && frame.event === 'connect.challenge') {
              const payload = frame.payload as { nonce?: string };
              socket.send(
                JSON.stringify({
                  type: 'req',
                  id: 'c1',
                  method: 'connect',
                  params: {
                    minProtocol: 4,
                    maxProtocol: 4,
                    client: { id: 'test', mode: 'webchat' },
                    role: 'operator',
                    scopes: ['operator.read'],
                    device: { id: 'd1', nonce: payload.nonce },
                    auth,
                  },
                }),
              );
            } else if (frame.type === 'res' && frame.id === 'c1') {
              clearTimeout(timer);
              socket.close();
              resolve(frame);
            }
          });
          socket.on('error', reject);
        });

      const porCookie = await conectar({ Cookie: cookie }, {});
      expect(porCookie.ok).toBe(true);
      const malo = await conectar({}, { token: 'adivinado' });
      expect(malo.ok).toBe(false);
      expect(audits.some((a) => a.target === '/app/ws' && a.action === 'webui:401')).toBe(true);
      expect(JSON.stringify(audits)).not.toContain('adivinado');
    } finally {
      await ui.close();
    }
  });
});

describe('páginas: sin token maestro guardado ni en URL', () => {
  it('panel, voz y miniapp canjean por cookie y no guardan el token', () => {
    for (const html of [renderPage(), renderVozPage(), renderMiniAppScript()]) {
      expect(html).not.toContain('localStorage.setItem(CLAVE,');
      expect(html).not.toContain("setItem('asistenta.webui.token'");
      expect(html).not.toContain("'Bearer ' + token");
      expect(html).not.toContain('d.token');
      expect(html).not.toContain("'?token=' +");
    }
    expect(renderPage()).toContain('/api/sesion');
    expect(renderVozPage()).toContain('/api/sesion');
    const movil = readFileSync(new URL('../movil/www/index.html', import.meta.url), 'utf8');
    expect(movil).toContain('#paToken=');
    expect(movil).not.toContain("'?token='");
  });

  it('sandbox visible: auditoría lo señala y el estado del panel lo lleva', () => {
    const snapshot = snapshotFromEnv({ PA_SHELL_SANDBOX: 'off' });
    expect(renderSecurityAudit(snapshot)).toContain('sandbox-off');
    // Troceo PR5: sandboxDoctorLines lo usa doctorCommand en comandos-locales; el resto sigue en cli.ts.
    const cli =
      readFileSync(new URL('../src/cli.ts', import.meta.url), 'utf8') +
      readFileSync(new URL('../src/daemon/comandos-locales.ts', import.meta.url), 'utf8');
    expect(cli).toContain('sandboxShell');
    expect(cli).toContain('sandboxDoctorLines');
    expect(cli).toContain('securityAuditCommand');
  });
});
