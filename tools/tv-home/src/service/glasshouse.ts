/// <reference types="vite/client" />
import type {AppItem} from '../lib/apps';
import type {HomeConfig} from '../lib/config';

// Dos builds independientes: ni siquiera con PalmServiceBridge presente debe
// un ZIP de Home → Custom recurrir a Luna o al servicio de la IPK.
export const CUSTOM = import.meta.env.MODE === 'glasshouse';

type Reply<T> = (error: unknown, value?: T) => void;
type Item = {id: string; title: string; icon?: string; hidden?: boolean; folder?: boolean};
type Catalogue = {apps: Item[]; inputs: Item[]};
interface Kit {
	catalogue: (cb: Reply<Catalogue>) => void;
	open: (kind: 'app' | 'input', id: string, cb: Reply<void>) => void;
	iconUrl: (id: string) => string;
	onHome: (cb: () => void) => void;
	onChanged: (cb: () => void) => void;
	isCovered: () => boolean;
	onCovered: (cb: (covered: boolean) => void) => void;
	storage?: {
		get: (key: string, cb: Reply<Partial<HomeConfig>>) => void;
		set: (key: string, value: Partial<HomeConfig>, cb: Reply<void>) => void;
	};
}
declare global { interface Window {Glasshouse?: Kit} }

function call<T> (send: (kit: Kit, reply: Reply<T>) => void, timeout = 4000): Promise<T | undefined> {
	return new Promise((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error('Glasshouse no responde')), timeout);
		const reply: Reply<T> = (err, value) => {
			window.clearTimeout(timer);
			if (err) reject(err); else resolve(value);
		};
		try {
			if (!window.Glasshouse) throw new Error('Falta el kit de Glasshouse');
			send(window.Glasshouse, reply);
		} catch (error) { reply(error); }
	});
}

// No seguir URLs del inventario. Solo el icono local del propio kit.
function localIcon (item: Item) {
	if (!item.icon) return;
	try {
		const url = new URL(window.Glasshouse!.iconUrl(item.id), location.href);
		if (url.origin === location.origin && !url.username && !url.password) return url.href;
	} catch { /* el monograma local sigue disponible */ }
}

export async function catalogue () {
	const result = await call<Catalogue>((kit, reply) => kit.catalogue(reply));
	if (!Array.isArray(result?.apps) || !Array.isArray(result.inputs)) throw new Error('Catálogo no disponible');
	const visible = (item: Item) => item && !item.hidden && typeof item.id === 'string' && item.id.trim() &&
		typeof item.title === 'string' && item.title.trim();
	const apps = result.apps.filter(visible).sort((a, b) => Number(!!a.folder) - Number(!!b.folder))
		.map((app) => ({id: app.id, title: app.title, icon: localIcon(app)}));
	const inputs = new Map<string, AppItem>();
	for (const item of result.inputs.filter(visible)) {
		// Nombre interno distinto aunque la entrada y una app compartan ID.
		const id = 'internal.input:' + item.id;
		inputs.set(id, {id, title: item.title, launchType: 'input', color: '#117465'});
	}
	return {apps, inputs: [...inputs.values()]};
}

export async function openTile (tile: AppItem) {
	const input = tile.launchType === 'input';
	const id = input ? tile.id.slice('internal.input:'.length) : tile.id;
	// El kit notifica éxito con cb(null), no con {returnValue: true}.
	await call<void>((kit, reply) => kit.open(input ? 'input' : 'app', id, reply));
}

// El almacenamiento de la página puede vaciarse en un arranque en frío.
// No importar la configuración de otra Home, credenciales ni datos del catálogo.
const STORE = 'asistenta.display.v1';
let preferences: Partial<HomeConfig> = {};
function display (c: Partial<HomeConfig>) {
	const {clock24, tempUnit, userName, location, showWeather, bgAnimated, bgTheme, bgDensity, bgSpeed, analogClock, oledGuard} = c;
	return {clock24, tempUnit, userName, showWeather, bgAnimated, bgTheme, bgDensity, bgSpeed, analogClock, oledGuard,
		location: location && {name: location.name, latitude: location.latitude, longitude: location.longitude}};
}

export function readDisplay (defaults: HomeConfig): HomeConfig {
	return {...defaults, ...preferences, liveIcons: false, picksEnabled: false, tmdbKey: '', ambientPhotos: false};
}

export function saveDisplay (config: HomeConfig) {
	preferences = display(config);
	try { window.Glasshouse?.storage?.set(STORE, preferences, () => {}); } catch { /* solo en memoria */ }
}

// Las suscripciones del kit no tienen unsubscribe: una sola vez por página,
// fuera de React. Al cubrirse se desmonta la UI, no la página ni el heartbeat.
export async function startCustom (defaults: HomeConfig, draw: (covered: boolean, home: number, revision: number) => void) {
	const kit = window.Glasshouse;
	if (!kit) return;
	if (kit.storage) {
		const stored = await call<Partial<HomeConfig>>((k, cb) => k.storage!.get(STORE, cb), 600).catch(() => undefined);
		if (stored) {
			const c = {...defaults, ...stored};
			if (typeof c.userName === 'string' && typeof c.location?.name === 'string' &&
				Number.isFinite(c.location.latitude) && Math.abs(c.location.latitude) <= 90 &&
				Number.isFinite(c.location.longitude) && Math.abs(c.location.longitude) <= 180 &&
				['celsius', 'fahrenheit'].includes(c.tempUnit) && ['classic', 'mono', 'ember', 'aurora'].includes(c.bgTheme) &&
				['low', 'normal', 'high'].includes(c.bgDensity) && ['slow', 'normal', 'fast'].includes(c.bgSpeed) &&
				[c.clock24, c.showWeather, c.bgAnimated, c.analogClock, c.oledGuard].every((v) => typeof v === 'boolean')) {
				preferences = display(c);
			}
		}
	}
	let home = 0, revision = 0;
	let covered = kit.isCovered();
	const render = () => draw(covered || document.hidden, home, revision);
	kit.onCovered((value) => { covered = value; render(); });
	kit.onHome(() => { home++; render(); });
	kit.onChanged(() => { revision++; if (!covered && !document.hidden) render(); });
	document.addEventListener('visibilitychange', render);
	render();
}
