/**
 * Preload de los bancos locales. Convierte las líneas de métricas en un
 * formato común, sin ejecutar/evaluar el texto ni alterar los bancos.
 */
const log = console.log.bind(console);
console.log = (...args) => {
  let data = args[0];
  if (args.length === 1) {
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        // No era una línea de métricas JSON.
      }
    }
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      log(`PA_TUNEL_RESULTADO ${JSON.stringify(data)}`);
      return;
    }
  }
  log(...args);
};
