import {useEffect} from 'react';

// Navegación espacial: ↑ desde el dock vuelve a la última recomendación.
// ←→ cambia de columna y ↑↓ recorre las dos tarjetas pequeñas.
// OK lanza; Back abre la salida al Home de LG
// (diálogo Quedarse/Salir, estilo CleanFrame). Los overlays capturan antes
// (enabled). Tecla mantenida actúa una vez (OK/Back), las flechas repiten.
export type Zone = 'hero' | 'dock';

interface Handlers {
	zone: Zone;
	setZone: (z: Zone) => void;
	heroCount: number;
	dockCount: number;
	heroSel: number;
	setHeroSel: (updater: (prev: number) => number) => void;
	dockSel: number;
	setDockSel: (updater: (prev: number) => number) => void;
	onLaunch: () => void;
	onLibrary: () => void;
	onBack: () => void;
	enabled: boolean;
}

export function useRemoteNav ({zone, setZone, heroCount, dockCount, heroSel, setHeroSel, dockSel, setDockSel, onLaunch, onLibrary, onBack, enabled}: Handlers) {
	useEffect(() => {
		if (!enabled) return;

		const onKeyDown = (e: KeyboardEvent) => {
			const isBack = e.keyCode === 461 || e.key === 'Escape' || e.key === 'GoBack';
			if (isBack) {
				e.preventDefault();
				if (!e.repeat) onBack();   // mantenida: una sola vez
				return;
			}

			if (e.key === 'Enter') {
				if (e.repeat) return;
				e.preventDefault();
				onLaunch();
				return;
			}

			if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
				e.preventDefault();
				if (zone === 'dock' && e.key === 'ArrowDown') { if (!e.repeat) onLibrary(); return; }
				if (!heroCount) return;
				const up = e.key === 'ArrowUp';
				if (zone === 'hero' && up && heroSel === 2) setHeroSel(() => 1);
				else if (zone === 'hero' && !up && heroSel === 1 && heroCount > 2) setHeroSel(() => 2);
				else setZone(up ? 'hero' : 'dock');
				return;
			}

			if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
				e.preventDefault();
				const delta = e.key === 'ArrowRight' ? 1 : -1;
				if (zone === 'hero') setHeroSel((p) => delta < 0 ? 0 : (p === 0 && heroCount > 1 ? 1 : p));
				else setDockSel((p) => Math.max(0, Math.min(dockCount - 1, p + delta)));
			}
		};

		window.addEventListener('keydown', onKeyDown);
		return () => window.removeEventListener('keydown', onKeyDown);
	}, [zone, setZone, heroCount, dockCount, heroSel, setHeroSel, dockSel, setDockSel, onLaunch, onLibrary, onBack, enabled]);
}
