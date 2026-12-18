import { describe, expect, it } from 'vitest';
import { renderDoctor, runDoctor } from '../src/onboarding/doctor.js';
import {
  assessToken,
  esHostLocal,
  renderSecurityAudit,
  resumenAuditoria,
  securityAudit,
  snapshotFromEnv,
} from '../src/onboarding/security-audit.js';
import type { ConfigSnapshot } from '../src/onboarding/types.js';
import { snapshotSeguro } from '../src/onboarding/types.js';
import {
  aplicarRespuesta,
  descripcionPaso,
  envSugerido,
  estadoInicial,
  PASOS_WIZARD,
  pasoActual,
  pasoAtras,
  progresoWizard,
  resumenWizard,
  snapshotDesdeWizard,
  wizardTerminado,
} from '../src/onboarding/wizard.js';

const TOKEN_FUERTE = 'Xk9$mQ2!vR7#zL4&pW8@nB5%tY3^hJ6*';

/** Foto sana completa: todo local, con Gate, sandbox y allowlist. */
const sano = (): ConfigSnapshot => ({
  nodeVersion: 'v24.0.0',
  modelo: { proveedor: 'opencode', claveEnVault: true },
  gateway: { host: '127.0.0.1', puerto: 8787, token: assessToken(TOKEN_FUERTE) },
  canales: { activos: ['telegram'], allowlist: 1, duenoIdentificado: true },
  daemon: { corriendo: true, arranqueAutomatico: true },
  ejecucion: { sandbox: 'docker', execConGate: true },
});

describe('wizard de onboarding (modelo/gateway/canales/daemon/health)', () => {
  it('recorre los cinco pasos en orden y termina con plan accionable', () => {
    let estado = estadoInicial();
    expect(PASOS_WIZARD).toEqual(['modelo', 'gateway', 'canales', 'daemon', 'health']);
    expect(pasoActual(estado)).toBe('modelo');
    expect(descripcionPaso('modelo').comandoVault).toContain('pa vault set-stdin');

    estado = aplicarRespuesta(estado, { proveedor: 'opencode', claveEnVault: true });
    expect(pasoActual(estado)).toBe('gateway');
    estado = aplicarRespuesta(estado, { host: '127.0.0.1', puerto: 8787, tokenGuardado: false });
    expect(pasoActual(estado)).toBe('canales');
    estado = aplicarRespuesta(estado, { activos: ['telegram'], allowlist: 1 });
    estado = aplicarRespuesta(estado, { arranqueAutomatico: true, sandboxDocker: true });
    expect(pasoActual(estado)).toBe('health');
    estado = aplicarRespuesta(estado, { comprobarAlTerminar: true });

    expect(wizardTerminado(estado)).toBe(true);
    expect(progresoWizard(estado)).toBe(1);
    const resumen = resumenWizard(estado);
    expect(resumen).toContain('Onboarding terminado');
    expect(resumen).toContain('127.0.0.1:8787 (solo este PC)');
    expect(resumen).toContain('pa iniciar');
    expect(envSugerido(estado)).toContain('PA_SHELL_SANDBOX=docker');
    // La foto del wizard pasa el doctor y la auditoría sin fallos graves.
    expect(runDoctor({ ...snapshotDesdeWizard(estado), nodeVersion: 'v24.0.0' }).codigoSalida).toBe(
      0,
    );
    expect(resumenAuditoria(snapshotDesdeWizard(estado)).codigoSalida).toBe(0);
  });

  it('nunca guarda secretos: una clave colada en la respuesta se queda fuera', () => {
    let estado = aplicarRespuesta(estadoInicial(), {
      proveedor: 'opencode',
      claveEnVault: true,
      apiKey: 'sk-secreto-que-no-debe-quedar',
      token: TOKEN_FUERTE,
    });
    estado = aplicarRespuesta(estado, {
      host: '127.0.0.1',
      puerto: 8787,
      tokenGuardado: true,
      token: TOKEN_FUERTE,
    });
    const todo = JSON.stringify(estado) + resumenWizard(estado) + envSugerido(estado).join('\n');
    expect(todo).not.toContain('sk-secreto-que-no-debe-quedar');
    expect(todo).not.toContain(TOKEN_FUERTE);
  });

  it('sin clave en la caja fuerte no avanza del paso modelo', () => {
    const estado = aplicarRespuesta(estadoInicial(), {
      proveedor: 'opencode',
      claveEnVault: false,
    });
    expect(pasoActual(estado)).toBe('modelo');
    expect(estado.errores.join(' ')).toContain('pa vault set-stdin provider:apiKey');
    expect(estado.errores.join(' ')).toContain('nunca se escribe la clave');
  });

  it('gateway fuera de este PC exige token guardado; puerto inválido se rechaza', () => {
    let estado = aplicarRespuesta(estadoInicial(), { proveedor: 'opencode', claveEnVault: true });
    estado = aplicarRespuesta(estado, { host: '0.0.0.0', puerto: 8787, tokenGuardado: false });
    expect(pasoActual(estado)).toBe('gateway');
    expect(estado.errores.join(' ')).toContain('fuera de este PC');
    estado = aplicarRespuesta(estado, { host: '127.0.0.1', puerto: 99999, tokenGuardado: false });
    expect(estado.errores.join(' ')).toContain('entre 1 y 65535');
    estado = aplicarRespuesta(estado, { host: '0.0.0.0', puerto: 8787, tokenGuardado: true });
    expect(pasoActual(estado)).toBe('canales');
  });

  it('canales externos con allowlist vacía o canal desconocido no avanzan', () => {
    let estado = estadoInicial();
    estado = aplicarRespuesta(estado, { proveedor: 'opencode', claveEnVault: true });
    estado = aplicarRespuesta(estado, { host: '127.0.0.1', puerto: 8787, tokenGuardado: false });
    const vacia = aplicarRespuesta(estado, { activos: ['telegram'], allowlist: 0 });
    expect(pasoActual(vacia)).toBe('canales');
    expect(vacia.errores.join(' ')).toContain('allowlist no puede quedar vacía');
    const raro = aplicarRespuesta(estado, { activos: ['paloma'], allowlist: 1 });
    expect(raro.errores.join(' ')).toContain('Canal no conocido');
    // Solo panel sin allowlist sí vale: es este PC.
    expect(pasoActual(aplicarRespuesta(estado, { activos: ['panel'], allowlist: 0 }))).toBe(
      'daemon',
    );
  });

  it('pasoAtras permite corregir sin perder el resto', () => {
    let estado = aplicarRespuesta(estadoInicial(), { proveedor: 'opencode', claveEnVault: true });
    estado = aplicarRespuesta(estado, { host: '127.0.0.1', puerto: 8787, tokenGuardado: false });
    estado = pasoAtras(estado);
    expect(pasoActual(estado)).toBe('gateway');
    expect(estado.respuestas.modelo?.proveedor).toBe('opencode');
    expect(resumenWizard(estado)).toContain('falta el paso');
  });
});

