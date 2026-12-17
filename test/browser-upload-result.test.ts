import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { formatApprovalQuestion } from '../src/approval-text.js';
import { BrowserService } from '../src/browser/service.js';
import { configurarAdjuntos } from '../src/mail/adjuntos.js';
import { Gate } from '../src/permissions.js';
import { createBrowserTool } from '../src/tools/browser.js';
import { describeBrowser } from './helpers/real-browser.js';

const head = 'La página podría enviar el fichero automáticamente al seleccionarlo.';
const reason = 'downloads a file from the page or uploads a file from this PC';

it('explains possible automatic upload even if the approval has no browser hint', () => {
  const call = {
    tool: 'browser',
    args: { action: 'upload', selector: '#file', file: 'factura.pdf' },
    actor: 'a',
  };
  const question = formatApprovalQuestion(call, reason);
  expect(question).toContain(head);
  expect(question).toContain('factura.pdf');
  expect(question).toContain('#file');
  expect(formatApprovalQuestion({ ...call, args: { action: 'download' } }, reason)).not.toContain(
    head,
  );
});

describeBrowser('selecting a file does not verify delivery', () => {
  const root = mkdtempSync(join(tmpdir(), 'pa-upload-result-'));
  const scope = 'upload-result#main';
  const service = new BrowserService({
    channel: (process.env.PA_BROWSER_CHANNEL ?? 'chromium') as 'chrome' | 'msedge' | 'chromium',
    profilesDir: join(root, 'profiles'),
    timeoutMs: 6000,
    policy: {
      allowPrivateHosts: true,
      autoApprove: true,
      approve: async () => true,
      adSkipIntervalMs: 0,
    },
  });
  const tool = createBrowserTool(service, () => scope);
  const fixture = '%PDF-1.4 factura inventada para la prueba';
  const dir = join(root, 'Descargas');
  const receipts: string[] = [];
  const server = createServer((req, res) => {
    if (req.url === '/receipt' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        receipts.push(Buffer.concat(chunks).toString());
        res.end('Recibido por el servidor');
      });
      return;
    }
    const automatic = req.url === '/auto';
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><form><input id="file" type="file" aria-label="Adjuntar factura"><button type="submit">Enviar factura</button></form><p id="status"></p>
      <script>
        const field = document.querySelector('#file');
        async function send(e) {
          e.preventDefault();
          const response = await fetch('/receipt', { method:'POST', body:field.files[0] });
          document.querySelector('#status').textContent = await response.text();
        }
        ${automatic ? "field.addEventListener('change', send);" : "document.querySelector('form').addEventListener('submit', send);"}
      </script>`);
  });
  let base: string;
  beforeAll(async () => {
    mkdirSync(dir);
    writeFileSync(join(dir, 'factura.pdf'), fixture);
    configurarAdjuntos({
      creadosDir: join(root, 'creados'),
      stateDir: join(root, 'estado'),
      roots: [dir],
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    configurarAdjuntos(null);
    await service.closeAll();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });

  it.each(['manual', 'auto'])(
    'uses the same actual approval and honest wording in the %s form',
    async (mode) => {
      receipts.length = 0;
      await service.open(scope, `${base}/${mode}`, { visible: false });
      const args = { action: 'upload', selector: '#file', file: 'factura.pdf' };
      const hint = await tool.gateHint(args);
      let question = '';
      let asked = 0;
      const gate = new Gate({
        approver: (call, approvalReason) => {
          asked += 1;
          question = formatApprovalQuestion(call, approvalReason);
          return true;
        },
      });
      expect(
        (await gate.check(scope, { tool: 'browser', args: { ...args, _target: hint }, actor: 'a' }))
          .verdict,
      ).toBe('allow');
      expect(asked).toBe(1);
      expect(question).toContain(head);
      expect(question).toContain('Adjuntar factura');
      expect(question).toContain('factura.pdf');
      expect(receipts).toEqual([]);

      const result = await tool.execute(mode, args as never);
      expect(result.details).toMatchObject({ ok: true, delivery: 'unverified' });
      const response = (result.content[0] as { text: string }).text;
      expect(response).toContain('No he comprobado si la página lo envió');
      expect(response).toContain('antes de pulsar Enviar o repetir');
      expect(response).not.toContain('Todavía no se ha enviado nada');

      const selected = await service.execJs(
        scope,
        `return await page.evaluate(() => document.querySelector('#file').files[0]?.name)`,
      );
      expect(selected.text).toBe('factura.pdf');
      const acknowledged = await service.waitFor(
        scope,
        { text: 'Recibido por el servidor' },
        mode === 'auto' ? 1200 : 250,
      );
      expect(acknowledged.ok).toBe(mode === 'auto');
      expect(receipts).toEqual(mode === 'auto' ? [fixture] : []);
    },
    20000,
  );
});
