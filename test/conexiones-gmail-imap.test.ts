import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server, type TLSSocket } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buscarPorDefecto, cuentaGmail } from '../src/conexiones/gmail.js';

/**
 * Protocolo real: imapflow de verdad contra un servidor IMAP falso en 127.0.0.1 (TLS con un
 * certificado de usar y tirar) que apunta cada comando. Lo que se fija: el buzón se abre con
 * EXAMINE, el cuerpo se pide con BODY.PEEK y NO sale ningún comando que cambie algo en el Gmail
 * de Nico (STORE, EXPUNGE, DELETE, COPY, MOVE, APPEND, SELECT, CREATE, RENAME...) ni se toca \Seen.
 */
const CLAVE = 'abcdefghijklmnop';
const CORREO =
  'From: Ana <ana@x.com>\r\nTo: nico@gmail.com\r\nSubject: Hola\r\nDate: Mon, 07 Dec 2026 10:00:00 +0000\r\nMessage-ID: <1@x>\r\nContent-Type: text/plain\r\n\r\nCUERPO\r\n';

let dir: string;
let servidor: Server;
let puerto = 0;
let comandos: string[] = [];
let rechazar = false;
const previo = process.env.NODE_TLS_REJECT_UNAUTHORIZED;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'imap-falso-'));
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      join(dir, 'k.pem'),
      '-out',
      join(dir, 'c.pem'),
      '-days',
      '2',
      '-subj',
      '/CN=localhost',
    ],
    { stdio: 'ignore' },
  );
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  servidor = createServer(
    { key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) },
    (s: TLSSocket) => {
      s.write('* OK IMAP falso listo\r\n');
      let buf = '';
      s.on('data', (d) => {
        buf += d.toString('latin1');
        let i = buf.indexOf('\r\n');
        while (i >= 0) {
          const linea = buf.slice(0, i);
          buf = buf.slice(i + 2);
          i = buf.indexOf('\r\n');
          const [tag = '', ...resto] = linea.split(' ');
          const cmd = resto.join(' ');
          const verbo =
            (resto[0] ?? '').toUpperCase() === 'UID'
              ? `UID ${(resto[1] ?? '').toUpperCase()}`
              : (resto[0] ?? '').toUpperCase();
          comandos.push(cmd.replace(CLAVE, '***'));
          if (verbo === 'CAPABILITY') {
            s.write(`* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n${tag} OK ok\r\n`);
          } else if (verbo === 'LOGIN' || verbo === 'AUTHENTICATE') {
            s.write(
              rechazar
                ? `${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`
                : `${tag} OK entrado\r\n`,
            );
          } else if (verbo === 'EXAMINE' || verbo === 'SELECT') {
            s.write(
              `* 1 EXISTS\r\n* 0 RECENT\r\n* FLAGS (\\Seen)\r\n* OK [UIDVALIDITY 1] x\r\n* OK [UIDNEXT 2] x\r\n${tag} OK [READ-ONLY] ok\r\n`,
            );
          } else if (verbo === 'UID SEARCH' || verbo === 'SEARCH') {
            s.write(`* SEARCH 1\r\n${tag} OK ok\r\n`);
          } else if (verbo === 'UID FETCH' || verbo === 'FETCH') {
            const n = Buffer.byteLength(CORREO);
            const conCuerpo = /BODY/i.test(cmd);
            s.write(
              `* 1 FETCH (UID 1 FLAGS () ENVELOPE ("Mon, 07 Dec 2026 10:00:00 +0000" "Hola" (("Ana" NIL "ana" "x.com")) NIL NIL (("Nico" NIL "nico" "gmail.com")) NIL NIL NIL "<1@x>") ${conCuerpo ? `BODY[] {${n}}\r\n${CORREO}` : ''})\r\n${tag} OK ok\r\n`,
            );
          } else if (verbo === 'LOGOUT') {
            s.write(`* BYE adiós\r\n${tag} OK ok\r\n`);
            s.end();
          } else {
            s.write(`${tag} OK ok\r\n`);
          }
        }
      });
      s.on('error', () => undefined);
    },
  );
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  puerto = (servidor.address() as AddressInfo).port;
});

afterAll(async () => {
  if (previo === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previo;
  await new Promise<void>((r) => servidor.close(() => r()));
  rmSync(dir, { recursive: true, force: true });
});

const cuenta = () => ({
  ...cuentaGmail('nico@gmail.com', CLAVE),
  imapHost: '127.0.0.1',
  imapPort: puerto,
});

describe('Gmail por IMAP real contra un servidor falso', () => {
  it('abre con EXAMINE, NO pide el cuerpo (solo sobre y flags) y no manda ningún comando que escriba', async () => {
    comandos = [];
    rechazar = false;
    const r = await buscarPorDefecto(cuenta(), { from: 'ana' }, 5, 15_000);
    expect(r).toHaveLength(1);
    expect(r[0]?.subject).toBe('Hola');
    expect(r[0]?.text).toBe('');
    expect(comandos.some((c) => /^EXAMINE\b/i.test(c))).toBe(true);
    expect(comandos.some((c) => /^UID FETCH 1 \(UID FLAGS ENVELOPE\)$/i.test(c))).toBe(true);
    for (const c of comandos) {
      expect(c, c).not.toMatch(/BODY|RFC822|\bTEXT\b/i);
      expect(c, c).not.toMatch(
        /(^|\s)(STORE|EXPUNGE|DELETE|COPY|MOVE|APPEND|SELECT|CREATE|RENAME|SUBSCRIBE|UNSUBSCRIBE|IDLE)\b/i,
      );
      expect(c, c).not.toMatch(/\\Seen|\\Deleted|\+FLAGS|-FLAGS/i);
    }
  });

  it('el camino que sí lee cuerpos (searchMail por defecto) usa BODY.PEEK, nunca BODY[ a secas', async () => {
    comandos = [];
    rechazar = false;
    const { searchMail } = await import('../src/mail/client.js');
    const r = await searchMail(cuenta(), {}, 5, 15_000);
    expect(r[0]?.text).toContain('CUERPO');
    expect(comandos.some((c) => /BODY\.PEEK\[/i.test(c))).toBe(true);
    for (const c of comandos) {
      expect(c, c).not.toMatch(/BODY\[/i);
      expect(c, c).not.toMatch(/(^|\s)(STORE|EXPUNGE|DELETE|COPY|MOVE|APPEND|SELECT)\b/i);
    }
  });

  it('contraseña rechazada: el error trae authenticationFailed y no se manda nada más', async () => {
    comandos = [];
    rechazar = true;
    const { esFalloDeAcceso } = await import('../src/conexiones/gmail.js');
    const e = await buscarPorDefecto(cuenta(), {}, 1, 15_000).catch((x) => x);
    expect(esFalloDeAcceso(e)).toBe(true);
    expect(comandos.some((c) => /^(EXAMINE|SELECT|UID)/i.test(c))).toBe(false);
    rechazar = false;
  });
});
