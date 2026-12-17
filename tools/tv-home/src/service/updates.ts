import {HOMEBREW_ID, NUVIO_ID, type AppItem} from '../lib/apps.js';
import {CUSTOM, openTile} from './glasshouse.js';
import {launchApp, lunaCall} from './luna.js';
import {AURORA_ID, MOONLIGHT_ID} from './pc-game.js';

// Solo destinos documentados. Ni el inventario ni la respuesta HTTP suministran
// el destino de una llamada, una URL para el mando o el contenido de un botón.
export const LG_STORE_ID = 'com.webos.app.discovery';
export const NUVIO_CATALOG = 'https://raw.githubusercontent.com/NuvioMedia/NuvioTVWebOS/main/webosbrew/apps.json';
const releases = new Map([
	[NUVIO_ID, {repo: 'NuvioMedia/NuvioTVSmart', prefix: '', arch: ''}],
	[MOONLIGHT_ID, {repo: 'mariotaku/moonlight-tv', prefix: 'v', arch: 'arm'}],
	[AURORA_ID, {repo: 'GuiDev1994/aurora-tv', prefix: 'aurora-v', arch: 'arm'}],
	[HOMEBREW_ID, {repo: 'webosbrew/webos-homebrew-channel', prefix: 'v', arch: 'all'}]
]);

export function versionOf (v: unknown): string | undefined {
	return typeof v === 'string' && /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(v) ? v : undefined;
}

