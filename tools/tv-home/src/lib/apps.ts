import type {ScreenId} from './screens.js';

export interface AppItem {
	id: string;         // webOS appId — used for the real luna launch
	title: string;
	color: string;      // brand accent — tints the tile + dynamic background
	/** icon bundled into the app (public/icons/*). WAM sandboxes web apps to their own
	 *  dir, so cross-app icon paths are blocked — we ship copies pulled off the TV.
	 *  Monogram fallback if it ever fails to load. */
	icon?: string;
	/** 'internal' opens one of OUR screens (no luna launch) — e.g. the settings overlay */
	launchType?: 'app' | 'input' | 'internal';
}

// Catálogo de Nico (LG OLED C5, webOS rooteada), minimalista a propósito:
// solo lo que usa de verdad. Ids verificados contra `listApps` de la TV
// (2026-10-25) e iconos copiados de cada app real.
export const APPS: Record<Exclude<ScreenId, 'home'>, AppItem[]> = {
	// Up — juego (Moonlight) y Nuvio.
	game: [
		// Conserva el id de la ficha para no perder la posición ni las preferencias guardadas.
		{id: 'com.limelight.webos', title: 'Jugar en PC', color: '#7c5cf6'},
		{id: 'space.nuvio.webos', title: 'Nuvio TV', color: '#e91e63'}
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
		{id: 'internal.settings', title: 'Ajustes', color: '#94a3b8', icon: 'icons/settings.png', launchType: 'internal'}
	]
};

/**
 * Los que más usa Nico van primero en el dock (el foco inicial cae en el primer
 * tile). TIENEN que ser ids del catálogo APPS de arriba: un id que no existe no
 * rompe nada, pero silenciosamente no prioriza (bug 2026-11-02: ids antiguos de
 * Nuvio/Movistar que ya no eran los instalados).
 */
export const DOCK_PRIORITY = ['space.nuvio.webos', 'netflix', 'com.telefonica.app.nux'];

/** Orden estable: prioritarios primero (en el orden de DOCK_PRIORITY), el resto conserva su sitio. */
export function sortDockByPriority (items: AppItem[]): AppItem[] {
	const rank = (a: AppItem) => { const i = DOCK_PRIORITY.indexOf(a.id); return i === -1 ? DOCK_PRIORITY.length : i; };
	return [...items].sort((a, b) => rank(a) - rank(b));
}

/** Ajustes no se puede ocultar, ni siquiera al restaurar preferencias antiguas. */
export function visibleDock (items: AppItem[], hidden: ReadonlySet<string>): AppItem[] {
	return sortDockByPriority(items.filter((app) => app.launchType === 'internal' || !hidden.has(app.id)));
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
