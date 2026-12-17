/** El filtro visual abarca la línea completa. Para acreditar un cambio
 * solo valen sus etiquetas y valores, no los datos añadidos por el puente. */
export function normalizarLectura(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

const POSICION =
  /(?:^| )(?:centro \([\d.+e-]+,\s*[\d.+e-]+\)(?: \[pulsable\])?|\(sin coordenadas\))$/iu;
const CARGA =
  /^(?:cargando|loading|procesando|processing|enviando|sending|guardando|saving|espera un momento|please wait)(?:$|[\s:….])/u;
const RELOJ = /^\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?$/u;

/** null: descripción cortada. []: solo contexto o metadatos. */
function campos(linea: string): string[] | null {
  if (linea === 'OCR local del iPhone. Comprueba la posición antes de tocar.') return [];
  const cuerpo = linea.replace(POSICION, '');
  if (cuerpo === linea && linea.includes(' centro (')) return null;
  // Android y Vision local. Conservar números que sí están dentro del rótulo.
  if (cuerpo.startsWith('«')) return cuerpo.endsWith('»') ? [cuerpo.slice(1, -1)] : null;

  // iCTRL: Tipo, label: '...', value: '...', id: '...', centro (x, y).
  // Los identificadores son internos, incluso si contienen «label:».
  const [tipo, ...atributos] = cuerpo.replace(/,$/u, '').split(/,\s*(?=(?:label|value|id):)/u);
  if (/^(?:Application|Window|StatusBar|Keyboard|SecureTextField)$/u.test(tipo ?? '')) return [];
  if (!atributos.length) return cuerpo === linea ? [linea] : [];
  const valores: string[] = [];
  for (const atributo of atributos) {
    if (atributo.startsWith('id:')) break;
    const valor = atributo.slice(atributo.indexOf(':') + 1).trim();
    if (valor.startsWith("'") || valor.startsWith('"')) {
      if (valor.length < 2 || valor.at(-1) !== valor[0]) return null;
      valores.push(valor.slice(1, -1));
    } else {
      valores.push(valor);
    }
  }
  return valores;
}

/** Conservador ante respuestas parciales y transiciones. No infiere el
 * significado de la pantalla ni si el destinatario recibió un mensaje. */
export function impedimentoLectura(texto: string, buscar: string | undefined, incompleta: boolean) {
  if (incompleta) return 'lectura-incompleta';
  const filtro = normalizarLectura(buscar?.trim() ?? '');
  const cifra = /^\d+(?:[.,]\d+)*$/u.test(filtro);
  let visible = false;
  for (const linea of texto.split(/\r?\n/)) {
    if (/^\s*(?:ActivityIndicator|ProgressIndicator)(?:,| |$)/u.test(linea))
      return 'vista-en-transicion';
    const valores = campos(linea.trim());
    if (!valores) return 'lectura-incompleta';
    for (const valor of valores) {
      const rotulo = normalizarLectura(valor.trim());
      if (CARGA.test(rotulo)) return 'vista-en-transicion';
      if (!rotulo || RELOJ.test(rotulo)) continue;
      // «144» tampoco aparece como cifra independiente en «1144» o «1.144».
      if (cifra ? rotulo.match(/\d+(?:[.,]\d+)*/gu)?.includes(filtro) : rotulo.includes(filtro))
        visible = true;
    }
  }
  return visible ? undefined : 'sin-evidencia';
}
