// ¿Es pública esta IP literal? Hoja sin dependencias: la usan la guarda de
// fetch y el proxy del navegador, que antes cerraban un ciclo de 4 módulos
// por esta función (PR5, rotura de ciclos SCC).
import { BlockList, isIP } from 'node:net';

/** Non-public ranges, checked on the *resolved* address (the lexical gate misses DNS names). */
const PRIVATE_RANGES = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.168.0.0', 16],
  ['192.88.99.0', 24], // 6to4 relay anycast (obsoleto)
  ['198.18.0.0', 15],
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  PRIVATE_RANGES.addSubnet(net, bits, 'ipv4');
}
for (const [net, bits] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10], // site-local (obsoleto, RFC 3879): no es Internet público
  ['100::', 64], // discard-only (RFC 6666)
  ['2001::', 32], // Teredo: lleva incrustada la IPv4 del servidor y la del cliente
  ['2001:db8::', 32], // documentación
  ['64:ff9b:1::', 48], // NAT64 de uso local (RFC 8215): puede llevar una IPv4 privada
  ['ff00::', 8],
] as const) {
  PRIVATE_RANGES.addSubnet(net, bits, 'ipv6');
}

/** Parse an IPv6 literal to its 16 bytes, or null when it is not one. */
function ipv6Bytes(ip: string): number[] | null {
  let text = ip.split('%')[0] ?? ip;
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const o = dotted.slice(1, 5).map(Number);
    if (o.some((n) => n > 255)) return null;
    text = `${text.slice(0, dotted.index)}${(((o[0] as number) << 8) | (o[1] as number)).toString(16)}:${(((o[2] as number) << 8) | (o[3] as number)).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;
  const groups = [...head, ...(halves.length === 2 ? Array(missing).fill('0') : []), ...tail];
  const bytes: number[] = [];
  for (const g of groups) {
    const v = Number.parseInt(g, 16);
    if (!Number.isFinite(v) || v < 0 || v > 0xffff) return null;
    bytes.push(v >> 8, v & 255);
  }
  return bytes.length === 16 ? bytes : null;
}

/** IPv4 embedded in an IPv6 form that routes to it (compatible, NAT64, 6to4), if any. */
function embeddedIpv4(ip: string): string | null {
  const b = ipv6Bytes(ip);
  if (!b) return null;
  const quad = (i: number): string => `${b[i]}.${b[i + 1]}.${b[i + 2]}.${b[i + 3]}`;
  const zeros = (n: number): boolean => b.slice(0, n).every((x) => x === 0);
  // ::a.b.c.d (IPv4-compatible); :: and ::1 stay with the plain ranges below.
  if (zeros(12) && b.slice(12).some((x) => x !== 0) && !(zeros(15) && b[15] === 1)) return quad(12);
  // 64:ff9b::/96 (NAT64)
  if (
    b[0] === 0x00 &&
    b[1] === 0x64 &&
    b[2] === 0xff &&
    b[3] === 0x9b &&
    b.slice(4, 12).every((x) => x === 0)
  )
    return quad(12);
  // ::ffff:0:a.b.c.d (IPv4-translated, SIIT RFC 2765): un traductor lo entrega a la IPv4
  if (zeros(8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) return quad(12);
  // 2002::/16 (6to4): the IPv4 sits in bytes 2-5
  if (b[0] === 0x20 && b[1] === 0x02) return quad(2);
  return null;
}

/** True when the literal IP is public. IPv4-mapped IPv6 (::ffff:a.b.c.d) is judged as IPv4. */
export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return false;
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped?.[1]) return isPublicIp(mapped[1]);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
    if (hex) {
      const hi = Number.parseInt(hex[1] as string, 16);
      const lo = Number.parseInt(hex[2] as string, 16);
      return isPublicIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
  }
  if (family === 6) {
    const inner = embeddedIpv4(ip);
    if (inner && !isPublicIp(inner)) return false;
  }
  return !PRIVATE_RANGES.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}
