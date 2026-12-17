// Verificación local del par .exe/.sha256. No consulta, adjunta ni ejecuta binarios.
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { readdir, stat, writeFile } from 'node:fs/promises';

const shaName = 'Asistenta-Instalador.sha256';
const isInstaller = (name) => name.startsWith('Asistenta-Instalador-') && name.endsWith('.exe');

function existingPair(data, exe) {
  const assets = data?.assets;
  if (!Array.isArray(assets) || !assets.every((asset) => typeof asset?.name === 'string')) {
    throw new Error('No se pudo determinar qué adjuntos tiene la versión.');
  }
  const samples = assets.filter(({ name }) => name === shaName || isInstaller(name));
  if (samples.length === 0) return 'falta';

  const exact =
    samples.length === 2 &&
    [exe, shaName].every((name) =>
      samples.some(
        (asset) =>
          asset.name === name &&
          asset.state === 'uploaded' &&
          Number.isSafeInteger(asset.size) &&
          asset.size > 0,
      ),
    );
  if (!exact) {
    throw new Error('Par de instalador incompleto o ambiguo. No se rehace ni se sobrescribe.');
  }
  return 'listo';
}

async function writeChecksum(exe) {
  const staged = (await readdir('.', { withFileTypes: true })).filter((item) =>
    isInstaller(item.name),
  );
  if (staged.length !== 1 || staged[0]?.name !== exe || !staged[0].isFile()) {
    throw new Error(`El staging debe contener un único instalador: ${exe}.`);
  }
  if (!(await stat(exe)).size) throw new Error('El instalador de staging está vacío.');

  const digest = createHash('sha256');
  for await (const chunk of createReadStream(exe)) digest.update(chunk);
  // No se pisa un manifiesto de otra preparación, aunque el nombre coincida.
  await writeFile(shaName, `${digest.digest('hex')}  ${exe}\n`, { flag: 'wx' });
}

async function main(mode) {
  const { version } = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  );
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)) {
    throw new Error('Versión no válida en package.json.');
  }
  const exe = `Asistenta-Instalador-${version}.exe`;
  if (mode === 'existing') {
    console.log(existingPair(JSON.parse(readFileSync(0, 'utf8')), exe));
  } else if (mode === 'checksum') {
    await writeChecksum(exe);
  } else {
    throw new Error('Usa existing (JSON por stdin) o checksum (en el directorio de staging).');
  }
}

main(process.argv[2]).catch((err) => {
  console.error(
    `Instalador Windows: ${err instanceof SyntaxError ? 'JSON no válido.' : err.message}`,
  );
  process.exitCode = 1;
});