describe('auditoría de seguridad', () => {
  it('con la foto sana no hay hallazgos y la salida lo dice en castellano', () => {
    expect(securityAudit(sano())).toEqual([]);
    expect(resumenAuditoria(sano())).toMatchObject({ peor: 'ninguna', codigoSalida: 0 });
    expect(renderSecurityAudit(sano())).toContain('sin hallazgos');
  });

  it('detecta token débil sin imprimirlo nunca', () => {
    const snapshot = sano();
    snapshot.gateway.token = assessToken('hola123');
    const hallazgos = securityAudit(snapshot);
    expect(hallazgos.map((h) => h.codigo)).toContain('token-debil');
    const texto = renderSecurityAudit(snapshot);
    expect(texto).toContain('Qué hacer:');
    expect(texto).not.toContain('hola123');
    expect(assessToken('password').debil).toBe(true);
    expect(assessToken('aaaaaaaaaaaaaaaaaaaaaaaaaaaa').debil).toBe(true);
    expect(assessToken(TOKEN_FUERTE)).toMatchObject({ presente: true, debil: false });
    expect(assessToken(undefined)).toMatchObject({ presente: false, debil: false });
  });

  it('detecta host público, y sin token fuerte es crítico', () => {
    const snapshot = sano();
    snapshot.gateway = { host: '0.0.0.0', puerto: 8787, token: assessToken(undefined) };
    const hallazgos = securityAudit(snapshot);
    expect(hallazgos[0]?.severidad).toBe('critica');
    expect(hallazgos.map((h) => h.codigo)).toEqual(
      expect.arrayContaining(['host-publico', 'token-ausente']),
    );
    expect(resumenAuditoria(snapshot).codigoSalida).toBe(1);
    expect(esHostLocal('127.0.0.1')).toBe(true);
    expect(esHostLocal('localhost')).toBe(true);
    expect(esHostLocal('::1')).toBe(true);
    expect(esHostLocal('0.0.0.0')).toBe(false);
    expect(esHostLocal('192.168.1.50')).toBe(false);
  });

  it('detecta sandbox off y exec sin Gate (este último, crítico)', () => {
    const snapshot = sano();
    snapshot.ejecucion = { sandbox: 'off', execConGate: false };
    const hallazgos = securityAudit(snapshot);
    const porCodigo = Object.fromEntries(hallazgos.map((h) => [h.codigo, h]));
    expect(porCodigo['exec-sin-gate']?.severidad).toBe('critica');
    expect(porCodigo['sandbox-off']?.accion).toContain('PA_SHELL_SANDBOX=docker');
    // Con Gate puesta, sandbox off baja a aviso medio.
    snapshot.ejecucion.execConGate = true;
    expect(securityAudit(snapshot).find((h) => h.codigo === 'sandbox-off')?.severidad).toBe(
      'media',
    );
  });

  it('detecta allowlist vacía con canales y falta de dueño', () => {
    const snapshot = sano();
    snapshot.canales = {
      activos: ['telegram', 'whatsapp'],
      allowlist: 0,
      duenoIdentificado: false,
    };
    const codigos = securityAudit(snapshot).map((h) => h.codigo);
    expect(codigos).toContain('allowlist-vacia');
    expect(codigos).toContain('sin-dueno');
    // Sin canales externos, la allowlist vacía no es hallazgo.
    snapshot.canales = { activos: ['panel'], allowlist: 0, duenoIdentificado: false };
    expect(securityAudit(snapshot)).toEqual([]);
  });

  it('snapshotFromEnv juzga el token sin conservarlo y lee el sandbox', () => {
    const snapshot = snapshotFromEnv({
      PA_WEB_TOKEN: 'x9k2q',
      PA_WEB_PORT: '9999',
      PA_SHELL_SANDBOX: 'docker',
      PA_WHATSAPP_CANAL: '1',
      PA_PANEL_PUBLIC_URL: 'https://ejemplo.ts.net/',
    });
    expect(snapshot.gateway.puerto).toBe(9999);
    expect(snapshot.gateway.token).toMatchObject({ presente: true, debil: true });
    expect(snapshot.gateway.urlPublica).toBe(true);
    expect(snapshot.ejecucion.sandbox).toBe('docker');
    expect(snapshot.canales.activos).toContain('whatsapp');
    expect(JSON.stringify(snapshot)).not.toContain('x9k2q');
    expect(securityAudit(snapshot).map((h) => h.codigo)).toContain('host-publico');
  });
});

