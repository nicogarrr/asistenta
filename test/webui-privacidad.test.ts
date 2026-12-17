import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ControlDatos } from '../src/privacidad/control-datos.js';
import { startWebUi, type WebUiDeps } from '../src/webui/server.js';

const TOKEN = 'token-de-prueba-privacidad';

describe('panel /privacidad y /api/privacidad/*', () => {
  let stateDir: string;
  let servidor: { url: string; close(): Promise<void> };
  const auditoria: string[] = [];

  const pedir = async (
    ruta: string,
    init?: { method?: string; body?: unknown; token?: string },
  ): Promise<{ status: number; datos: Record<string, unknown>; texto: string }> => {
    const respuesta = await fetch(`${servidor.url}${ruta}`, {
      method: init?.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${init?.token ?? TOKEN}`,
        ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const texto = await respuesta.text();
    let datos: Record<string, unknown> = {};
    try {
      datos = JSON.parse(texto) as Record<string, unknown>;
    } catch {
      // Página HTML: se comprueba sobre el texto.
    }
    return { status: respuesta.status, datos, texto };
  };

  beforeAll(async () => {
    stateDir = mkdtempSync(join(tmpdir(), 'asistenta-webui-privacidad-'));
    mkdirSync(join(stateDir, 'memoria'), { recursive: true });
    writeFileSync(join(stateDir, 'memoria', 'perfil.md'), 'Dato de prueba.\n');
    writeFileSync(join(stateDir, 'panel-token'), 'secreto-que-no-sale');
    const deps: WebUiDeps = {
      token: TOKEN,
      status: () => ({}),
      sessions: () => [],
      memory: () => [],
      auditVerify: () => ({ ok: true }),
      privacidad: new ControlDatos(stateDir),
      proveedorModelo: 'opencode',
      panelAudit: (action) => auditoria.push(action),
    };
    servidor = await startWebUi(deps, { port: 0 });
  });

  afterAll(async () => {
    await servidor.close();
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('sin token no hay inventario', async () => {
    const r = await pedir('/api/privacidad', { token: 'malo' });
    expect(r.status).toBe(401);
  });

  it('inventario y salidas declaradas con el proveedor configurado', async () => {
    const inventario = await pedir('/api/privacidad');
    expect(inventario.status).toBe(200);
    expect(inventario.datos.localPorDefecto).toBe(true);
    const salidas = await pedir('/api/privacidad/salidas');
    expect(salidas.texto).toContain('opencode');
    expect(salidas.texto).toContain('nuncaSalen');
  });

  it('la página /privacidad es accesible y no incrusta secretos', async () => {
    const pagina = await pedir('/privacidad');
    expect(pagina.status).toBe(200);
    expect(pagina.texto).toContain('<html lang="es">');
    expect(pagina.texto).toContain('Saltar al contenido');
    expect(pagina.texto).not.toContain('secreto-que-no-sale');
  });

  it('exportar por API no incluye credenciales y queda auditado', async () => {
    const r = await pedir('/api/privacidad/exportar', {
      method: 'POST',
      body: { alcance: 'todo' },
    });
    expect(r.status).toBe(200);
    expect(r.texto).toContain('Dato de prueba.');
    expect(r.texto).not.toContain('secreto-que-no-sale');
    expect(auditoria).toContain('panel:privacidad:exportar');
  });

  it('borrar por API exige confirmación en dos pasos', async () => {
    const confirmar = await pedir('/api/privacidad/borrar/confirmar', {
      method: 'POST',
      body: { alcance: 'memoria' },
    });
    expect(confirmar.status).toBe(200);
    const mal = await pedir('/api/privacidad/borrar', {
      method: 'POST',
      body: { token: confirmar.datos.token, palabra: 'sí' },
    });
    expect(mal.status).toBe(409);
    expect(existsSync(join(stateDir, 'memoria', 'perfil.md'))).toBe(true);
    const otra = await pedir('/api/privacidad/borrar/confirmar', {
      method: 'POST',
      body: { alcance: 'memoria' },
    });
    const bien = await pedir('/api/privacidad/borrar', {
      method: 'POST',
      body: { token: otra.datos.token, palabra: 'BORRAR' },
    });
    expect(bien.status).toBe(200);
    expect(existsSync(join(stateDir, 'memoria'))).toBe(false);
    expect(auditoria).toContain('panel:privacidad:borrar');
  });

  it('pausa de aprendizaje y accesibilidad persisten; voz hace lo mismo', async () => {
    const pausa = await pedir('/api/privacidad/aprendizaje', {
      method: 'POST',
      body: { pausar: true },
    });
    expect(pausa.datos.aprendizajePausado).toBe(true);
    const accesibilidad = await pedir('/api/privacidad/accesibilidad', {
      method: 'POST',
      body: { textoGrande: true },
    });
    expect(JSON.stringify(accesibilidad.datos)).toContain('"textoGrande":true');
    const voz = await pedir('/api/privacidad/voz', {
      method: 'POST',
      body: { texto: '¿qué sabes de mí?' },
    });
    expect(String(voz.datos.texto)).toContain('Todo vive en esta máquina');
    const vozPausa = await pedir('/api/privacidad/voz', {
      method: 'POST',
      body: { texto: 'reanuda el aprendizaje' },
    });
    expect(String(vozPausa.datos.texto)).toContain('reanudado');
  });
});
