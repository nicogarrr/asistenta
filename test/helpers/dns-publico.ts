import { setHostResolverForTests } from '../../src/host-resolver.js';

/**
 * DNS determinista para toda la suite (setupFiles en vitest.config.ts).
 *
 * Los tests ya simulan la red (fetch falso, servidores locales, yt-dlp
 * falso), pero la puerta SSRF resolvía el nombre con el DNS real de la
 * máquina: tras un proxy de salida con DNS sintético todo nombre público
 * resuelve a 198.18.0.0/15 —rango privado— y la puerta rechazaba
 * ejemplo.es, example.org o github.com como «dirección privada» (25 tests
 * en rojo solo por el entorno). Aquí todo nombre «público» resuelve a una
 * IP pública fija y los nombres locales siguen resolviendo a loopback,
 * para que las guardas que los rechazan sigan ejerciéndose. Los tests que
 * prueban la resolución en sí pasan su propio resolver a
 * isFetchableResolved / al proxy guardián y no dependen de esto.
 */
const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.home', '.lan', '.intranet'];

setHostResolverForTests(async (host) => {
  const bare = host.toLowerCase().replace(/\.$/, '');
  if (bare === 'localhost' || LOCAL_SUFFIXES.some((s) => bare.endsWith(s))) {
    return ['127.0.0.1'];
  }
  // 93.184.216.34: IP pública estable (example.com). Nunca se conecta a
  // ella desde un test: la red está simulada o el destino es local.
  return ['93.184.216.34'];
});
