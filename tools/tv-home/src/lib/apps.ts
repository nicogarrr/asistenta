import {AURORA_ID, MOONLIGHT_ID} from '../service/pc-game.js';
import type {ScreenId} from './screens.js';

export interface AppItem {
	id: string;         // webOS appId — used for the real luna launch
	title: string;
	color: string;      // brand accent — tints the tile + dynamic background
	/** icon bundled into the app (public/icons/*). WAM sandboxes web apps to their own
	 *  dir, so cross-app icon paths are blocked — we ship copies pulled off the TV.
	 *  Monogram fallback if it ever fails to load. */
	icon?: string;
	/** Solo si el punto de lanzamiento incluye la versión de la app. */
	version?: string;
	/** 'internal' opens one of OUR screens (no luna launch) — e.g. the settings overlay */
	launchType?: 'app' | 'input' | 'internal';
}

// Identidad del manifiesto webOS de Nuvio Media. El título no acredita instalación.
export const NUVIO_ID = 'space.nuvio.webos';
export const HOMEBREW_ID = 'org.webosbrew.hbchannel';

// Catálogo de Nico (LG OLED C5, webOS rooteada), minimalista a propósito:
// solo lo que usa de verdad. Ids verificados contra `listApps` de la TV
// (2026-10-25) e iconos copiados de cada app real.
export const APPS: Record<Exclude<ScreenId, 'home'>, AppItem[]> = {
	// Up — juego (Moonlight) y Nuvio.
	game: [
		// Conserva el id de la ficha para no perder la posición ni las preferencias guardadas.
		{id: MOONLIGHT_ID, title: 'Jugar en PC', color: '#7c5cf6'},
		{id: NUVIO_ID, title: 'Nuvio TV', color: '#e91e63'}
	],
	// Down — streaming.
	stream: [
		{id: 'iboplayer.lg', title: 'IBO Player', color: '#e11d2e'},
		{id: 'netflix', title: 'Netflix', color: '#e50914', icon: 'icons/netflix.png'},
		{id: 'com.telefonica.app.nux', title: 'Movistar Plus+', color: '#019df4'}
	],
	// Left — media/alternativo.
	media: [
		{id: 'org.webosbrew.youtube.adfree', title: 'YouTube', color: '#ff0033'},
		{id: 'com.tvweb.dashboard', title: 'Asistenta', color: '#22c1dc'}
	],
	// Right — herramientas.
	misc: [
		{id: HOMEBREW_ID, title: 'Homebrew Channel', color: '#117465'},
		{id: 'internal.settings', title: 'Ajustes', color: '#94a3b8', icon: 'icons/settings.png', launchType: 'internal'}
	]
};

/**
 * Los que más usa Nico van primero en el dock (el foco inicial cae en el primer
 * tile). TIENEN que ser ids del catálogo APPS de arriba: un id que no existe no
 * rompe nada, pero silenciosamente no prioriza (bug 2026-11-02: ids antiguos de
 * Nuvio/Movistar que ya no eran los instalados).
 */
export const DOCK_PRIORITY = [NUVIO_ID, 'netflix', 'com.telefonica.app.nux', HOMEBREW_ID];

/** Orden estable: prioritarios primero (en el orden de DOCK_PRIORITY), el resto conserva su sitio. */
export function sortDockByPriority (items: AppItem[], manual = false): AppItem[] {
	const rank = (a: AppItem) => {
		const i = DOCK_PRIORITY.indexOf(a.id);
		// El nuevo acceso no desplaza las fichas de un dock ya personalizado.
		return i === -1 || (manual && a.id === HOMEBREW_ID) ? DOCK_PRIORITY.length : i;
	};
	return [...items].sort((a, b) => rank(a) - rank(b));
}

/** Ajustes no se puede ocultar, ni siquiera al restaurar preferencias antiguas. */
export function visibleDock (items: AppItem[], hidden: ReadonlySet<string>, manual = false): AppItem[] {
	return sortDockByPriority(items.filter((app) => app.launchType === 'internal' || !hidden.has(app.id)), manual);
}

/** La selección se guarda por id: los índices cambian al ocultar o descubrir apps. */
export function dockIndex (items: AppItem[], id: string | null): number {
	return Math.max(0, items.findIndex((a) => a.id === id));
}

/** Cinco posiciones visibles y tres por lado para que las flechas puedan repetir
 *  sin montar el catálogo completo. Los extremos no dejan huecos. */
export function dockWindow (count: number, selected: number) {
	const visible = Math.min(count, 5);
	const first = Math.max(0, Math.min(selected - 2, count - visible));
	return {visible, first, start: Math.max(0, first - 3), end: Math.min(count, first + visible + 3)};
}

/** Solo accesos visibles que confirmó webOS. No usar la lista fija del dock como
 * prueba de instalación ni tratar el nombre de un acceso como su identidad. */
export function dockInventory (points: unknown) {
	if (!Array.isArray(points)) throw new Error('Inventario no disponible');
	const known = new Map(Object.values(APPS).flat().map((app) => [app.id, app]));
	known.set(MOONLIGHT_ID, {id: MOONLIGHT_ID, title: 'Moonlight TV', color: '#7c5cf6'});
	known.set(AURORA_ID, {id: AURORA_ID, title: 'Aurora', color: '#116185'});
	const installed = new Map<string, AppItem>();
	const extra: AppItem[] = [];
	for (const point of points) {
		const id = point?.id;
		if (typeof id !== 'string' || !id.trim() || installed.has(id)) continue;
		if (point.visible === false || point.hidden === true || point.launchable === false) continue;
		if (/^(internal\.|com\.palm\.|com\.webos\.service|tld\.my\.customhome$|com\.webos\.app\.home$)/.test(id)) continue;
		const app = known.get(id);
		const version = typeof point.version === 'string' && point.version.length <= 32 ? point.version : undefined;
		if (app) {
			installed.set(id, version ? {...app, version} : app);
			continue;
		}
		const title = typeof point.title === 'string' ? point.title.trim() : '';
		if (!title || /^(nuvio tv|homebrew( channel)?)$/i.test(title)) continue;
		const other: AppItem = {id, title, color: '#8ea2ff'};
		if (version) other.version = version;
		installed.set(id, other);
		extra.push(other);
	}
	return {installed, extra};
}

/** Mismo orden y ocultas que el dock. Aquí los dos clientes de «Jugar en PC»
 * se pueden abrir por separado, sin contar el atajo ni Ajustes como apps. */
export function libraryApps (dock: AppItem[], installed: ReadonlyMap<string, AppItem>, hidden: ReadonlySet<string>) {
	const apps: AppItem[] = [];
	for (const tile of dock) {
		const app = installed.get(tile.id);
		if (app) apps.push({...app, icon: tile.icon});
		if (tile.id === MOONLIGHT_ID && !hidden.has(AURORA_ID)) {
			const aurora = installed.get(AURORA_ID);
			if (aurora) apps.push(aurora);
		}
	}
	return apps;
}
