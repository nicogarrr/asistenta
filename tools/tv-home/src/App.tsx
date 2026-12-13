import {useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef} from 'react';
import Background from './components/Background';
import Settings from './components/Settings';
import AppLibrary from './components/AppLibrary';
import PcGame from './components/PcGame';
import {MOONLIGHT_ID} from './service/pc-game';
import Ambient from './components/Ambient';
import ExitPrompt, {LG_HOME_APP_ID} from './components/ExitPrompt';
import Home from './screens/Home';
import {useRemoteNav, type Zone} from './hooks/useRemoteNav';
import {dockIndex, dockInventory, HOMEBREW_ID, libraryApps, NUVIO_ID, visibleDock, type AppItem} from './lib/apps';
import {buildLists, hasSavedOrder, loadHidden, saveHidden, type CatId} from './lib/order';
import {ConfigContext, loadConfig, saveConfig, type HomeConfig} from './lib/config';
import {fetchPicks, type Pick} from './service/tmdb';
import {launchApp, listLaunchPoints, blockScreenSaver, assertSoundOutput, guardSoundOutput, isWebOS, noteVisible} from './service/luna';
import {clearIconCache, listLaunchPointsRoot, loadIcons} from './service/appexec';

const IDLE_MS = 60_000;      // sin input este tiempo → reloj ambient
const JITTER_MS = 150_000;   // guardia OLED: desplaza la UI ±2px con esta cadencia
const PICKS_REFRESH_MS = 30 * 60_000;

// Orden del dock: sus categorías de siempre en orden de uso.
const DOCK_ORDER: CatId[] = ['stream', 'media', 'game', 'misc'];

