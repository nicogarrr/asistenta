// FIRST import statement, always - before ANYTHING that transitively loads
// paths.ts: it assigns PA_STATE_DIR (fresh mkdtemp per run) before paths.ts
// can snapshot the real state dir.
// biome-ignore assist/source/organizeImports: orden de carga exigido - fija PA_STATE_DIR antes de que vault.js cargue paths.ts
import { FACTORY_TEST_STATE_DIR } from './factory-test-env.js';
import { readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { paths } from '../src/paths.js';
import {
  _setDpapiRunnerForTests,
  classifyDpapiError,
  clearVaultCache,
  initVault,
  isTransientDpapiError,
  VAULT_DPAPI_TIMEOUT,
  VAULT_DPAPI_UNAVAILABLE,
  VAULT_OTHER_USER,
  vaultGet,
  vaultList,
  vaultSet,
  vaultSnapshotValues,
} from '../src/vault.js';

const prevBackend = process.env.PA_VAULT_BACKEND;

afterEach(() => {
  _setDpapiRunnerForTests(null);
  clearVaultCache();
  rmSync(paths.vault, { force: true });
  if (prevBackend === undefined) delete process.env.PA_VAULT_BACKEND;
  else process.env.PA_VAULT_BACKEND = prevBackend;
});

function xorWrap(buf: Buffer): Buffer {
  const out = Buffer.from(buf);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) ^ 0x5a;
  return out;
}

