/**
 * node --import tsx qa/bench-voz-silencio.ts
 *
 * Comparación offline y pareada de la espera de /voz, NO de STT ni de un iPhone.
 * Requiere espeak-ng 1.52.0 (voz es) en PATH. No abre un micro, no reproduce ni
 * envía el audio, no inicializa un agente. Reloj y analizador simulados.
 * Diseño, referencia y criterios de aceptación: qa/voz-silencio.md.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { resampleLinear, wavToPcm } from '../src/voice/audio.js';
import { renderVozPage } from '../src/webui/voz-page.js';

const pares = [
  ['Para', 'no, sigue con el correo'],
  ['Baja una pantalla', 'y vuelve arriba'],
  ['Abre el mapa', 'sin usar mi ubicación'],
  ['Envía el mensaje', 'no, espera, solo léelo'],
] as const;
const pausas = [0, 350, 700, 900, 1100, 1250, 1500]; // 0 = el prefijo solo
const ritmos = [145, 180, 215];
const entornos = ['limpio', 'ruido', 'eco'] as const;
type Entorno = (typeof entornos)[number] | 'golpe';

const version = execFileSync('espeak-ng', ['--version'], { encoding: 'utf8' })
  .split(/\s+Data at:/)[0]
  ?.trim();
if (!version?.endsWith(' 1.52.0'))
  throw new Error('Usa espeak-ng 1.52.0 para comparar la misma voz.');
const corpus = createHash('sha256');
const memoria = new Map<string, Float32Array>();
function frase(texto: string, ritmo: number, hz: number) {
  const clave = [texto, ritmo, hz].join(':');
  const anterior = memoria.get(clave);
  if (anterior) return anterior;
  const wav = execFileSync('espeak-ng', ['-v', 'es', '-s', String(ritmo), '--stdout', texto], {
    timeout: 5000,
  });
  // --stdout no conoce el largo final. Validar la cabecera PCM antes de ajustarlo.
  if (wav.length <= 44 || wav.toString('ascii', 36, 40) !== 'data')
    throw new Error('WAV inesperado');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - 44, 40);
  corpus.update(clave).update(wav);
  const audio = wavToPcm(wav);
  const pcm = resampleLinear(audio.samples, audio.sampleRate, hz);
  // El hueco entre partes se fija después de retirar el silencio del sintetizador.
  let a = 0,
    b = pcm.length;
  while (a < b && Math.abs(pcm[a] ?? 0) < 0.003) a++;
  while (b > a && Math.abs(pcm[b - 1] ?? 0) < 0.003) b--;
  if (a === b) throw new Error('Voz vacía');
  const voz = pcm.subarray(a, b);
  memoria.set(clave, voz);
  return voz;
}

// La referencia es el JS que entrega /voz; si cambia su contrato el banco se para.
function referencia() {
  const codigo = renderVozPage().match(
    /function vigilarNivelYSilencio\(autoParar\)[\s\S]*?\n {2}\}/,
  )?.[0];
  if (!codigo) throw new Error('No se encuentra el detector de la página');
  let ahora = 0,
    rms = -1,
    fin = false;
  let pulso: (() => void) | undefined;
  const bloque = new Uint8Array(1024);
  class AudioContext {
    createMediaStreamSource() {
      return { connect() {} };
    }
    createAnalyser() {
      return { getByteTimeDomainData: (b: Uint8Array) => b.set(bloque) };
    }
  }
  const iniciar: () => void = runInNewContext(`${codigo}\n;() => vigilarNivelYSilencio(true)`, {
    window: { AudioContext },
    flujo: {},
    Date: { now: () => ahora },
    fijarNivel(n: number) {
      rms = n;
    },
    parar() {
      fin = true;
    },
    setInterval(fn: () => void, ms: number) {
      if (ms !== 100) throw new Error('El periodo de la página ha cambiado');
      pulso = fn;
      return 1;
    },
  });
  return {
    bloque,
    inicio() {
      ahora = 0;
      fin = false;
      pulso = undefined;
      iniciar();
      if (!pulso) throw new Error('El detector no arrancó');
    },
    medir(ms: number) {
      ahora = ms;
      rms = -1;
      pulso?.();
      if (rms < 0) throw new Error('No llegó la lectura RMS');
      return { rms, fin };
    },
  };
}

const pagina = referencia();
type Caso = {
  hz: number;
  fase: number;
  ambiente: Entorno;
  ganancia: number;
  a: Float32Array;
  b?: Float32Array;
  pausa: number;
  eco: Float32Array;
};

// Solo se muestrean los últimos 1024 valores en cada tic de 100 ms, no un RMS
// continuo. El eco es otra frase atenuada a partir de los 200 ms. Ruido reproducible.
function senal(c: Caso) {
  const inicio = Math.round(((300 + c.fase) * c.hz) / 1000);
  const segunda = inicio + c.a.length + Math.round((c.pausa * c.hz) / 1000);
  const acaba = ((segunda + (c.b?.length ?? 0)) * 1000) / c.hz;
  let semilla = 17 + c.fase;
  const llenar = (ms: number) => {
    const desde = Math.round((ms * c.hz) / 1000) - pagina.bloque.length;
    for (let j = 0; j < pagina.bloque.length; j++) {
      const i = desde + j;
      const voz = i >= segunda ? c.b?.[i - segunda] : c.a[i - inicio];
      let valor = (voz ?? 0) * c.ganancia;
      if (c.ambiente === 'eco') valor += 0.2 * (c.eco[i - c.hz / 5] ?? 0);
      if (c.ambiente === 'golpe' && ms === 500) valor += j % 2 ? 0.09 : -0.09;
      if (c.ambiente === 'ruido') {
        semilla = (Math.imul(1664525, semilla) + 1013904223) >>> 0;
        valor += (semilla / 2147483648 - 1) * 0.032;
      }
      pagina.bloque[j] = Math.max(0, Math.min(255, Math.floor(128 * (1 + valor))));
    }
  };
  return { llenar, acaba, segunda: (segunda * 1000) / c.hz };
}

// El candidato solo conoce lecturas pasadas: si ya oyó una pausa de 300 ms,
// ve fondo alto o hay poca voz, conserva el cierre largo. Nunca lee el guion.
function medir(c: Caso) {
  const pcm = senal(c);
  pagina.inicio();
  let voces = 0,
    fondo = 0,
    pausa = 0,
    vacila = false;
  let fijo = 0,
    adaptativo = 0;
  for (let ms = 100; ms <= 60_100; ms += 100) {
    pcm.llenar(ms);
    const { rms, fin } = pagina.medir(ms);
    if (ms <= 200) fondo = Math.max(fondo, rms);
    if (rms > 0.04) {
      vacila ||= pausa >= 300;
      voces++;
      pausa = 0;
    } else if (voces > 0) pausa += 100;
    const espera = fondo < 0.015 && voces >= 3 && !vacila ? 900 : 1400;
    if (!fijo && pausa >= 900) fijo = ms;
    if (!adaptativo && pausa >= espera) adaptativo = ms;
    if (fin) {
      if (ms < 60_100 && (pausa !== 1400 || !adaptativo || !fijo))
        throw new Error('Cambió el control: actualiza los candidatos antes de comparar.');
      return {
        ambiente: c.ambiente,
        pausa: c.pausa,
        fin: pcm.acaba,
        segunda: pcm.segunda,
        actual: ms,
        fijo: fijo || ms,
        adaptativo: adaptativo || ms,
      };
    }
  }
  throw new Error('Sin cierre a 60,1 s');
}

type Fila = ReturnType<typeof medir>;
const perfiles = ['actual', 'fijo', 'adaptativo'] as const;
function percentil(ns: number[], p: number) {
  if (!ns.length) return null;
  const valor = [...ns].sort((a, b) => a - b)[Math.ceil(p * ns.length) - 1];
  return valor === undefined ? null : Math.round(valor);
}
function resumen(filas: Fila[], perfil: (typeof perfiles)[number]) {
  const completas = filas.filter((f) => f[perfil] >= f.fin && f[perfil] < 60100);
  const esperas = completas.map((f) => f[perfil] - f.fin);
  const referenciaCompleta = filas.filter((f) => f.actual >= f.fin && f.actual < 60100);
  const nuevas = referenciaCompleta.filter((f) => f[perfil] < f.fin);
  return {
    perfil,
    n: filas.length,
    completas: completas.length,
    cortadas: filas.filter((f) => f[perfil] < f.fin).length,
    sinSegundaParte: filas.filter((f) => f.pausa > 0 && f[perfil] <= f.segunda).length,
    referenciaCompleta: referenciaCompleta.length,
    cortesNuevos: nuevas.length,
    sinSegundaNuevos: nuevas.filter((f) => f.pausa > 0 && f[perfil] <= f.segunda).length,
    tope: filas.filter((f) => f[perfil] === 60100).length,
    p50: percentil(esperas, 0.5),
    p95: percentil(esperas, 0.95),
  };
}
function* frases(hz: number) {
  for (const [primera, ultima] of pares) {
    for (const ritmo of ritmos) {
      yield { a: frase(primera, ritmo, hz), final: frase(ultima, ritmo, hz), primera };
    }
  }
}

const filas: Fila[] = [];
const rectificaciones: Fila[] = [];
const controles: Fila[] = [];
for (const hz of [44100, 48000]) {
  const eco = frase('Tengo lista la respuesta, dime si necesitas algo más.', 165, hz);
  for (const fase of [0, 30, 70]) {
    for (const ambiente of [...entornos, 'golpe'] as const) {
      controles.push(
        medir({ hz, fase, ambiente, eco, a: new Float32Array(), pausa: 0, ganancia: 1 }),
      );
    }
    for (const { a, final, primera } of frases(hz)) {
      for (const ambiente of entornos) {
        for (const ganancia of [0.65, 1]) {
          for (const pausa of pausas) {
            const b = pausa ? final : undefined;
            const fila = medir({ hz, fase, ambiente, eco, ganancia, a, b, pausa });
            filas.push(fila);
            if (pausa && primera === 'Envía el mensaje') rectificaciones.push(fila);
          }
        }
      }
    }
  }
}

const tabla = (grupo: Fila[]) => perfiles.map((p) => resumen(grupo, p));
const sinOrden = [...entornos, 'golpe'].map((ambiente) => {
  const grupo = controles.filter((f) => f.ambiente === ambiente);
  return {
    ambiente,
    n: grupo.length,
    antesDelTope: perfiles.map((p) => grupo.filter((f) => f[p] < 60100).length),
  };
});
const comunes = filas.filter((f) => perfiles.every((p) => f[p] >= f.fin && f[p] < 60100));
const cortas = filas.filter((f) => f.pausa === 0);
const diferencia = cortas.map((f) => f.actual - f.adaptativo);
const huella = corpus.digest('hex');
if (huella !== 'c6667e12c35c46760381d176856b46335dde71e832afe075d9a12d351e72852a') {
  throw new Error(
    `La voz no coincide con la referencia: ${huella}. Comprueba versión y datos de eSpeak NG.`,
  );
}
console.log(
  JSON.stringify(
    {
      version,
      sha256: huella,
      rectificaciones: tabla(rectificaciones),
      ahorroPareadoCortasMs: {
        p50: percentil(diferencia, 0.5),
        p95: percentil(diferencia, 0.95),
        sinCambio: diferencia.filter((d) => d === 0).length,
      },
      todo: tabla(filas),
      pareadas: tabla(comunes),
      porPausa: pausas.map((ms) => ({ ms, filas: tabla(filas.filter((f) => f.pausa === ms)) })),
      porEntorno: entornos.map((ambiente) => ({
        ambiente,
        filas: tabla(filas.filter((f) => f.ambiente === ambiente)),
      })),
      sinOrden,
      recomendacion:
        resumen(filas, 'adaptativo').cortesNuevos > 0
          ? 'No activar: corta órdenes que hoy terminan.'
          : 'Validar en hardware antes de cambiar nada.',
    },
    null,
    2,
  ),
);
