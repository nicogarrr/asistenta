import { describe, expect, it } from 'vitest';
// @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
import { planAab, planTestFlight } from '../scripts/tiendas/pipeline.mjs';
import {
  argumentosSigntool,
  planFirma,
  renderAppxManifest,
  renderInnoScript,
  // @ts-expect-error TS7016: módulo .mjs ejecutable, sin declaración de tipos.
} from '../scripts/windows-app/firmar.mjs';

describe('firma Windows preparada, no fingida', () => {
  it('sin interruptor ni certificado: bloqueado y lo dice', () => {
    const plan = planFirma({}, 'win32');
    expect(plan.listo).toBe(false);
    expect(plan.bloqueos.join('\n')).toContain('PA_FIRMAR');
    expect(plan.bloqueos.join('\n')).toContain('certificado');
  });

  it('fuera de Windows también bloqueado aunque haya certificado', () => {
    const plan = planFirma(
      { PA_FIRMAR: '1', PA_SIGN_CERT_THUMBPRINT: 'a'.repeat(40) },
      'linux',
    );
    expect(plan.listo).toBe(false);
    expect(plan.bloqueos.join('\n')).toContain('signtool');
  });

  it('con todo: listo y signtool usa el almacén, sin contraseñas en argv', () => {
    const huella = 'b'.repeat(40);
    const plan = planFirma({ PA_FIRMAR: '1', PA_SIGN_CERT_THUMBPRINT: huella }, 'win32');
    expect(plan.listo).toBe(true);
    const args = argumentosSigntool('Asistenta-Instalador.exe', huella) as string[];
    expect(args).toContain('/sha1');
    expect(args).toContain(huella);
    expect(args.join(' ')).not.toMatch(/password|contraseña|\/p\b/i);
  });

  it('manifiesto MSIX e Inno salen de la versión, con identidad de marcador', () => {
    const manifest = renderAppxManifest({ version: '0.2.0' }) as string;
    expect(manifest).toContain('Version="0.2.0.0"');
    expect(manifest).toContain('runFullTrust');
    const inno = renderInnoScript({ version: '0.2.0' }) as string;
    expect(inno).toContain('AppVersion "0.2.0"');
    expect(inno).toContain('PrivilegesRequired=lowest');
  });
});

describe('pipeline AAB/TestFlight preparado, no publicado', () => {
  it('sin PA_TIENDAS ni plataformas: bloqueado con motivos', () => {
    const aab = planAab({}, () => false, '/repo');
    expect(aab.listo).toBe(false);
    expect(aab.bloqueos.join('\n')).toContain('PA_TIENDAS');
    expect(aab.bloqueos.join('\n')).toContain('clave de subida');
    const tf = planTestFlight({}, () => false, '/repo', 'linux');
    expect(tf.listo).toBe(false);
    expect(tf.bloqueos.join('\n')).toContain('macOS');
    expect(tf.bloqueos.join('\n')).toContain('Apple Developer');
  });

  it('con todo presente: comandos exactos y artefacto', () => {
    const env = {
      PA_TIENDAS: '1',
      PA_UPLOAD_KEYSTORE: '/fuera/upload.keystore',
      PA_UPLOAD_KEY_ALIAS: 'upload',
      PA_UPLOAD_STORE_PASSWORD: 'no-se-imprime',
      PA_UPLOAD_KEY_PASSWORD: 'no-se-imprime',
    };
    const aab = planAab(env, () => true, '/repo');
    expect(aab.listo).toBe(true);
    expect(aab.artefacto).toContain('.aab');
    expect(JSON.stringify(aab.comandos)).toContain('bundleRelease');
    expect(JSON.stringify(aab)).not.toContain('no-se-imprime');

    const tf = planTestFlight(
      {
        PA_TIENDAS: '1',
        PA_APPLE_TEAM_ID: 'TEAM123456',
        PA_ASC_API_KEY_PATH: '/fuera/AuthKey.p8',
        PA_ASC_API_KEY_ID: 'KEY123',
        PA_ASC_ISSUER_ID: 'issuer-123',
      },
      () => true,
      '/repo',
      'darwin',
    );
    expect(tf.listo).toBe(true);
    expect(JSON.stringify(tf.comandos)).toContain('xcodebuild');
    expect(JSON.stringify(tf.comandos)).toContain('altool');
  });
});
