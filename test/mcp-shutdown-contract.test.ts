/**
 * Contrato del mutante M1 de la auditoría de #2597: quitar la llamada a
 * closeAllMcpClients() del apagado del daemon no rompía ningún test. El test
 * funcional (test/mcp-close-all.test.ts) prueba QUÉ hace el cierre; este fija
 * QUE el serveCommand lo invoca, y en el sitio correcto: tras el drain de
 * canales (sin llamadas en vuelo) y antes de cerrar las bases de datos.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

describe('contrato: el apagado del daemon cierra los MCP stdio', () => {
  it('serveCommand llama a closeAllMcpClients tras el drain y antes de cerrar las DBs', () => {
    const src = readFileSync(CLI, 'utf8');
    // Importada desde el módulo que la define.
    expect(src).toContain('closeAllMcpClients,');
    const drain = src.indexOf('await channelDrain;');
    expect(drain, 'no se encontró el drain de canales del apagado').toBeGreaterThan(-1);
    const cierre = src.indexOf('closeAllMcpClients();', drain);
    expect(cierre, 'el apagado no cierra los clientes MCP').toBeGreaterThan(drain);
    const store = src.indexOf('store.close();', cierre);
    expect(store, 'no se encontró el cierre de las DBs tras el de los MCP').toBeGreaterThan(
      cierre,
    );
  });
});