export default function App () {
	const [zone, setZone] = useState<Zone>('dock');
	const [heroSel, setHeroSel] = useState(0);
	const [dockId, setDockId] = useState<string | null>(null);
	const [picks, setPicks] = useState<Pick[]>([]);
	const [inventory, setInventory] = useState(() => dockInventory([]));
	const [icons, setIcons] = useState<Record<string, string>>({});
	const [orderVersion, setOrderVersion] = useState(0);
	const [hidden, setHidden] = useState<Set<string>>(loadHidden);
	const [libraryOpen, setLibraryOpen] = useState(false);
	const [libraryId, setLibraryId] = useState<string | null>(null);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [gameOpen, setGameOpen] = useState(false);
	const [exitAsk, setExitAsk] = useState(false);
	const [ambient, setAmbient] = useState(false);
	const [config, setConfig] = useState<HomeConfig>(loadConfig);
	const [toast, setToast] = useState<string | null>(null);
	const [launchFx, setLaunchFx] = useState<string | null>(null);
	const [jitter, setJitter] = useState({x: 0, y: 0});
	const lastInput = useRef(Date.now());
	const toastTimer = useRef(0);

	// La misma lista para el dock y Ajustes. No se toca el orden ni los
	// ocultos guardados si una aplicación desaparece o el inventario llega tarde.
	const lists = useMemo(() => {
		const groups = buildLists(inventory.extra);
		for (const cat of DOCK_ORDER) {
			groups[cat] = groups[cat]
				.filter((a) => (a.id !== NUVIO_ID && a.id !== HOMEBREW_ID) || inventory.installed.has(a.id))
				.map((a) => config.liveIcons && icons[a.id] ? {...a, icon: icons[a.id]} : a);
		}
		return groups;
	}, [inventory, icons, config.liveIcons, orderVersion]);

	// Dock aplanado (visibles), en orden de uso. El tile de Ajustes va en misc.
	const dock = useMemo(() => {
		return visibleDock(DOCK_ORDER.flatMap((cat) => lists[cat]), hidden, hasSavedOrder());
	}, [lists, hidden]);
	const library = useMemo(() => libraryApps(dock, inventory.installed, hidden), [dock, inventory, hidden]);
	const showLibrary = libraryOpen && library.length > 0;
	const openLibrary = useCallback(() => {
		if (!library.length) return;
		setLibraryId((id) => library.some((app) => app.id === id) ? id : library[dockIndex(library, dockId)].id);
		setLibraryOpen(true);
	}, [library, dockId]);
	const closeLibrary = useCallback(() => setLibraryOpen(false), []);
	useEffect(() => {
		if (libraryOpen && !library.some((app) => app.id === libraryId)) closeLibrary();
	}, [libraryOpen, library, libraryId, closeLibrary]);
	const dockSel = dockIndex(dock, dockId);
	// Fija también la primera selección. Si Nuvio llega después y se inserta
	// al principio, OK sigue abriendo la ficha que el usuario estaba mirando.
	const selectedId = dock[dockSel]?.id ?? null;
	useLayoutEffect(() => {
		if (dockId !== selectedId) setDockId(selectedId);
	}, [dockId, selectedId]);
	const setDockSel = useCallback((move: (prev: number) => number) => {
		setDockId((id) => dock[move(dockIndex(dock, id))]?.id ?? null);
	}, [dock]);

	const showToast = useCallback((msg: string) => {
		setToast(msg);
		window.clearTimeout(toastTimer.current);
		toastTimer.current = window.setTimeout(() => setToast(null), 2600);
	}, []);

	// Recomendaciones TMDB (free-my-tv). Sin clave: sección oculta.
	useEffect(() => {
		if (!config.picksEnabled || !config.tmdbKey.trim()) { setPicks([]); return; }
		let alive = true;
		const load = () => { fetchPicks(config.tmdbKey, config.tmdbRegion).then((p) => { if (alive) setPicks(p); }); };
		load();
		const id = window.setInterval(load, PICKS_REFRESH_MS);
		return () => { alive = false; window.clearInterval(id); };
	}, [config.picksEnabled, config.tmdbKey, config.tmdbRegion]);

	const heroPicks = useMemo(() => picks.slice(0, 3), [picks]);
	// Si una actualización deja menos recomendaciones, no queda un foco invisible.
	useEffect(() => {
		if (!heroPicks.length) setZone('dock');
		setHeroSel((i) => Math.min(i, Math.max(0, heroPicks.length - 1)));
	}, [heroPicks.length]);

	// La consulta normal se repite al volver de otra app. El muestreo
	// opcional de iconos no se repite por cambiar de visibilidad.
	useEffect(() => {
		if (!isWebOS()) return;
		let alive = true;
		let generation = 0;
		const refresh = async (withIcons: boolean) => {
			const current = ++generation;
			try {
				const result = await listLaunchPoints();
				if (!alive || current !== generation) return;
				setInventory(dockInventory(result.launchPoints));
			} catch {
				// No mantener accesos ya sin confirmar. Las preferencias siguen guardadas.
				if (alive && current === generation) setInventory(dockInventory([]));
				return;
			}
			if (!withIcons) return;
			if (!config.liveIcons) {
				setIcons({});
				try { clearIconCache(localStorage); } catch { /* sin almacenamiento */ }
				return;
			}
			listLaunchPointsRoot()
				.then((points) => loadIcons(points, localStorage))
				.then((byId) => { if (alive) setIcons(byId); })
				.catch(() => { /* sin servicio: monogramas locales */ });
		};
		const resume = () => { if (!document.hidden) void refresh(false); };
		void refresh(true);
		document.addEventListener('visibilitychange', resume);
		return () => { alive = false; document.removeEventListener('visibilitychange', resume); };
	}, [config.liveIcons]);

	// Salvapantallas: 'ambient' (por defecto) veta el de la TV y pone el reloj;
	// 'system' lo deja pasar (kit de arte, una vez verificado en la TV).
	useEffect(() => {
		if (config.tvScreensaver !== 'ambient') return;
		return blockScreenSaver();
	}, [config.tvScreensaver]);

	// Guardia eARC (ver luna.ts): LG home renegocia el audio al enfocar apps; al
	// sustituirlo hay que reafirmar la salida configurada tras lanzar y al volver.
	useEffect(() => {
		if (!isWebOS()) return;
		const cancelGuard = guardSoundOutput();
		const onVis = () => { if (!document.hidden) { assertSoundOutput().catch(() => { /* best-effort */ }); noteVisible(); } };
		noteVisible();
		document.addEventListener('visibilitychange', onVis);
		return () => { cancelGuard(); document.removeEventListener('visibilitychange', onVis); };
	}, []);

	// Idle → ambient. Cualquier input despierta (la tecla que despierta no navega).
	useEffect(() => {
		const poke = (event: Event) => {
			lastInput.current = Date.now();
			if (!ambient) return;
			// Una tecla de despertar no es una orden para el panel que reaparece.
			if (event instanceof KeyboardEvent && (event.keyCode === 461 ||
				['Enter', 'Escape', 'GoBack', 'Tab', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key))) {
				event.preventDefault();
				event.stopImmediatePropagation();
			}
			setAmbient(false);
		};
		window.addEventListener('keydown', poke, true);
		window.addEventListener('pointermove', poke, true);
		window.addEventListener('mousedown', poke, true);
		const id = window.setInterval(() => {
			if (!settingsOpen && Date.now() - lastInput.current >= IDLE_MS) {
				setGameOpen(false);
				setLibraryOpen(false);
				setAmbient(true);
			}
		}, 5000);
		return () => {
			window.clearInterval(id);
			window.removeEventListener('keydown', poke, true);
			window.removeEventListener('pointermove', poke, true);
			window.removeEventListener('mousedown', poke, true);
		};
	}, [settingsOpen, ambient]);

	// Guardia OLED: jitter lento de toda la UI (se puede apagar en Ajustes).
	useEffect(() => {
		if (!config.oledGuard) { setJitter({x: 0, y: 0}); return; }
		const id = window.setInterval(() => {
			setJitter({x: Math.round(Math.random() * 4 - 2), y: Math.round(Math.random() * 4 - 2)});
		}, JITTER_MS);
		return () => window.clearInterval(id);
	}, [config.oledGuard]);

	const launchTile = useCallback((app: AppItem) => {
		setLibraryOpen(false);
		setLaunchFx(app.id);
		window.setTimeout(() => setLaunchFx(null), 700);
		if (isWebOS()) {
			window.setTimeout(() => { assertSoundOutput().catch(() => { /* best-effort */ }); }, 1500);
			launchApp(app.id).catch(() => showToast(`No se pudo abrir ${app.title}`));
		}
	}, [showToast]);

	const onLaunch = useCallback(() => {
		// Clave de pulso para el feedback visual del lanzamiento.
		if (zone === 'hero') {
			const pick = heroPicks[heroSel];
			if (!pick) return;
			const key = `${pick.kind}-${pick.id}`;
			setLaunchFx(key);
			window.setTimeout(() => setLaunchFx(null), 700);
			if (isWebOS()) {
				window.setTimeout(() => { assertSoundOutput().catch(() => { /* best-effort */ }); }, 1500);
				launchApp(pick.providerAppId).catch(() => showToast(`No se pudo abrir ${pick.providerName}`));
			}
			return;
		}
		const app = dock[dockSel];
		if (!app) return;
		if (app.id === MOONLIGHT_ID) { setGameOpen(true); return; }
		if (app.launchType === 'internal') { setSettingsOpen(true); return; }
		launchTile(app);
	}, [zone, heroSel, dockSel, heroPicks, dock, showToast, launchTile]);

	const onConfigChange = useCallback((c: HomeConfig) => { setConfig(c); saveConfig(c); }, []);
	const onOrderReset = useCallback(() => setOrderVersion((v) => v + 1), []);
	const closeGame = useCallback(() => setGameOpen(false), []);
	const closeSettings = useCallback(() => setSettingsOpen(false), []);
	const onBack = useCallback(() => setExitAsk(true), []);
	const onExitStay = useCallback(() => setExitAsk(false), []);
	const onExitLeave = useCallback(() => {
		setExitAsk(false);
		if (isWebOS()) {
			launchApp(LG_HOME_APP_ID).catch(() => showToast('No se pudo abrir el Home de LG'));
		}
	}, [showToast]);
	const onToggleHide = useCallback((id: string) => {
		setHidden((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id); else next.add(id);
			saveHidden(next);
			return next;
		});
	}, []);

	useRemoteNav({
		zone, setZone,
		heroCount: heroPicks.length, dockCount: dock.length,
		heroSel, setHeroSel, dockSel, setDockSel,
		onLaunch, onBack, onLibrary: openLibrary,
		enabled: !settingsOpen && !showLibrary && !gameOpen && !ambient && !exitAsk
	});

	return (
		<ConfigContext.Provider value={config}>
			<Background screen="home" ambient={ambient} />
			<div className="tv-stage">
				<div
					className="absolute inset-0 z-10 h-full w-full"
					aria-hidden={settingsOpen || showLibrary || gameOpen || ambient || exitAsk}
					style={{
						transform: `translate(${jitter.x}px, ${jitter.y}px)`,
						transition: 'opacity 1s ease',
						opacity: ambient ? 0 : 1
					}}
				>
					<Home
						picks={heroPicks}
						heroSel={heroSel}
						dock={dock}
						dockSel={dockSel}
						zone={zone}
						launchingKey={launchFx}
						appCount={library.length} onLibrary={openLibrary}
					/>
				</div>

				{ambient && <Ambient picks={picks} />}
				{showLibrary && (
					<AppLibrary items={library} selectedId={libraryId} onSelect={setLibraryId}
						onOpen={launchTile} onClose={closeLibrary} />
				)}
				{gameOpen && <PcGame onClose={closeGame} />}
				{/* El reloj no conserva una salida preseleccionada. Al volver, Quedarse recibe el foco. */}
				{exitAsk && !ambient && <ExitPrompt onStay={onExitStay} onLeave={onExitLeave} />}

				{settingsOpen && (
					<Settings
						config={config} onChange={onConfigChange} onClose={closeSettings}
						onOrderReset={onOrderReset}
						lists={lists} hidden={hidden} onToggleHide={onToggleHide}
					/>
				)}

				<div
					role="status" aria-atomic="true"
					className="absolute left-1/2 top-[6%] z-50 max-w-[85%] truncate rounded-full px-7 py-3.5 text-lg font-medium"
					style={{
						color: '#eef1ff',
						background: 'rgba(20,24,38,0.92)',
						border: '1px solid rgba(124,168,255,0.4)',
						opacity: toast ? 1 : 0,
						transform: `translateX(-50%) translateY(${toast ? 0 : -8}px)`,
						transition: 'opacity 0.3s ease, transform 0.3s ease',
						pointerEvents: 'none'
					}}
				>
					{toast}
				</div>
			</div>
		</ConfigContext.Provider>
	);
}
