import { fileURLToPath } from 'node:url';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { describe, expect, it } from 'vitest';
import { launchBaseEnv } from '../src/mcp/client.js';
import { createMcpTools, isReadOnlyTool } from '../src/mcp/tools.js';

// Servidor MCP falso con pistas de solo lectura (como las de REA).
const FAKE = fileURLToPath(new URL('./fixtures/mcp-rea-fake.mjs', import.meta.url));

describe('MCP: entorno mínimo y solo lectura (opcionales por servidor)', () => {
  it('con lista de entorno solo pasan esas variables; sin ella, todo como antes', () => {
    const env = { PATH: '/bin', Path: 'C:\\bin', TEMP: '/t', PA_TELEGRAM_TOKEN: 's' };
    expect(Object.keys(launchBaseEnv(env, ['path', 'TEMP'])).sort()).toEqual([
      'PATH',
      'Path',
      'TEMP',
    ]);
    // Sin lista: childEnv, sin credenciales del daemon (endurecimiento de la fase 1).
    expect(launchBaseEnv(env, undefined)).toEqual({ PATH: '/bin', Path: 'C:\\bin', TEMP: '/t' });
  });

  it('solo publica tools de solo lectura o no destructivas y el proceso no ve secretos', async () => {
    process.env.PA_MCP_TEST_SECRET = 'no-debe-verse';
    const cfg = {
      name: 'fake',
      command: process.execPath,
      args: [FAKE],
      envAllowlist: ['PATH'],
      readOnlyOnly: true,
    };
    const tools = await createMcpTools([cfg], [], { resources: false });
    delete process.env.PA_MCP_TEST_SECRET;
    expect(tools.map((t) => t.name).sort()).toEqual([
      'mcp_fake_analyze_app',
      'mcp_fake_env_report',
    ]);
    const report = tools.find((t) => t.name === 'mcp_fake_env_report') as AgentTool;
    // La salida MCP llega envuelta en <mcp_output …> (fase 1): se quita la valla.
    const fenced = ((await report.execute('c', {})).content[0] as { text: string }).text;
    const names = fenced
      .replace(/^<mcp_output[^>]*>\n/, '')
      .replace(/\n<\/mcp_output>$/, '')
      .split(',');
    expect(names).not.toContain('PA_MCP_TEST_SECRET');
    expect(names).toContain('PATH');
  });

  it('sin readOnlyOnly se publican todas, como antes', async () => {
    const tools = await createMcpTools(
      [{ name: 'todo', command: process.execPath, args: [FAKE] }],
      [],
      {
        resources: false,
      },
    );
    expect(tools).toHaveLength(5);
  });

  it('sin pistas, o destructiva aunque diga solo lectura, no cuenta como solo lectura', () => {
    expect(isReadOnlyTool({ name: 'x' })).toBe(false);
    expect(
      isReadOnlyTool({ name: 'x', annotations: { readOnlyHint: true, destructiveHint: true } }),
    ).toBe(false);
    // Solo readOnlyHint: true cuenta (endurecimiento de la fase 1); destructiveHint:false solo no basta.
    expect(isReadOnlyTool({ name: 'x', annotations: { destructiveHint: false } })).toBe(false);
    expect(isReadOnlyTool({ name: 'x', annotations: { readOnlyHint: true } })).toBe(true);
  });
});
