/**
 * `closeAllMcpClients()` es el boton de apagado de los servidores MCP stdio: el
 * daemon lo llama al parar (src/cli.ts) para que ningun hijo quede huerfano.
 * Estas pruebas fijan ese contrato sobre un servidor real (el fixture echo),
 * porque la fuga original se vio con el MCP de vendor/tech-pay-spain sobreviviendo
 * al SIGTERM del daemon en la bateria e2e.
 */
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { closeAllMcpClients, createMcpTools } from '../src/mcp/tools.js';

const FIXTURE = fileURLToPath(new URL('./fixtures/mcp-echo-server.mjs', import.meta.url));

async function toolEchoViva() {
  const tools = await createMcpTools([
    { name: 'echo', command: process.execPath, args: [FIXTURE] },
  ]);
  const echo = tools.find((tool) => tool.name === 'mcp_echo_echo');
  if (!echo) throw new Error('falta la tool echo');
  return echo;
}

describe('closeAllMcpClients', () => {
  it('cierra los clientes vivos: las llamadas dejan de llegar al servidor', async () => {
    const echo = await toolEchoViva();
    // Antes del cierre el servidor responde: el proceso esta vivo.
    const antes = await echo.execute('llamada-antes', { text: 'hola' });
    expect(antes.isError ?? false).toBe(false);

    closeAllMcpClients();

    // Despues del cierre la llamada ya no llega al servidor (cliente cerrado).
    const despues = await echo.execute('llamada-despues', { text: 'hola' });
    expect(despues.isError).toBe(true);
  });

  it('es idempotente y deja el registro vacio para el siguiente arranque', async () => {
    await toolEchoViva();
    closeAllMcpClients();
    // Segundo cierre: no hay nada registrado y no lanza.
    expect(() => closeAllMcpClients()).not.toThrow();
    // Y un nuevo createMcpTools arranca un servidor fresco que responde.
    const echo = await toolEchoViva();
    const result = await echo.execute('llamada-nueva', { text: 'ola' });
    expect(result.isError ?? false).toBe(false);
    closeAllMcpClients();
  });
});
