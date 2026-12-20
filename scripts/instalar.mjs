// Instalador de Asistenta para un PC nuevo (pensado para Windows; vale en Linux).
// Uso: doble clic en instalar.bat, o `node scripts/instalar.mjs`.
// Hace, en orden: comprueba Node 24+, `npm ci`, `npm run build`, crea .env y
// guarda en la caja fuerte el token de Telegram, la clave del modelo y tu ID de
// Telegram. Los secretos van por `pa vault set-stdin` (nunca en la línea de
// órdenes ni en pantalla). Sin dependencias: corre antes de `npm ci`.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

export const NODE_MIN = 24;
const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;

/** Versión mayor de Node, o 0 si no se entiende. */
export function nodeMajor(version) {
  const n = Number(String(version).replace(/^v/, '').split('.')[0]);
  return Number.isInteger(n) ? n : 0;
}

/**
 * Preset del modelo con las mismas reglas que al arrancar (src/config.ts): la
 * variable del sistema gana al .env, en el .env gana la última línea, vacío es
 * «opencode» y da igual mayúsculas. Antes, `PA_PROVIDER_PRESET=` vacío se comía la
 * línea siguiente y «OpenCode-Local» pedía la clave de pago.
 */
export function presetFromEnv(text, env = {}) {
  let v = String(env.PA_PROVIDER_PRESET ?? '').trim();
  if (!v) {
    try {
      v = String(parseEnv(text ?? '').PA_PROVIDER_PRESET ?? '').trim();
    } catch {
      v = '';
    }
  }
  return v.toLowerCase() || 'opencode';
}

/** Perfil de producto elegido en el asistente. Enter o cualquier valor raro = esencial. */
export function perfilElegido(respuesta) {
  const r = String(respuesta ?? '')
    .trim()
    .toLowerCase();
  return r === '2' || r === 'avanzado' || r === 'advanced' ? 'avanzado' : 'esencial';
}

/** Zona horaria del sistema, o Europe/Madrid si el navegador/Node no la sabe. */
export function zonaHorariaSistema() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Madrid';
  } catch {
    return 'Europe/Madrid';
  }
}

/** Enter o «s» activa el arranque automático; solo «n»/«no» lo deja apagado. */
export function quiereArranqueAutomatico(respuesta) {
  const r = String(respuesta ?? '')
    .trim()
    .toLowerCase();
  return r === '' || r.startsWith('s') || r.startsWith('y') || r === '1';
}

/**
 * Texto del .env como lo lee Asistenta (src/env-text.ts): el Bloc de notas guarda a
 * menudo con BOM o en UTF-16. Vacío si no existe o no se puede leer.
 */
export function envText(file = '.env') {
  let buf;
  try {
    buf = readFileSync(file);
  } catch {
    return '';
  }
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf)
    return buf.subarray(3).toString('utf8');
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff)
    return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  return buf.toString('utf8');
}

/**
 * El .env con `clave=valor` puesto: cambia la última línea activa, o si no la de ejemplo
 * comentada (`# CLAVE=…`), o si no la añade al final. Así nadie tiene que abrir el .env.
 * El valor va en una sola línea; con espacios o # va entre comillas.
 */