function createFakeDpapi(opts?: {
  delayMs?: number;
  onUnprotect?: (attempt: number) => void;
  onProtect?: (attempt: number) => void;
}) {
  let protectCalls = 0;
  let unprotectCalls = 0;
  const runner = async (data: Buffer, protect: boolean): Promise<Buffer> => {
    if (opts?.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    if (protect) {
      protectCalls++;
      opts?.onProtect?.(protectCalls);
      return xorWrap(data);
    }
    unprotectCalls++;
    opts?.onUnprotect?.(unprotectCalls);
    return xorWrap(data);
  };
  return {
    runner,
    counts: () => ({ protectCalls, unprotectCalls }),
  };
}

describe('vault DPAPI caching, coalescing y clasificación de errores', () => {
  it('está aislado en directorio temporal de test', () => {
    expect(paths.vault.startsWith(FACTORY_TEST_STATE_DIR)).toBe(true);
  });

  it('cachea claves ausentes (caché negativa), vaultList y vaultSnapshotValues con 1 solo unprotect', async () => {
    process.env.PA_VAULT_BACKEND = 'dpapi';
    const fake = createFakeDpapi();
    _setDpapiRunnerForTests(fake.runner);

    await initVault();
    await vaultSet('telegram:botToken', 'tok-sintetico-123');
    clearVaultCache();

    expect(await vaultGet('calendar:icsUrl')).toBeUndefined();
    expect(await vaultGet('mail:password')).toBeUndefined();
    expect(await vaultGet('google:tokens')).toBeUndefined();
    expect(await vaultGet('telegram:botToken')).toBe('tok-sintetico-123');
    expect(await vaultList()).toEqual(['telegram:botToken']);
    expect(await vaultSnapshotValues()).toContain('tok-sintetico-123');

    // Repetir lecturas de claves ausentes nunca relanza DPAPI.
    for (let i = 0; i < 10; i++) {
      expect(await vaultGet('calendar:icsUrl')).toBeUndefined();
      expect(await vaultGet('mail:password')).toBeUndefined();
    }
    expect(fake.counts().unprotectCalls).toBe(1);
  });

  it('coalesce lecturas concurrentes en vuelo a 1 sola llamada DPAPI', async () => {
    process.env.PA_VAULT_BACKEND = 'dpapi';
    const fake = createFakeDpapi({ delayMs: 30 });
    _setDpapiRunnerForTests(fake.runner);

    await initVault();
    await vaultSet('provider:apiKey', 'key-sintetica');
    clearVaultCache();

    const results = await Promise.all([
      vaultGet('provider:apiKey'),
      vaultGet('calendar:icsUrl'),
      vaultGet('mail:password'),
      vaultGet('google:tokens'),
      vaultList(),
      vaultSnapshotValues(),
    ]);

    expect(results[0]).toBe('key-sintetica');
    expect(results[1]).toBeUndefined();
    expect(results[2]).toBeUndefined();
    expect(results[3]).toBeUndefined();
    expect(results[4]).toEqual(['provider:apiKey']);
    expect(results[5]).toContain('key-sintetica');
    expect(fake.counts().unprotectCalls).toBe(1);
  });

  it('invalida la caché automáticamente cuando vault.enc cambia en disco externamente', async () => {
    process.env.PA_VAULT_BACKEND = 'dpapi';
    const fake = createFakeDpapi();
    _setDpapiRunnerForTests(fake.runner);

    await initVault();
    await vaultSet('mail:address', 'uno@example.invalid');
    const firstSnapshot = readFileSync(paths.vault, 'utf8');

    await vaultSet('mail:address', 'dos-largo@example.invalid');
    await vaultSet('mail:extra', 'valor-adicional');
    const secondSnapshot = readFileSync(paths.vault, 'utf8');

    // Restauramos el snapshot v1 externamente simulando otro proceso.
    clearVaultCache();
    writeFileSync(paths.vault, secondSnapshot, 'utf8');
    expect(await vaultGet('mail:address')).toBe('dos-largo@example.invalid');
    expect(fake.counts().unprotectCalls).toBe(1);

    writeFileSync(paths.vault, firstSnapshot, 'utf8');
    const future = new Date(Date.now() + 5000);
    utimesSync(paths.vault, future, future);

    expect(await vaultGet('mail:address')).toBe('uno@example.invalid');
    expect(await vaultGet('mail:extra')).toBeUndefined();
    expect(fake.counts().unprotectCalls).toBe(2);
  });

  it('reintenta una vez ante timeout transitorio y logra abrir el vault', async () => {
    process.env.PA_VAULT_BACKEND = 'dpapi';
    const fake = createFakeDpapi();
    _setDpapiRunnerForTests(fake.runner);

    await initVault();
    await vaultSet('telegram:botToken', 'tok-retry');
    clearVaultCache();

    let attempts = 0;
    _setDpapiRunnerForTests(async (data, protect) => {
      if (!protect) {
        attempts++;
        if (attempts === 1) {
          throw Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' });
        }
      }
      return fake.runner(data, protect);
    });

    expect(await vaultGet('telegram:botToken')).toBe('tok-retry');
    expect(attempts).toBe(2);
  });

  it('muestra VAULT_DPAPI_TIMEOUT honesto si persiste el timeout (nunca otro PC ni renómbrala)', async () => {
    process.env.PA_VAULT_BACKEND = 'dpapi';
    const fake = createFakeDpapi();
    _setDpapiRunnerForTests(fake.runner);

    await initVault();
    await vaultSet('telegram:botToken', 'tok-timeout');
    clearVaultCache();

    let attempts = 0;
    _setDpapiRunnerForTests(async () => {
      attempts++;
      throw Object.assign(new Error('ETIMEDOUT'), { killed: true, signal: 'SIGTERM' });
    });

    let msg = '';
    try {
      await vaultGet('telegram:botToken');
    } catch (err) {
      msg = err instanceof Error ? err.message : String(err);
    }
    expect(attempts).toBe(2);
    expect(msg).toContain('tardó demasiado');
    expect(msg).toContain('NO están dañadas');
    expect(msg).not.toContain('viene de otro PC');
    expect(msg).not.toContain('otro usuario');
    expect(msg).not.toContain('renómbrala');
  });

  it('no reintenta CryptographicException real y devuelve VAULT_OTHER_USER', async () => {
    process.env.PA_VAULT_BACKEND = 'dpapi';
    const fake = createFakeDpapi();
    _setDpapiRunnerForTests(fake.runner);

    await initVault();
    await vaultSet('telegram:botToken', 'tok-crypto');
    clearVaultCache();

    let attempts = 0;
    _setDpapiRunnerForTests(async () => {
      attempts++;
      throw Object.assign(new Error('Command failed'), {
        code: 1,
        stderr:
          'System.Security.Cryptography.CryptographicException: Key not valid for use in specified state.',
      });
    });

    await expect(vaultGet('telegram:botToken')).rejects.toThrow(/otro PC|otro usuario/);
    expect(attempts).toBe(1);
  });

  it('devuelve VAULT_DPAPI_UNAVAILABLE ante ENOENT de PowerShell sin reintentar ni culpar a otro PC', async () => {
    process.env.PA_VAULT_BACKEND = 'dpapi';
    const fake = createFakeDpapi();
    _setDpapiRunnerForTests(fake.runner);

    await initVault();
    await vaultSet('telegram:botToken', 'tok-enoent');
    clearVaultCache();

    let attempts = 0;
    _setDpapiRunnerForTests(async () => {
      attempts++;
      throw Object.assign(new Error('spawn powershell ENOENT'), { code: 'ENOENT' });
    });

    let msg = '';
    try {
      await vaultGet('telegram:botToken');
    } catch (err) {
      msg = err instanceof Error ? err.message : String(err);
    }
    expect(attempts).toBe(1);
    expect(msg).toContain('PowerShell');
    expect(msg).toContain('NO están dañadas');
    expect(msg).not.toContain('otro PC');
  });

  it('classifyDpapiError e isTransientDpapiError distinguen timeout, ENOENT y fallo criptográfico', () => {
    expect(isTransientDpapiError({ killed: true, signal: 'SIGTERM' })).toBe(true);
    expect(isTransientDpapiError({ code: 'ETIMEDOUT' })).toBe(true);
    expect(isTransientDpapiError({ code: 1 }, 'CryptographicException')).toBe(false);

    expect(classifyDpapiError({ killed: true }).message).toBe(VAULT_DPAPI_TIMEOUT);
    expect(classifyDpapiError({ code: 'ENOENT' }).message).toBe(VAULT_DPAPI_UNAVAILABLE);
    expect(classifyDpapiError({ code: 1 }).message).toBe(VAULT_OTHER_USER);
  });

  it('una escritura fallida deja intacta la caché previa en RAM', async () => {
    process.env.PA_VAULT_BACKEND = 'dpapi';
    let failProtect = false;
    const fake = createFakeDpapi({
      onProtect: () => {
        if (failProtect) throw Object.assign(new Error('timeout'), { killed: true });
      },
    });
    _setDpapiRunnerForTests(fake.runner);

    await initVault();
    await vaultSet('mail:address', 'old@example.invalid');
    expect(await vaultGet('mail:address')).toBe('old@example.invalid');

    failProtect = true;
    await expect(vaultSet('mail:address', 'new@example.invalid')).rejects.toThrow(
      /tardó demasiado/,
    );
    expect(await vaultGet('mail:address')).toBe('old@example.invalid');
  });

  it.runIf(process.platform === 'win32')(
    'DPAPI real de Windows cachea claves presentes y ausentes (<50ms en 50 lecturas tras calentar)',
    async () => {
      process.env.PA_VAULT_BACKEND = 'dpapi';
      _setDpapiRunnerForTests(null);

      await initVault();
      await vaultSet('telegram:botToken', 'sintetico-win32-test');
      clearVaultCache();

      expect(await vaultGet('calendar:icsUrl')).toBeUndefined();

      const t0 = performance.now();
      for (let i = 0; i < 50; i++) {
        expect(await vaultGet('calendar:icsUrl')).toBeUndefined();
        expect(await vaultGet('mail:password')).toBeUndefined();
        expect(await vaultGet('telegram:botToken')).toBe('sintetico-win32-test');
      }
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(50);
    },
    30_000,
  );
});
