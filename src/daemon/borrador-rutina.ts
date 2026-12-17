/**
 * /cron borrador no es /cron probar: este último ejecuta una rutina real.
 * Solo plantillas cerradas, nunca instrucciones, credenciales ni correos del
 * usuario. Tampoco recibe Store, un planificador o un transporte de correo.
 */
import { formatCents } from '../ahorro/propuesta.js';
import { parseCharge, scanMoney } from '../ojo-charges.js';
import { foldAccents } from '../text.js';
import { mailMatches } from '../triggers.js';

type BorradorFactura = { minimo: number; caduca: number };

const DURACION = 10 * 60_000;
const MAX_HILOS = 16;
const USO = 'Prueba «/cron borrador factura» o «/cron borrador factura desde 30 €».';
const SIN_BORRADOR = `No hay borrador en este hilo. ${USO}`;

function plantilla(texto: string, ahora: number): BorradorFactura | null {
  const frase = /^cuando llegue una factura,? prepara un resumen y dejalo aqui\.?$/;
  const orden = frase.test(texto) ? 'factura' : texto;
  const m =
    /^facturas?(?: desde ((?:\d{1,7}|\d{1,3}(?:\.\d{3}){1,2})(?:,\d{2})? ?(?:€|euros?)))?$/.exec(
      orden,
    );
  if (!m) return null;
  let minimo = 0;
  if (m[1]) {
    const { bad, cents } = scanMoney(m[1]);
    if (bad || cents.length !== 1 || !cents[0]) return null;
    minimo = cents[0];
  }
  return { minimo, caduca: ahora + DURACION };
}

function vista(b: BorradorFactura): string {
  const importe = b.minimo ? `de ${formatCents(b.minimo)} o más` : 'en euros';
  return [
    'Borrador de facturas · inactivo',
    `Si el asunto contiene «factura» y un único importe ${importe}, te avisaría. Omitiría ofertas e importes dudosos.`,
    'Lectura: solo remitente y asunto, sin cuerpo ni adjuntos.',
    'Verías el remitente y el importe solo en este chat privado. No confirma un cobro.',
    'No accede a tu correo. Caduca a los 10 minutos de crearlo o al reiniciar.',
    '«/cron borrador ensayar» usa ejemplos ficticios. Para quitarlo: «/cron borrador descartar».',
  ].join('\n');
}

// Conjunto cerrado. La etiqueta de salida es nuestra: nunca se reproduce un
// remitente ni el texto de un asunto, que en el mundo real serían de terceros.
const EJEMPLOS = [
  ['Luz', 'Factura de diciembre: 49,90 €'],
  ['Internet', 'Tu FACTURA: 19,90 EUR'],
  ['Móvil', 'Oferta: ahorra 900,00 € en la factura'],
  ['Agua', 'Factura: 101,00 € o 199,00 €'],
  ['Gas', 'Tu factura ya está disponible'],
  ['Seguro', 'Recibo de 250,00 €'],
] as const;

function ensayo(b: BorradorFactura): string {
  const avisos: string[] = [];
  let debajo = 0;
  for (const [nombre, subject] of EJEMPLOS) {
    const from = `${foldAccents(nombre)}@ejemplo.invalid`;
    if (!mailMatches('asunto:factura', { from, subject })) continue;
    // El mismo detector conservador que usa el ojo. No se le da un cuerpo.
    const cargo = parseCharge({
      from,
      subject,
      text: '',
      id: 'ensayo',
      to: [],
      at: 0,
      seen: false,
      folder: '',
    });
    if (!cargo) continue;
    if (cargo.cents < b.minimo) {
      debajo++;
      continue;
    }
    avisos.push(`• ${nombre}: posible factura de ${formatCents(cargo.cents)} según el asunto.`);
  }
  return [
    'Ensayo con ejemplos ficticios · solo en este chat privado',
    ...(b.minimo ? [`Mínimo: ${formatCents(b.minimo)}.`] : []),
    `Avisos: ${avisos.length} de ${EJEMPLOS.length}.`,
    ...avisos,
    `Omitidos: ${EJEMPLOS.length - avisos.length - debajo} sin factura clara${debajo ? ` y ${debajo} por debajo del mínimo` : ''}.`,
    'No he consultado tu correo ni activado nada. Para quitarlo: «/cron borrador descartar».',
  ].join('\n');
}

/** Un borrador por hilo y proceso, sin temporizador, alta ni historial de ejecuciones. */
export function crearBorradoresRutina() {
  const porHilo = new Map<string, BorradorFactura>();
  return (hilo: string, args: string): string => {
    const ahora = Date.now();
    for (const [key, b] of porHilo) if (b.caduca <= ahora) porHilo.delete(key);
    const texto = foldAccents(args);
    const anterior = porHilo.get(hilo);
    if (!texto || texto === 'ver') return anterior ? vista(anterior) : SIN_BORRADOR;
    if (texto === 'descartar') {
      return porHilo.delete(hilo) ? 'Borrador descartado. No he tocado tus rutinas.' : SIN_BORRADOR;
    }
    if (texto === 'ensayar' || texto === 'ensayo')
      return anterior ? ensayo(anterior) : SIN_BORRADOR;

    const siguiente = plantilla(texto, ahora);
    if (!siguiente) return `No he cambiado nada. Es solo un ensayo, no se puede activar. ${USO}`;
    if (!anterior && porHilo.size >= MAX_HILOS) {
      return 'Hay demasiados borradores. Descarta uno en su hilo o espera a que caduque.';
    }
    porHilo.set(hilo, siguiente);
    return vista(siguiente);
  };
}
