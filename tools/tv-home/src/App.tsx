import {useState, useEffect, useCallback, useMemo, useRef} from 'react';
import Background from './components/Background';
import Settings from './components/Settings';
import PcGame from './components/PcGame';
import {AURORA_ID, MOONLIGHT_ID} from './service/pc-game';
import Ambient from './components/Ambient';
import ExitPrompt, {LG_HOME_APP_ID} from './components/ExitPrompt';
import Home from './screens/Home';
import {useRemoteNav, type Zone} from './hooks/useRemoteNav';
import {dockIndex, visibleDock, type AppItem} from './lib/apps';
import {buildLists, loadHidden, saveHidden, type CatId} from './lib/order';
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
	const [discovered, setDiscovered] = useState<AppItem[]>([]);
	const [hidden, setHidden] = useState<Set<string>>(loadHidden);
	const [lists, setLists] = useState<Record<CatId, AppItem[]>>(() => buildLists());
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

	// Dock aplanado (visibles), en orden de uso. El tile de Ajustes va en misc.
	const dock = useMemo(() => {
		return visibleDock(DOCK_ORDER.flatMap((cat) => lists[cat]), hidden);
	}, [lists, hidden]);
	const dockSel = dockIndex(dock, dockId);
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

	// Descubrimiento en caliente: las apps instaladas en la TV que falten en el
	// catálogo aparecen solas en "Apps" (monograma; los iconos van en el paquete).
	// Con "Iconos reales" (OPT-IN root Homebrew, patrón Hearth) se piden además las
	// rutas de icono como root y se leen en base64 en UN round-trip; fallo → monograma.
	useEffect(() => {
		if (!isWebOS()) return;
		let alive = true;
		listLaunchPoints()
			.then((res) => {
				if (!alive) return;
				const known = new Set<string>();
				for (const cat of ['game', 'stream', 'media', 'misc'] as CatId[]) {
					for (const a of buildLists()[cat]) known.add(a.id);
				}
				// Filtro de basura (idea CleanFrame): servicios internos, utilidades
				// del sistema, nosotros mismos y el Home de LG no entran al dock.
				// Lista AFINADA con el inventario de la fase 2; com.lge.* NO se
				// excluye aún (auditoría: demasiado amplio sin inventario real).
				const JUNK = /^(com\.palm\.|com\.webos\.service|tld\.my\.customhome$)|^com\.webos\.app\.home$/;
				const extra: AppItem[] = (res.launchPoints || [])
					// La ficha de juego agrupa Moonlight y Aurora, no se duplica Aurora en Apps.
					.filter((lp) => lp?.id && lp.id !== AURORA_ID && !known.has(lp.id) && lp.title && !JUNK.test(lp.id))
					.map((lp) => ({id: lp.id, title: lp.title, color: '#8ea2ff'}));
				if (extra.length) {
					setDiscovered(extra);
					setLists(buildLists(extra));
				}

				if (!config.liveIcons) { clearIconCache(localStorage); return; }
				// Iconos reales: la lista root da rutas de icono que la llamada sin
				// root no devuelve; se aplican a catálogo Y descubiertas (el mapa
				// funcional respeta reordenaciones/ocultos que haya hecho Nico).
				listLaunchPointsRoot()
					.then((points) => loadIcons(points, localStorage))
					.then((iconById) => {
						if (!alive || !Object.keys(iconById).length) return;
						const withIcon = (a: AppItem): AppItem => (iconById[a.id] ? {...a, icon: iconById[a.id]} : a);
						setDiscovered((prev) => prev.map(withIcon));
						setLists((prev) => {
							const next = {...prev};
							for (const cat of ['game', 'stream', 'media', 'misc'] as CatId[]) next[cat] = prev[cat].map(withIcon);
							return next;
						});
					})
					.catch(() => { /* sin root/servicio: monogramas, como siempre */ });
			})
			.catch(() => { /* el catálogo basta */ });
		return () => { alive = false; };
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
		const poke = () => { lastInput.current = Date.now(); setAmbient(false); };
		window.addEventListener('keydown', poke, true);
		window.addEventListener('pointermove', poke, true);
		window.addEventListener('mousedown', poke, true);
		const id = window.setInterval(() => {
			if (!settingsOpen && Date.now() - lastInput.current >= IDLE_MS) {
				setGameOpen(false);
				setAmbient(true);
			}
		}, 5000);
		return () => {
			window.clearInterval(id);
			window.removeEventListener('keydown', poke, true);
			window.removeEventListener('pointermove', poke, true);
			window.removeEventListener('mousedown', poke, true);
		};
	}, [settingsOpen]);

	// Guardia OLED: jitter lento de toda la UI (se puede apagar en Ajustes).
	useEffect(() => {
		if (!config.oledGuard) { setJitter({x: 0, y: 0}); return; }
		const id = window.setInterval(() => {
			setJitter({x: Math.round(Math.random() * 4 - 2), y: Math.round(Math.random() * 4 - 2)});
		}, JITTER_MS);
		return () => window.clearInterval(id);
	}, [config.oledGuard]);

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
		setLaunchFx(app.id);
		window.setTimeout(() => setLaunchFx(null), 700);
		if (isWebOS()) {
			window.setTimeout(() => { assertSoundOutput().catch(() => { /* best-effort */ }); }, 1500);
			launchApp(app.id).catch(() => showToast(`No se pudo abrir ${app.title}`));
		}
	}, [zone, heroSel, dockSel, heroPicks, dock, showToast]);

	const onConfigChange = useCallback((c: HomeConfig) => { setConfig(c); saveConfig(c); }, []);
	const onOrderReset = useCallback(() => setLists(buildLists(discovered)), [discovered]);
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
		onLaunch, onBack,
		enabled: !settingsOpen && !gameOpen && !ambient && !exitAsk
	});

	return (
		<ConfigContext.Provider value={config}>
			<div className="relative h-full w-full overflow-hidden bg-background">
				<Background screen="home" ambient={ambient} />

				<div
					className="absolute inset-0 z-10 h-full w-full"
					aria-hidden={settingsOpen || gameOpen || ambient || exitAsk}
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
					/>
				</div>

				{ambient && <Ambient picks={picks} />}
				{gameOpen && <PcGame onClose={closeGame} />}
				{exitAsk && <ExitPrompt onStay={onExitStay} onLeave={onExitLeave} />}

				{settingsOpen && (
					<Settings
						config={config} onChange={onConfigChange} onClose={closeSettings}
						onOrderReset={onOrderReset}
						lists={lists} hidden={hidden} onToggleHide={onToggleHide}
					/>
				)}

				<div
					role="status" aria-atomic="true"
					className="absolute left-1/2 top-[6vh] z-50 max-w-[85vw] truncate rounded-full px-7 py-3.5 text-lg font-medium"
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