/** Negativo: instalada anterior. No comparar prereleases ni versión desconocida. */
export function compareVersions (local?: string, published?: string): number | undefined {
	if (!local || !published || !versionOf(local) || !versionOf(published)) return;
	const a = local.split('.').map(Number);
	const b = published.split('.').map(Number);
	return Math.sign(a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}

export function sourceFor (id: string): string | undefined {
	const release = releases.get(id);
	if (release) return 'https://api.github.com/repos/' + release.repo + '/releases/latest';
}

type Package = {id?: unknown; manifest?: {
	id?: unknown; version?: unknown; type?: unknown; rootRequired?: unknown;
	ipkUrl?: unknown; ipkHash?: {sha256?: unknown}; ipkSize?: unknown;
}};
type Release = {
	tag_name?: unknown; draft?: unknown; prerelease?: unknown; html_url?: unknown;
	assets?: {name?: unknown; state?: unknown; digest?: unknown; size?: unknown}[];
};

/** Límites sobre bytes ya descomprimidos, incluso sin Content-Length. */
async function metadata (url: string, signal: AbortSignal) {
	const res = await fetch(url, {
		signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store'
	});
	if (!res.ok || res.url !== url || !res.body) return;
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let raw = '';
	let size = 0;
	for (;;) {
		const next = await reader.read();
		if (next.done) return JSON.parse(raw + decoder.decode());
		size += next.value.byteLength;
		if (size > 256_000) { await reader.cancel(); return; }
		raw += decoder.decode(next.value, {stream: true});
	}
}

/** Solo metadatos de publicaciones estables con paquete webOS y SHA-256.
 * Ninguna URL de la respuesta se sigue. No se descargan ni ejecutan paquetes. */
export async function checkPublished (id: string, signal: AbortSignal) {
	const url = sourceFor(id);
	const source = releases.get(id);
	if (!url || !source) return;
	const release = await metadata(url, signal) as Release | undefined;
	const tag = release?.tag_name;
	if (release?.prerelease !== false || release.draft !== false || typeof tag !== 'string' || !tag.startsWith(source.prefix)) return;
	const v = versionOf(tag.slice(source.prefix.length));
	if (!v || release.html_url !== 'https://github.com/' + source.repo + '/releases/tag/' + tag) return;
	const name = id === NUVIO_ID ? 'NuvioTV-webOS-' + v + '.ipk' : id + '_' + v + '_' + source.arch + '.ipk';
	if (!Array.isArray(release.assets)) return;
	const asset = release.assets.find((a) => a?.name === name && a.state === 'uploaded');
	if (!asset || typeof asset.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) return;
	if (id !== NUVIO_ID) return v;

	// El catálogo que abrirá Homebrew debe anunciar el mismo IPK, tamaño y
	// digest que la publicación oficial. No equivale a verificar el binario.
	const result = await metadata(NUVIO_CATALOG, signal) as {packages?: Package[]} | undefined;
	const packages = result?.packages;
	if (!Array.isArray(packages) || packages.length !== 1 || packages[0]?.id !== NUVIO_ID) return;
	const info = packages[0].manifest;
	if (info?.id !== NUVIO_ID || info.version !== v || info.type !== 'web' || info.rootRequired !== false) return;
	if (info.ipkUrl !== 'https://github.com/NuvioMedia/NuvioTVSmart/releases/download/' + v + '/' + name) return;
	if (typeof info.ipkSize !== 'number' || info.ipkSize <= 0 || info.ipkSize !== asset.size) return;
	if (info.ipkHash?.sha256 === asset.digest.slice(7)) return v;
}

/** Algunas versiones de webOS omiten la versión en listLaunchPoints. Solo tras
 * pulsar Comprobar y solo para la app enfocada, sin enumerar el resto ni pedir
 * el servicio root. Si no está autorizado se mantiene «desconocida». */
export async function checkInstalled (app: AppItem) {
	const current = versionOf(app.version);
	if (CUSTOM || current) return current;
	const result = await lunaCall<{returnValue?: boolean; appInfo?: {id?: string; version?: string}}>(
		'com.webos.applicationManager', 'getAppInfo', {id: app.id, properties: ['id', 'version']}
	);
	if (result.returnValue === true && result.appInfo?.id === app.id) return versionOf(result.appInfo.version);
}

/** Canal de consulta documentado, no deducción del origen de la instalación. */
export function routeFor (id: string, items: AppItem[], version?: string) {
	const homebrew = items.some((app) => app.id === HOMEBREW_ID);
	if (id === NUVIO_ID) {
		if (!homebrew) return {
			channel: 'Nuvio WebTV Installer',
			help: 'Homebrew no está visible. Usa Nuvio WebTV Installer en el ordenador para actualizar sin desinstalar.'
		};
		const age = compareVersions(version, '1.5.5');
		const help = age === undefined ? 'Si Nuvio pide el instalador, usa Homebrew.' :
			age < 0 ? 'Antes de 1.5.5, Nuvio pedía el instalador. Puedes usar Homebrew.' :
			'Abre Nuvio. Si el aviso ofrece «Instalar», confirma allí. Si no, usa Homebrew.';
		return {channel: 'Homebrew Channel', help, target: HOMEBREW_ID, inApp: age !== undefined && age >= 0};
	}
	if (id === MOONLIGHT_ID || id === HOMEBREW_ID) {
		if (!homebrew) return {channel: 'Proyecto Moonlight TV', help: 'Homebrew no está visible. Consulta la versión webOS del proyecto Moonlight TV.'};
		return {channel: 'Homebrew Channel', target: HOMEBREW_ID,
			help: 'Busca la ficha en Homebrew y elige «Update» solo si te ofrece una versión más reciente.'};
	}
	if (id === AURORA_ID) return {channel: 'Proyecto Aurora', help: 'Comprueba la edición webOS que publica el proyecto Aurora. No es el paquete de Moonlight.'};
	if (id === 'netflix' || id === 'com.telefonica.app.nux') return {
		channel: 'LG Content Store', help: 'En Aplicaciones, busca la app. Si tu modelo y región lo admiten, elige «Actualizar» en su ficha.',
		target: items.some((app) => app.id === LG_STORE_ID) ? LG_STORE_ID : undefined
	};
	return {channel: 'Sin verificar', help: 'Usa el mismo canal desde el que instalaste esta app. No la desinstales para actualizar.'};
}

export type Destination = 'homebrew' | 'store' | 'nuvio' | 'catalog';
export async function openUpdater (action: Destination, items: AppItem[], app: AppItem, local?: string, published?: string) {
	if (!items.some((item) => item.id === app.id)) throw new Error('App no disponible');
	const route = routeFor(app.id, items, local);
	const add = !CUSTOM && action === 'catalog' && app.id === NUVIO_ID && route.target === HOMEBREW_ID &&
		!!versionOf(published) && (!local || compareVersions(local, published) === -1);
	const id = action === 'store' && route.target === LG_STORE_ID ? LG_STORE_ID :
		action === 'homebrew' && route.target === HOMEBREW_ID ? HOMEBREW_ID :
		action === 'nuvio' && route.inApp ? NUVIO_ID : add ? HOMEBREW_ID : null;
	const target = items.find((item) => item.id === id);
	if (!target || !id) throw new Error('Canal no disponible');
	if (CUSTOM) return openTile(target);
	const result = await launchApp(id, add ? {launchMode: 'addRepository', url: NUVIO_CATALOG} : {}) as {returnValue?: boolean};
	if (result?.returnValue !== true) throw new Error('Apertura no confirmada');
}
