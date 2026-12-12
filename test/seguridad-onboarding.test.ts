import { describe, expect, it } from 'vitest';
import { iniciarCommand } from '../src/iniciar.js';
import {
  decisionSensiblePermitida,
  onboardingGuiadoOn,
  pasosPrimerUso,
  renderPrimerUso,
} from '../src/onboarding/primer-uso.js';
import type { PreflightCheck, PreflightDeps } from '../src/preflight.js';

const check = (id: string, status: PreflightCheck['status'], detail = ''): PreflightCheck => ({
  id,
  label: id,
  status,
  detail,
});

describe('primer uso guiado (seguridad + onboarding)', () => {
  it('tras flag apagado por defecto; solo se enciende a propósito', () => {
    expect(onboardingGuiadoOn({})).toBe(false);
    expect(onboardingGuiadoOn({ PA_ONBOARDING_GUIADO: '0' })).toBe(false);
    expect(onboardingGuiadoOn({ PA_ONBOARDING_GUIADO: '1' })).toBe(true);
    expect(onboardingGuiadoOn({ PA_ONBOARDING_GUIADO: 'sí' })).toBe(true);
  });

  it('una tarjeta sensible o de pago solo admite «una vez» o «denegar»', () => {
    expect(decisionSensiblePermitida('once')).toBe(true);
    expect(decisionSensiblePermitida('deny')).toBe(true);
    expect(decisionSensiblePermitida('session')).toBe(false);
    expect(decisionSensiblePermitida('always')).toBe(false);
    expect(decisionSensiblePermitida('')).toBe(false);
  });

  it('los pasos salen de las comprobaciones, en orden y sin copiar su detalle', () => {
    const checks = [
      check('vault', 'fallo', 'detalle-con-secreto-falso'),
      check('modelo', 'fallo'),
      check('telegram', 'fallo'),
      check('dueno', 'aviso', '123456789'),
      check('correo', 'info'),
    ];
    expect(pasosPrimerUso(checks).map((p) => p.id)).toEqual([
      'vault',
      'modelo',
      'telegram',
      'dueno',
      'aprobaciones',
    ]);
    const texto = renderPrimerUso(checks);
    expect(texto).not.toContain('detalle-con-secreto-falso');
    expect(texto).not.toContain('123456789');
    expect(texto).toContain('no se crea ninguna cuenta nueva');
    expect(texto).toContain('pa vault set-stdin telegram:botToken');
    expect(texto).toContain('pa vault set-stdin provider:apiKey');
    expect(texto).toContain('Nunca pegues una contraseña');
    expect(texto).toContain('tarjeta con la acción exacta');
    expect(texto).toContain('el modelo nunca ve su valor');
  });

  it('con todo listo solo queda el paso de aprobaciones', () => {
    const checks = [
      check('vault', 'ok'),
      check('modelo', 'ok'),
      check('telegram', 'ok'),
      check('dueno', 'ok'),
    ];
    expect(pasosPrimerUso(checks).map((p) => p.id)).toEqual(['aprobaciones']);
    expect(renderPrimerUso(checks)).toContain('Todo lo demás ya está listo');
  });

  it('pa iniciar solo pinta la guía con el flag encendido, y el JSON no cambia', async () => {
    const deps: PreflightDeps = {
      nodeVersion: 'v24.0.0',
      platform: 'linux',
      vaultExists: () => false,
      unlock: async () => undefined,
      vaultGet: async () => undefined,
      checkTelegramToken: async () => undefined,
      checkProvider: async () => {
        throw new Error('sin clave');
      },
      providerFailureMessage: () => 'falta la clave del modelo',
      tvReachable: async () => false,
      desktopEnabled: () => false,
      computerUseEnabled: () => false,
      mailStatus: async () => ({ read: 'sin configurar', send: 'sin configurar' }),
      freeDiskBytes: async () => 50 * 1024 ** 3,
      offline: true,
    };
    const run = async (argv: string[], env: NodeJS.ProcessEnv) => {
      let out = '';
      const code = await iniciarCommand(argv, {
        deps: async () => deps,
        serve: async () => 0,
        write: (t) => {
          out += t;
        },
        writeErr: () => undefined,
        color: false,
        env,
      });
      return { code, out };
    };
    const apagado = await run(['--solo-comprobar'], {});
    expect(apagado.out).not.toContain('Primer uso guiado');
    const encendido = await run(['--solo-comprobar'], { PA_ONBOARDING_GUIADO: '1' });
    expect(encendido.out).toContain('Primer uso guiado');
    expect(encendido.code).toBe(apagado.code);
    const json = await run(['--json'], { PA_ONBOARDING_GUIADO: '1' });
    expect(json.out).not.toContain('Primer uso guiado');
    expect(() => JSON.parse(json.out)).not.toThrow();
  });
});