describe('doctor', () => {
  it('foto sana: todo bien, código 0 y puede arrancar', () => {
    const informe = runDoctor(sano());
    expect(informe.codigoSalida).toBe(0);
    expect(informe.checks.every((c) => c.estado === 'ok')).toBe(true);
    expect(renderDoctor(sano())).toContain('Puede arrancar: `pa iniciar`');
  });

  it('foto por defecto: fallos accionables en castellano y código 1', () => {
    const snapshot = { ...snapshotSeguro(), nodeVersion: 'v20.0.0' };
    const informe = runDoctor(snapshot);
    expect(informe.codigoSalida).toBe(1);
    const porId = Object.fromEntries(informe.checks.map((c) => [c.id, c]));
    expect(porId.node?.estado).toBe('fallo');
    expect(porId.modelo?.accion).toContain('pa vault set-stdin provider:apiKey');
    expect(porId.gateway?.estado).toBe('ok'); // local por defecto
    expect(porId.canales?.estado).toBe('aviso');
    expect(porId.daemon?.accion).toContain('pa iniciar');
    const texto = renderDoctor(snapshot);
    expect(texto).toContain('Arregla primero los ✗');
    expect(texto).not.toContain(TOKEN_FUERTE);
  });

  it('gateway expuesto sin token y exec sin Gate salen como fallo en el doctor', () => {
    const snapshot = sano();
    snapshot.gateway = { host: '0.0.0.0', puerto: 8787, token: assessToken('corto') };
    snapshot.ejecucion = { sandbox: 'off', execConGate: false };
    const porId = Object.fromEntries(runDoctor(snapshot).checks.map((c) => [c.id, c]));
    expect(porId.gateway?.estado).toBe('fallo');
    expect(porId.ejecucion?.estado).toBe('fallo');
    expect(porId.health?.estado).toBe('fallo');
    expect(porId.health?.detalle).toContain('exec-sin-gate');
  });
});
