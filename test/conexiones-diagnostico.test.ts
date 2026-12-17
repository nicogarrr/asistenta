import { describe, expect, it } from 'vitest';
import { diagnosticarConexiones, textoDiagnostico } from '../src/conexiones/diagnostico.js';
import { RegistroConexiones, type TokenStore } from '../src/conexiones/ficha.js';
import {
  atenderConexiones,
  CB_CONECTAR_GITHUB,
  vistaDiagnostico,
} from '../src/conexiones/panel.js';

function registro() {
  const mapa = new Map<string, string>();
  const tokens: TokenStore = {
    get: async (k) => mapa.get(k),
    set: async (k, v) => {
      mapa.set(k, v);
    },
    delete: async (k) => mapa.delete(k),
  };
  let n = 0;
  return new RegistroConexiones({ tokens, newId: () => `c${++n}` });
}

describe('diagnóstico de conectores en un paso', () => {
  it('sin nada conectado: cada conector dice su único paso exacto', () => {
    const d = diagnosticarConexiones(registro(), {});
    expect(d.map((x) => x.conector)).toEqual([
      'github',
      'gmail',
      'calendario',
      'drive',
      'mensajeria',
    ]);
    const por = Object.fromEntries(d.map((x) => [x.conector, x]));
    expect(por.github).toMatchObject({ semaforo: 'listo' });
    expect(por.github?.paso).toContain('pa conexiones conectar github dueño/repo');
    expect(por.gmail?.paso).toContain('pa conexiones conectar gmail tu@gmail.com');
    // Los de flag dicen primero el flag exacto, sin fingir que ya se puede.
    expect(por.calendario).toMatchObject({ semaforo: 'falta_flag' });
    expect(por.calendario?.paso).toContain('PA_CONECTORES_OAUTH=1');
    expect(por.calendario?.paso).toContain('pa conexiones oauth conectar calendario');
    expect(por.mensajeria?.paso).toContain('BotFather');
    expect(por.mensajeria?.paso).toContain('WhatsApp');
    const texto = textoDiagnostico(d);
    expect(texto).toContain('0/5 conectadas');
    expect(texto).toContain('solo lectura');
  });

  it('conectada sin flag = falta el flag; con flag = nada que hacer', async () => {
    const reg = registro();
    const ficha = reg.crear('drive', 'nico@example.test');
    await reg.confirmar(ficha.id, { alcances: ['leer'], token: 'secreto-de-prueba' });
    const sinFlag = diagnosticarConexiones(reg, {}).find((x) => x.conector === 'drive');
    expect(sinFlag?.semaforo).toBe('falta_flag');
    expect(sinFlag?.paso).toContain('PA_CONECTORES_OAUTH=1');
    // Drive pide los dos flags: solo OAuth sigue apagada para leer.
    const soloOauth = diagnosticarConexiones(reg, { PA_CONECTORES_OAUTH: '1' }).find(
      (x) => x.conector === 'drive',
    );
    expect(soloOauth?.semaforo).toBe('falta_flag');
    expect(soloOauth?.paso).toContain('PA_CONECTORES_REALES=1');
    const conFlag = diagnosticarConexiones(reg, {
      PA_CONECTORES_OAUTH: '1',
      PA_CONECTORES_REALES: '1',
    }).find((x) => x.conector === 'drive');
    expect(conFlag).toMatchObject({ semaforo: 'conectado', paso: null });
    expect(conFlag?.estado).toContain('nico@example.test');
    // Ni el diagnóstico ni su texto llevan el token.
    expect(JSON.stringify(diagnosticarConexiones(reg, {}))).not.toContain('secreto-de-prueba');
  });

  it('pendiente y caducada piden terminar/reconectar, no «conectar de cero»', async () => {
    const reg = registro();
    reg.crear('calendario', '');
    const gmail = reg.crear('gmail', 'nico@example.test');
    await reg.confirmar(gmail.id, { alcances: ['leer'], token: 'x' });
    reg.marcarCaducada(gmail.id);
    const d = diagnosticarConexiones(reg, { PA_CONECTORES_OAUTH: '1' });
    expect(d.find((x) => x.conector === 'calendario')).toMatchObject({ semaforo: 'revisar' });
    expect(d.find((x) => x.conector === 'calendario')?.paso).toContain('Termínala');
    expect(d.find((x) => x.conector === 'gmail')?.paso).toContain('Reconéctala');
  });

  it('el botón del panel enseña guía + diagnóstico solo al dueño', async () => {
    const reg = registro();
    const vista = vistaDiagnostico(reg, {});
    expect(vista.text).toContain('pa conexiones conectar github dueño/repo');
    expect(vista.text).toContain('Diagnóstico de cuentas');
    expect(vista.buttons).toEqual([{ label: 'Volver', action: 'cx:ls' }]);
    const ajeno = await atenderConexiones({
      owner: false,
      registro: reg,
      data: CB_CONECTAR_GITHUB,
    });
    expect(ajeno.text).not.toContain('Diagnóstico');
    expect(ajeno.buttons).toEqual([]);
  });
});
