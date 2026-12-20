import { setTimeout as pausa } from 'node:timers/promises';
import { PuenteMovil } from './puente.js';

export function duracionScrollX(texto: string): number | null {
  const match = /^(?:quiero que |por favor,? )?(?:entres?|entra|abras?|abre) (?:en )?(?:(?:x|twitter) en (?:mi |el )?iphone|(?:mi |el )?iphone) y (?:empieza a |empieces a |haz |hagas )?(?:scroll(?:es|ees|ea|ear|ar)?|desliza|deslices)(?: hacia abajo)?(?: en (?:x|twitter))? (?:durante |por )?(\d{1,4}|dos|un) *(minutos?|min|m|segundos?|seg|s)\.?$/iu.exec(texto.trim().replace(/\s+/g, ' '));
  if (!match || !/\b(?:x|twitter)\b/i.test(texto)) return null;
  const n = ({ dos: 2, un: 1 } as Record<string, number>)[match[1]!.toLowerCase()] ?? Number(match[1]);
  return n * (/^m/i.test(match[2]!) ? 60000 : 1000);
}

let ocupado = false;
export async function scrollX(ms: number, activo: () => boolean,
  permiso: (args: Record<string, unknown>) => Promise<boolean>,
  avance: (n: number) => void, signal?: AbortSignal, puente = PuenteMovil.desdeEnv()) {
  if (ocupado) return 'Ya hay un desplazamiento en curso en X.';
  if (ms < 1000 || ms > 3600000) return 'Indica una duración entre un segundo y una hora.';
  ocupado = true;
  let n = 0;
  let inicio = 0;
  const parcial = (motivo: string) => 'Paré tras ' + n + ' desplazamientos en X. ' + motivo;
  try {
    const app = 'com.atebits.Tweetie2';
    if (!activo() || !(await permiso({ action: 'abrir', app })) || !activo()) return parcial('Apertura cancelada.');
    const abierto = await puente.llamar({ plataforma: 'iphone', accion: 'abrir', app }, signal);
    if (!abierto.ok) return parcial(abierto.texto);
    await pausa(1200, undefined, { signal });
    inicio = performance.now();
    const fin = inicio + ms;
    while (activo() && performance.now() < fin) {
      const paso = performance.now();
      if (!(await permiso({ action: 'deslizar', etiqueta: 'Desplazar X hacia abajo' }))) return parcial('Gesto denegado.');
      if (!activo() || performance.now() >= fin) break;
      const r = await puente.llamar({ plataforma: 'iphone', accion: 'scroll_x' }, signal);
      if (!r.ok || r.entrega !== 'hecho') return parcial(r.texto);
      avance(++n);
      await pausa(Math.max(0, Math.min(fin, paso + 5000) - performance.now()), undefined, { signal });
    }
    if (!activo() || !n) return parcial('Se interrumpió el turno.');
    return 'X en el iPhone: ' + n + ' desplazamientos hacia abajo en ' +
      Math.round((performance.now() - inicio) / 1000) + ' segundos.';
  } catch {
    return parcial('Se interrumpió la conexión o el turno. No repetí el último gesto.');
  } finally {
    ocupado = false;
  }
}