export function conValor(text, key, value) {
  const v = String(value)
    .replace(/[\r\n"\\]/g, ' ')
    .trim();
  const line = `${key}=${/[\s#'=]/.test(v) ? `"${v}"` : v}`;
  const lines = String(text ?? '').split(/\r?\n/);
  const find = (re) => lines.findLastIndex((l) => re.test(l));
  let i = find(new RegExp(`^\\s*${key}\\s*=`));
  if (i < 0) i = find(new RegExp(`^\\s*#\\s*${key}\\s*=`));
  if (i >= 0) lines[i] = line;
  else {
    if (lines.length && lines.at(-1) === '') lines.pop();
    lines.push(line, '');
  }
  return lines.join('\n');
}

/**
 * En la copia del instalador .exe no hay instalar.bat ni levantar.bat: el asistente se
 * abre con «Configurar Asistenta» del menú Inicio. Los mensajes dicen eso.
 */
export function paraInstalado(s) {
  return s
    .replaceAll(
      'volver a abrir instalar.bat',
      'volver a abrir «Configurar Asistenta» (menú Inicio)',
    )
    .replaceAll(
      'vuelve a abrir instalar.bat',
      'vuelve a abrir «Configurar Asistenta» (menú Inicio)',
    )
    .replaceAll(
      'Vuelve a abrir instalar.bat',
      'Vuelve a abrir «Configurar Asistenta» (menú Inicio)',
    )
    .replaceAll('Abre instalar.bat', 'Abre «Configurar Asistenta» (menú Inicio)')
    .replaceAll('abre instalar.bat', 'abre «Configurar Asistenta» (menú Inicio)')
    .replaceAll('Has abierto instalar.bat', 'Has abierto «Configurar Asistenta»');
}

/**
 * ¿La carpeta está dentro de OneDrive? OneDrive bloquea archivos mientras los sube y
 * `npm ci` / la compilación fallan con EPERM o EBUSY. Mira las variables que pone
 * Windows (OneDrive, OneDriveConsumer, OneDriveCommercial) y, si faltan, el nombre.
 */
export function enOneDrive(dir, env = {}) {
  const norm = (p) =>
    String(p ?? '')
      .replace(/\//g, '\\')
      .replace(/\\+$/, '')
      .toLowerCase();
  const d = norm(dir);
  if (!d) return false;
  for (const k of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    const r = norm(env[k]);
    if (r && (d === r || d.startsWith(`${r}\\`))) return true;
  }
  return /\\onedrive( - [^\\]+)?(\\|$)/.test(d);
}

export const ONEDRIVE_MOVER =
  'Mueve la carpeta de Asistenta fuera de OneDrive, por ejemplo a C:\\Asistenta, y abre instalar.bat desde allí.';

/**
 * ¿La carpeta es del sistema (Archivos de programa, Windows)? Sin permisos de
 * administrador no se puede escribir ahí: `npm ci` falla con EPERM y luego las
 * actualizaciones tampoco. Mira las variables de Windows y, si faltan, la ruta.
 */
export function enCarpetaSistema(dir, env = {}) {
  const norm = (p) =>
    String(p ?? '')
      .replace(/\//g, '\\')
      .replace(/\\+$/, '')
      .toLowerCase();
  const d = norm(dir);
  if (!d) return false;
  for (const k of ['ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'SystemRoot', 'windir']) {
    const r = norm(env[k]);
    if (r && (d === r || d.startsWith(`${r}\\`))) return true;
  }
  return /^[a-z]:\\(program files( \(x86\))?|windows)(\\|$)/.test(d);
}

export const SISTEMA_MOVER =
  'Mueve la carpeta de Asistenta a C:\\Asistenta (o dentro de tu carpeta de usuario) y abre instalar.bat desde allí.';

/**
 * ¿La carpeta es temporal? Abrir instalar.bat «desde dentro» del ZIP con WinRAR, 7-Zip
 * o el Explorador saca los archivos a %TEMP% (Rar$EXa…, 7zO…, Temp1_x.zip) y Windows
 * los borra al cerrar: la instalación desaparecería. Solo rutas de Windows (en Linux
 * /tmp es donde corren los tests).
 */
export function enCarpetaTemporal(dir, env = {}) {
  const norm = (p) =>
    String(p ?? '')
      .replace(/\//g, '\\')
      .replace(/\\+$/, '')
      .toLowerCase();
  const d = norm(dir);
  if (!/^[a-z]:\\/.test(d)) return false;
  for (const k of ['TEMP', 'TMP']) {
    const r = norm(env[k]);
    if (/^[a-z]:\\/.test(r) && d.startsWith(`${r}\\`)) return true;
  }
  return /\\appdata\\local\\temp\\/.test(d);
}

/**
 * Espera el primer mensaje privado que el dueño manda a SU bot y lo devuelve.
 * Marca la actualización como leída para que Asistenta no la conteste luego.
 */
export async function waitOwnerMessage(fetchFn, token, { tries = 6 } = {}) {
  const base = `https://api.telegram.org/bot${token}`;
  for (let i = 0; i < tries; i++) {
    let res;
    let body;
    // Sin internet fetch lanza (y un proxy puede devolver HTML): es «red», no la caja fuerte.
    try {
      res = await fetchFn(`${base}/getUpdates?timeout=20&allowed_updates=%5B%22message%22%5D`);
      if (res.status === 401 || res.status === 404) return { error: 'token' };
      if (res.status === 409) return { error: 'ocupado' };
      if (!res.ok) return { error: 'red' };
      body = await res.json();
    } catch {
      return { error: 'red' };
    }
    const upd = (body.result ?? []).find(
      (u) => u.message?.chat?.type === 'private' && u.message.from,
    );
    if (upd) {
      await fetchFn(`${base}/getUpdates?offset=${upd.update_id + 1}&timeout=0`).catch(() => {});
      const f = upd.message.from;
      const name = [f.first_name, f.last_name].filter(Boolean).join(' ') || 'sin nombre';
      return { id: String(f.id), who: f.username ? `${name} (@${f.username})` : name };
    }
  }
  return { error: 'tiempo' };
}

/**
 * Orden de `pa` para escribir en una ventana nueva dentro de la carpeta. Si Node no
 * está en el PATH (scripts\node24.cmd lo encontró en otra carpeta y lo marca con
 * ASISTENTA_NODE_FUERA_PATH), «node» no se reconoce allí: va la ruta completa.
 */
export function ordenPa(args, env = {}, execPath) {
  const exe = env.ASISTENTA_NODE_FUERA_PATH && execPath ? `"${execPath}"` : 'node';
  return `${exe} dist\\cli.js ${args}`;
}

/** Pasos del instalador. Todo lo que toca el sistema llega en `d` (tests). */
const encendida = (parar) =>
  `Asistenta sigue encendida y así Windows no deja cambiar sus archivos. Apágala (cierra la ventana de levantar.bat o escribe ${parar}) y vuelve a abrir instalar.bat.`;

export async function instalar(d) {
  const say = (s) => d.write(`${d.instalado ? paraInstalado(s) : s}\n`);
  const fail = (s) => {
    say(`✗ ${s}`);
    return 1;
  };
  const plataforma = d.platform ?? process.platform;
  const parar = ordenPa('stop', d.env ?? {}, d.execPath);
  say('Asistente de primera configuración de Asistenta');

  if (nodeMajor(d.nodeVersion) < NODE_MIN)
    return fail(
      `Necesitas Node ${NODE_MIN} o más nuevo y tienes ${d.nodeVersion}. Descárgalo gratis de https://nodejs.org, instálalo y vuelve a abrir instalar.bat.`,
    );
  say(`✓ Node ${d.nodeVersion}`);

  // Un node.exe suelto (sin el instalador oficial) no trae npm: sin esto, «npm ci»
  // fallaba y el mensaje hablaba de la conexión a internet.
  if (d.npm && !(await d.npm()))
    return fail(
      'No encuentro npm, que viene con Node. Instala Node 24 LTS desde https://nodejs.org con el instalador oficial (trae npm) y vuelve a abrir instalar.bat.',
    );

  // «Ejecutar como administrador» con un usuario sin permisos pide la cuenta de otro
  // (el administrador): la caja fuerte y los datos se guardarían en SU perfil y luego
  // levantar.bat, con tu usuario, no encontraría nada.
  if (d.elevado && (await d.elevado())) {
    say(
      '⚠ Has abierto instalar.bat como administrador. No hace falta y, si Windows te ha pedido la contraseña de otra cuenta, las claves se guardarían en esa cuenta y no en la tuya.',
    );
    const sigo = (await d.ask('¿Sigo de todas formas? (s/n): ')).trim().toLowerCase();
    if (!sigo.startsWith('s'))
      return fail(
        'Cierra esta ventana y abre instalar.bat con doble clic normal (sin «Ejecutar como administrador»).',
      );
  }

  if (enCarpetaTemporal(d.cwd, d.env))
    return fail(
      `Asistenta está en una carpeta temporal (${d.cwd}): pasa al abrir instalar.bat sin sacarlo del ZIP, y Windows la borrará. Cierra esto, haz clic derecho en el ZIP, «Extraer todo», mueve la carpeta a C:\\Asistenta y abre instalar.bat desde allí.`,
    );

  const sistema = enCarpetaSistema(d.cwd, d.env);
  if (sistema)
    say(
      `⚠ Asistenta está en una carpeta del sistema (${d.cwd}). Sin permisos de administrador Windows no deja escribir ahí y la instalación falla. ${SISTEMA_MOVER}`,
    );
  const oneDrive = enOneDrive(d.cwd, d.env);
  if (oneDrive)
    say(
      `⚠ Asistenta está dentro de OneDrive (${d.cwd}). OneDrive bloquea archivos mientras sincroniza y la instalación suele fallar. ${ONEDRIVE_MOVER}`,
    );

  // npm ci borra node_modules antes de descargar: sin conexión, repetir la instalación
  // rompería una que funcionaba. Se pregunta (un proxy puede engañar a esta prueba).
  if (d.internet && !(await d.internet())) {
    say(
      `⚠ No llego a internet (registry.npmjs.org) y para instalar hay que descargar piezas.${d.exists('node_modules') ? ' Si sigo sin conexión, npm borrará la carpeta node_modules que ya tienes y Asistenta no arrancará hasta repetir.' : ''}`,
    );
    const sigo = (await d.ask('¿Pruebo igualmente? (s/n): ')).trim().toLowerCase();
    if (!sigo.startsWith('s'))
      return fail('Conéctate a internet y vuelve a abrir instalar.bat. No he tocado nada.');
  }

  // Segunda pasada sobre una instalación en marcha: npm ci borra node_modules y Windows
  // no deja tocar archivos que Asistenta tiene abiertos (EBUSY/EPERM a mitad).
  if (d.encendida && (await d.encendida())) {
    const si = (
      await d.ask(
        'Asistenta está encendida y para reinstalar hay que apagarla. ¿La apago ahora? (s/n): ',
      )
    )
      .trim()
      .toLowerCase();
    const parada = si.startsWith('s') && ((await d.cli(['stop'])) === 0 || !(await d.encendida()));
    if (!parada) return fail(encendida(parar));
    say('✓ Asistenta apagada. Cuando termine, enciéndela otra vez con levantar.bat.');
  }

  say('… Instalando dependencias (npm ci). Tarda unos minutos.');
  if ((await d.run('npm', ['ci', '--no-audit', '--no-fund'])) !== 0)
    return fail(
      sistema
        ? `No se han podido instalar las dependencias: Windows no deja escribir en esta carpeta del sistema. ${SISTEMA_MOVER}`
        : oneDrive
          ? `No se han podido instalar las dependencias: OneDrive tenía archivos bloqueados. ${ONEDRIVE_MOVER}`
          : 'No se han podido instalar las dependencias. Mira tu conexión a internet y vuelve a abrir instalar.bat. Si arriba pone EPERM o EBUSY, otro programa (el antivirus, un editor u otra ventana de Asistenta) tiene archivos abiertos: ciérralo y prueba otra vez. Si se repite, borra la carpeta node_modules y prueba otra vez.',
    );
  say('… Compilando.');
  if ((await d.run('npm', ['run', 'build'])) !== 0)
    return fail(
      sistema
        ? `No se ha podido compilar: Windows no deja escribir en esta carpeta del sistema. ${SISTEMA_MOVER}`
        : oneDrive
          ? `No se ha podido compilar: OneDrive tenía archivos bloqueados. ${ONEDRIVE_MOVER}`
          : 'No se ha podido compilar. Si arriba pone EPERM o EBUSY, otro programa (el antivirus, un editor u otra ventana de Asistenta) tiene archivos abiertos: ciérralo y vuelve a abrir instalar.bat. Si no, descarga Asistenta otra vez (o haz git pull si la clonaste) y vuelve a abrir instalar.bat.',
    );
  // El antivirus a veces aparta un archivo de node_modules justo después de instalar:
  // sin esto se decía «✓ Programa listo» y luego se culpaba a la caja fuerte.
  if (d.arranca && !(await d.arranca()))
    return fail(
      'Asistenta se ha instalado pero no arranca: suele ser el antivirus, que ha apartado algún archivo de node_modules. Mira si te ha avisado y restaura el archivo (o pon la carpeta de Asistenta en sus excepciones), borra la carpeta node_modules y vuelve a abrir instalar.bat.',
    );
  say('✓ Programa listo');

  if (d.exists('.env')) say('✓ .env ya existe; no lo toco');
  else if (d.exists('.env.example')) {
    d.copy('.env.example', '.env');
    say('✓ Creado .env con las opciones de serie');
  } else return fail('Falta el archivo .env.example. Vuelve a descargar el proyecto completo.');

  let saved = await d.vaultList();
  if (saved === null && (await d.cli(['vault', 'init'])) === 0) saved = await d.vaultList();
  if (saved === null)
    return fail(
      'No he podido crear la caja fuerte de claves. Abre instalar.bat con tu usuario normal (no «Ejecutar como administrador») y prueba otra vez.',
    );
  const has = (k) => saved.includes(k);
  const store = async (key, value) => {
    if ((await d.vaultSet(key, value)) !== 0) throw new Error(key);
  };

  try {
    let token = '';
    for (let i = 0; i < 3 && !token; i++) {
      const raw = (
        await d.ask(
          has('telegram:botToken')
            ? 'Token del bot de Telegram (ya guardado; Enter para mantenerlo): '
            : 'Pega el token de tu bot de Telegram (te lo da @BotFather al crear el bot con /newbot): ',
          { secret: true },
        )
      ).trim();
      if (!raw && has('telegram:botToken')) break;
      if (TOKEN_RE.test(raw)) token = raw;
      else
        say(
          '✗ Eso no parece un token de bot. Es algo como 123456789:AAH… y lo copias del chat con @BotFather.',
        );
    }
    if (!token && !has('telegram:botToken'))
      return fail(
        'Sin el token de Telegram Asistenta no puede hablar contigo. Vuelve a abrir instalar.bat cuando lo tengas.',
      );
    if (token) {
      await store('telegram:botToken', token);
      say('✓ Token de Telegram guardado');
    }

    if (presetFromEnv(d.readEnv(), d.env) === 'opencode-local')
      say('✓ Modelo local: no hace falta clave');
    else {
      const key = (
        await d.ask(
          has('provider:apiKey')
            ? 'Clave del modelo (ya guardada; Enter para mantenerla): '
            : 'Pega la clave del modelo (lo único de pago; la sacas de tu cuenta del proveedor, p. ej. opencode.ai): ',
          { secret: true },
        )
      ).trim();
      if (key) {
        await store('provider:apiKey', key);
        say('✓ Clave del modelo guardada');
      } else if (!has('provider:apiKey'))
        return fail(
          'Sin la clave del modelo Asistenta no puede contestar. Vuelve a abrir instalar.bat cuando la tengas.',
        );
    }

    if (has('telegram:allowedUserIds') && !token) say('✓ Tu ID de Telegram ya estaba guardado');
    else {
      let id = '';
      // Token recién pegado o, si ya estaba guardado, el de la caja fuerte (no se enseña).
      const botToken =
        token ||
        (has('telegram:botToken') && d.vaultGet ? await d.vaultGet('telegram:botToken') : '');
      if (botToken) {
        say('→ Abre Telegram y mándale «hola» a tu bot. Te espero un par de minutos…');
        const got = await waitOwnerMessage(d.fetch, botToken);
        if (got.error === 'token')
          return fail(
            token
              ? 'Telegram dice que ese token no vale. Cópialo otra vez de @BotFather y repite.'
              : 'Telegram dice que el token guardado ya no vale. Vuelve a abrir instalar.bat y pega el token nuevo de @BotFather.',
          );
        if (got.error === 'ocupado')
          return fail(`Asistenta ya está encendida con este bot. Apágala (${parar}) y repite.`);
        if (got.error === 'red')
          say(
            '⚠ No llego a Telegram: mira tu conexión a internet. Puedes escribir tu ID a mano o volver a abrir instalar.bat luego.',
          );
        if (got.error === 'tiempo')
          say(
            '⚠ No me ha llegado tu mensaje. Comprueba que se lo mandas a tu bot (el del token) o escribe tu ID a mano.',
          );
        if (got.id) {
          const yes = (await d.ask(`He recibido un mensaje de ${got.who}. ¿Eres tú? (s/n): `))
            .trim()
            .toLowerCase();
          if (yes.startsWith('s')) id = got.id;
        }
      }
      while (!id) {
        const typed = (
          await d.ask('Escribe tu ID de Telegram (solo números; Enter para dejarlo): ')
        ).trim();
        if (!typed)
          return fail(
            'Falta tu ID de Telegram: sin él Asistenta no sabe quién eres. Vuelve a abrir instalar.bat.',
          );
        if (/^\d{3,15}$/.test(typed)) id = typed;
        else say('✗ El ID son solo números, por ejemplo 123456789.');
      }
      await store('telegram:allowedUserIds', id);
      say('✓ Tu ID de Telegram guardado: solo tú podrás hablar con Asistenta');
    }
  } catch {
    return fail(
      'No he podido guardar una clave en la caja fuerte. Vuelve a abrir instalar.bat; si se repite, reinicia el PC.',
    );
  }

  // Tu nombre, sin abrir el .env: lo usa al registrarte en una web cuando se lo pides.
  if (d.setEnv) {
    let ya = String(d.env?.PA_OWNER_NAME ?? '').trim();
    try {
      ya ||= String(parseEnv(d.readEnv() ?? '').PA_OWNER_NAME ?? '').trim();
    } catch {}
    if (ya) say(`✓ Te llamas ${ya}`);
    else {
      const nombre = (
        await d.ask(
          '¿Cómo te llamas? Lo pongo cuando me pidas registrarte en una web (Enter para saltar): ',
        )
      )
        .replace(/[\r\n"\\]/g, ' ')
        .trim()
        .slice(0, 80);
      if (nombre) {
        try {
          d.setEnv('PA_OWNER_NAME', nombre);
          say(`✓ Encantada, ${nombre}`);
        } catch {
          say('⚠ No he podido guardar tu nombre; me lo puedes decir luego por Telegram.');
        }
      }
    }
  }

  // Perfil, zona horaria y escritorio: el asistente deja una instalación de Windows
  // lista para usar, sin obligar a editar .env a mano.
  if (d.setEnv) {
    let actual = {};
    try {
      actual = parseEnv(d.readEnv() ?? '');
    } catch {}
    const perfilYa = String(d.env?.PA_PRODUCT_PROFILE ?? actual.PA_PRODUCT_PROFILE ?? '')
      .trim()
      .toLowerCase();
    if (perfilYa === 'esencial' || perfilYa === 'avanzado') say(`✓ Perfil ${perfilYa}`);
    else {
      const perfil = perfilElegido(
        await d.ask(
          'Perfil de Asistenta: [1] Esencial (recomendado)  [2] Avanzado (control del PC y complementos): ',
        ),
      );
      try {
        d.setEnv('PA_PRODUCT_PROFILE', perfil);
        say(`✓ Perfil ${perfil}`);
      } catch {
        say('⚠ No he podido guardar el perfil; puedes cambiarlo luego en .env.');
      }
    }
    const tzYa = String(d.env?.PA_TIMEZONE ?? actual.PA_TIMEZONE ?? '').trim();
    if (tzYa) say(`✓ Zona horaria ${tzYa}`);
    else {
      const tz = zonaHorariaSistema();
      try {
        d.setEnv('PA_TIMEZONE', tz);
        say(`✓ Zona horaria ${tz}`);
      } catch {
        say('⚠ No he podido guardar la zona horaria; puedes cambiarla luego en .env.');
      }
    }
    if (plataforma === 'win32') {
      const desktopEnv = String(d.env?.PA_DESKTOP ?? '')
        .trim()
        .toLowerCase();
      const desktop = String(actual.PA_DESKTOP ?? '')
        .trim()
        .toLowerCase();
      if (desktopEnv !== 'off' && desktop !== 'on') {
        try {
          d.setEnv('PA_DESKTOP', 'on');
          say('✓ Control del escritorio activado');
        } catch {
          say('⚠ No he podido activar el control del escritorio; revisa PA_DESKTOP en .env.');
        }
      }
    }
  }

  // Arranque automático: por defecto sí, para que instalar sea «ya funciona».
  let autoArranque = false;
  if (!d.instalado && plataforma === 'win32') {
    const respuesta = (
      await d.ask('¿Arrancar Asistenta automáticamente con Windows? [s/n] (s): ')
    ).trim();
    if (quiereArranqueAutomatico(respuesta)) {
      const code = await d.cli(['autostart', 'install', '--start']);
      if (code === 0) {
        autoArranque = true;
        say('✓ Arranque automático instalado y Asistenta encendida');
      } else {
        const orden = ordenPa('autostart install --start', d.env ?? {}, d.execPath);
        say(`⚠ No he podido activar el arranque automático. Prueba luego con: ${orden}`);
      }
    } else {
      const orden = ordenPa('autostart install --start', d.env ?? {}, d.execPath);
      say(`Puedes activarlo luego con: ${orden}`);
    }
  }

  say('');
  if (d.instalado) return 0; // «Configurar Asistenta» la deja encendida junto al reloj.
  say('Listo. Ya puedes escribir a tu bot en Telegram.');
  if (autoArranque) {
    say('Arranca sola con Windows y ya está encendida. Abre el panel con: node dist\\cli.js panel');
  } else if (plataforma === 'win32') {
    say('Para encenderla: doble clic en levantar.bat.');
    say('Para que arranque sola con Windows: node dist\\cli.js autostart install --start');
  } else {
    say('Para encenderla: doble clic en levantar.bat.');
  }
  say('También puedes encenderla con levantar.bat cuando quieras.');
  return 0;
}

/** Pregunta por consola; con `secret` no se ve lo que escribes. */
function ask(question, { secret = false } = {}) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (secret) rl._writeToOutput = (s) => rl.output.write(s.startsWith(question) ? question : '');
  return new Promise((resolve) =>
    rl.question(question, (answer) => {
      rl.close();
      if (secret) process.stdout.write('\n');
      resolve(answer);
    }),
  );
}

const win = process.platform === 'win32';
// `shell` solo hace falta para npm (npm.cmd en Windows). Con shell, una ruta con
// espacios sin comillas se rompe: «C:\Program Files\nodejs\node.exe» → «'C:\Program'
// no se reconoce…». Por eso node (process.execPath) va siempre sin shell.
export const makeRun =
  (spawnFn = spawn, isWin = win) =>
  (cmd, args, { shell = isWin } = {}) =>
    new Promise((resolve) => {
      const p = spawnFn(cmd, args, { stdio: 'inherit', shell });
      p.on('error', () => resolve(1));
      p.on('close', (code) => resolve(code ?? 1));
    });
const run = makeRun();
const cliArgs = (args) => ['dist/cli.js', ...args];
export const cliWith =
  (runFn, exe = process.execPath) =>
  (args) =>
    runFn(exe, cliArgs(args), { shell: false });

export const realDeps = {
  nodeVersion: process.version,
  execPath: process.execPath,
  cwd: process.cwd(),
  env: process.env,
  write: (s) => process.stdout.write(s),
  run,
  exists: existsSync,
  copy: copyFileSync,
  // `net session` solo funciona en una consola con permisos de administrador.
  elevado: async () =>
    win && spawnSync('net', ['session'], { stdio: 'ignore', windowsHide: true }).status === 0,
  npm: async () =>
    spawnSync('npm', ['--version'], { shell: win, stdio: 'ignore', timeout: 30_000 }).status === 0,
  internet: async () => {
    try {
      const r = await fetch('https://registry.npmjs.org/-/ping', {
        signal: AbortSignal.timeout(10_000),
      });
      return r.ok;
    } catch {
      return false;
    }
  },
  readEnv: () => envText('.env'),
  setEnv: (key, value) => writeFileSync('.env', conValor(envText('.env'), key, value), 'utf8'),
  // `pa --help` carga el programa compilado; la ayuda no se enseña.
  arranca: async () =>
    spawnSync(process.execPath, cliArgs(['--help']), { stdio: 'ignore', timeout: 60_000 })
      .status === 0,
  cli: cliWith(run),
  vaultList: async () => {
    const r = spawnSync(process.execPath, cliArgs(['vault', 'list']), { encoding: 'utf8' });
    return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : null;
  },
  // Solo si ya hubo una instalación: `pa status --json` dice si el proceso vive.
  encendida: async () => {
    if (!existsSync('dist/cli.js')) return false;
    const r = spawnSync(process.execPath, cliArgs(['status', '--json']), {
      encoding: 'utf8',
      timeout: 20_000,
    });
    try {
      return JSON.parse(r.stdout).processState === 'alive';
    } catch {
      return false;
    }
  },
  // Lee una clave guardada por una tubería: nunca sale en pantalla.
  vaultGet: async (key) => {
    const r = spawnSync(process.execPath, cliArgs(['vault', 'get', key]), {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return r.status === 0 ? r.stdout.trim() : '';
  },
  vaultSet: (key, value) =>
    new Promise((resolve) => {
      const p = spawn(process.execPath, cliArgs(['vault', 'set-stdin', key]), {
        stdio: ['pipe', 'ignore', 'inherit'],
      });
      p.on('error', () => resolve(1));
      p.on('close', (code) => resolve(code ?? 1));
      p.stdin.end(value);
    }),
  ask,
  fetch: (url) => fetch(url, { signal: AbortSignal.timeout(30_000) }),
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await instalar(realDeps);
}
