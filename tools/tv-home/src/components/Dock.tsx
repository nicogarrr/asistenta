import {useState, memo} from 'react';
import {dockWindow, HOMEBREW_ID, NUVIO_ID, type AppItem} from '../lib/apps';

// Una sola etiqueta para el foco; la fila se mueve en el compositor.
const TILE = 136;
const STEP = 186;
const DOCK_H = 176;
const PAD = 30;   // holgura del recorte para que el tile enfocado no se corte

const EASE = '140ms var(--m3-ease-emphasized)';

export function AppArt ({app}: {app: AppItem}) {
	const [broken, setBroken] = useState(false);
	const show = app.icon && !broken;
	if (show) {
		return <img src={app.icon} alt="" draggable={false} onError={() => setBroken(true)} className="h-full w-full object-cover" />;
	}
	// Marcas locales sin red ni permiso de iconos reales. El nombre enfocado
	// identifica también dos apps que compartan inicial.
	const glyph = (() => {
		switch (app.id) {
			case 'com.limelight.webos':
				return <path d="M37 9a24 24 0 1 0 18 32A22 22 0 0 1 37 9ZM48 8l2.5 7L58 18l-7.5 2.5L48 28l-3-7.5L38 18l7-3Z" />;
			case HOMEBREW_ID:
				return <path d="M12 17h31v29a6 6 0 0 1-6 6H18a6 6 0 0 1-6-6Zm31 6h5a8 8 0 0 1 0 16h-5M21 25v18m12-18v18M20 6v3m14-3v3" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />;
			case NUVIO_ID:
				return <path d="M14 50V14l36 36V14" fill="none" stroke="currentColor" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />;
			case 'org.webosbrew.youtube.adfree':
				return <path d="M5 32Q5 13 13 13Q32 11 51 13Q59 13 59 32T51 51Q32 53 13 51Q5 51 5 32ZM27 23v18l15-9Z" fillRule="evenodd" />;
			case 'iboplayer.lg':
				return <path d="M5 10h54v37H5Zm5 5v27h44V15Zm16 5 15 9-15 9Zm-9 32h30v4H17Z" fillRule="evenodd" />;
			case 'com.tvweb.dashboard':
				return <path d="M8 28v8m12-17v26M32 9v46m12-36v26m12-17v8" stroke="currentColor" strokeWidth="6" strokeLinecap="round" />;
			default:
				return null;
		}
	})();
	return (
		<span className="flex h-full w-full items-center justify-center font-semibold text-white/95"
			style={{fontSize: 48, background: `linear-gradient(145deg, ${app.color}, ${app.color}40)`}}>
			{glyph ? <svg viewBox="0 0 64 64" width="82" height="82" fill="currentColor" aria-hidden="true">{glyph}</svg>
				: app.id === 'com.telefonica.app.nux' ? 'M+' : app.title[0]}
		</span>
	);
}

const Tile = memo(function Tile ({app, index, count, focused, launching}: {app: AppItem; index: number; count: number; focused: boolean; launching: boolean}) {
	return (
		<div
			role="option" aria-label={app.title} aria-selected={focused} aria-posinset={index + 1} aria-setsize={count}
			className="tv-focus absolute flex items-center justify-center overflow-hidden"
			style={{
				left: index * STEP, width: TILE, height: TILE, borderRadius: 38,
				background: 'rgba(255,255,255,0.055)',
				border: `2px solid ${focused ? 'rgba(255,255,255,0.72)' : 'rgba(255,255,255,0.045)'}`,
				transform: focused ? 'scale(1.06)' : 'scale(1)',
				opacity: focused ? 1 : 0.82,
				transition: `transform ${EASE}, opacity ${EASE}, border-color var(--m3-dur-short) var(--m3-ease-standard)`,
				boxShadow: focused ? '0 0 0 1px rgba(124,168,255,0.22), 0 18px 44px -18px rgba(0,0,0,0.9)' : 'none',
				animation: launching ? 'launch-pulse 0.55s var(--m3-ease-emphasized)' : 'none'
			}}
		>
			<AppArt key={app.icon} app={app} />
		</div>
	);
});

export default function Dock ({items, selected, active, launchingId}: {items: AppItem[]; selected: number; active: boolean; launchingId: string | null}) {
	if (!items.length) return null;
	const {visible, first, start, end} = dockWindow(items.length, selected);
	const winW = (visible - 1) * STEP + TILE;
	return (
		<div className="absolute left-0 right-0" style={{bottom: '6%', height: DOCK_H}}>
			<div role="status" aria-atomic="true" className="absolute bottom-full w-full truncate px-24 text-center text-3xl font-semibold text-white/95">
				{active ? items[selected]?.title : ''}
			</div>
			{/* píldora de cristal ajustada a la ventana visible (sin blur: GPU) */}
			<div
				className="absolute left-1/2 -translate-x-1/2 rounded-full"
				style={{
					width: winW + 64, height: 158, top: 9,
					background: 'rgba(12,14,20,0.52)',
					border: '1px solid rgba(255,255,255,0.06)',
					boxShadow: '0 30px 70px -40px rgba(0,0,0,0.9)'
				}}
			/>
			{/* Ventana con recorte: los tiles de fuera no se ven */}
			<div
				role="listbox" aria-label="Aplicaciones" aria-orientation="horizontal"
				className="absolute left-1/2 -translate-x-1/2 overflow-hidden"
				style={{width: winW + PAD * 2, top: 0, height: DOCK_H}}
			>
				<div
					className="absolute"
					style={{
						left: PAD, top: 20,
						transform: `translate3d(${-first * STEP}px, 0, 0)`,
						transition: `transform ${EASE}`, willChange: 'transform'
					}}
				>
					{items.slice(start, end).map((app, i) => (
						<Tile key={app.id} app={app} index={start + i} count={items.length}
							focused={active && start + i === selected} launching={app.id === launchingId} />
					))}
				</div>
			</div>
		</div>
	);
}
