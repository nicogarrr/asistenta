/** Preload exclusivo de la sonda: fetch se limita al modelo de chat del loopback. */
const fetchOriginal = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') {
    return Promise.reject(new Error('La prueba de memoria solo admite fetch hacia loopback'));
  }
  return fetchOriginal(input, { ...init, redirect: 'error' });
};
