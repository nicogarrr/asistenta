/** Sin outage, adjuntos ni texto parcial: el navegador no debe reintentar un /stop. */
export const DETENIDO = { detenido: true, text: 'Turno detenido.' } as const;

/** El trabajo de otra persona puede estar delante en la cola. No esperar a que acabe.
 * La misma señal se pasa al trabajo para que no se ejecute al salir de la cola. */
export async function hastaCorte<T>(
  trabajo: Promise<T>,
  signal?: AbortSignal,
): Promise<T | typeof DETENIDO> {
  if (!signal) return trabajo;
  const corte = Promise.withResolvers<typeof DETENIDO>();
  const parar = () => corte.resolve(DETENIDO);
  if (signal.aborted) parar();
  else signal.addEventListener('abort', parar, { once: true });
  try {
    const salida = await Promise.race([trabajo, corte.promise]);
    return signal.aborted ? DETENIDO : salida;
  } catch (error) {
    if (signal.aborted) return DETENIDO;
    throw error;
  } finally {
    signal.removeEventListener('abort', parar);
  }
}
