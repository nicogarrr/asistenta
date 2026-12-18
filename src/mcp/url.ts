// Validación de URL MCP en hoja sin dependencias: la usan http-client y
// oauth, que antes se importaban en círculo por ella (PR5, ciclos SCC).

/** `https:` siempre; `http:` solo hacia el propio equipo. Devuelve null si no vale. */
export function checkMcpUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === 'https:') return url;
  if (url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host)) return url;
  return null;
}
