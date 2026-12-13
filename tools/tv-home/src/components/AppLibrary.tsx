import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import Updates from './Updates';
import {AppArt} from './Dock';
import type {AppItem} from '../lib/apps';

const COLUMNS = 4;
const PAGE = COLUMNS * 3;

/** Solo se monta la página activa al abrir. Selección por id también al volver
 * de una app: ni el orden del inventario ni el índice identifican una ficha. */
export default function AppLibrary ({items, selectedId, onSelect, onOpen, onClose}: {
	items: AppItem[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	onOpen: (app: AppItem) => void;
	onClose: () => void;
}) {
	const [mode, setMode] = useState<'grid' | 'header' | 'updates'>('grid');
	const selected = items.findIndex((app) => app.id === selectedId);
	const first = Math.floor(selected / PAGE) * PAGE;
	const current = useRef<HTMLButtonElement>(null);

	useLayoutEffect(() => { current.current?.focus({preventScroll: true}); }, [selectedId, selected, mode]);
	useEffect(() => {
		if (mode === 'updates') return;
		const onKey = (e: KeyboardEvent) => {
			const back = e.keyCode === 461 || e.key === 'GoBack' || e.key === 'Escape';
			if (!back && !['Enter', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Tab'].includes(e.key)) return;
			e.preventDefault(); e.stopPropagation();
			if (back) { if (!e.repeat) onClose(); return; }
			if (selected < 0) return;
			if (mode === 'header') {
				if (e.key === 'ArrowDown' || e.key === 'Tab') setMode('grid');
				else if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) setMode('updates');
				return;
			}
			if ((e.key === 'ArrowUp' && selected < COLUMNS) || e.key === 'Tab') {
				setMode('header');
				return;
			}
			if (e.key === 'Enter' || e.key === ' ') { if (!e.repeat) onOpen(items[selected]); return; }
			const delta = e.key === 'ArrowUp' ? -COLUMNS : e.key === 'ArrowDown' ? COLUMNS :
				e.key === 'ArrowLeft' ? -1 : 1;
			const next = selected + delta;
			if (items[next]) onSelect(items[next].id);
			else if (delta === COLUMNS && selected - (selected % COLUMNS) + COLUMNS < items.length) {
				onSelect(items[items.length - 1].id);
			}
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}, [mode, items, selected, onSelect, onOpen, onClose]);

	if (selected < 0) return null;
	if (mode === 'updates') return (
		<Updates key={selectedId} items={items} selected={selected} onSelect={onSelect} onClose={() => setMode('grid')} />
	);
	return (
		<div role="dialog" aria-modal="true" aria-labelledby="apps-title" className="absolute inset-0 z-30 flex items-center justify-center bg-black/80">
			<div className="m3-card w-[1592px] p-12" style={{backgroundColor: '#0d1220'}}>
				<div className="mb-9 flex items-baseline justify-between">
					<h2 id="apps-title" className="text-5xl font-medium text-white">Todas las apps</h2>
					<button type="button" ref={mode === 'header' ? current : null} tabIndex={mode === 'header' ? 0 : -1}
						onClick={() => setMode('updates')} onFocus={() => setMode('header')}
						className="ml-auto mr-8 min-h-[76px] rounded-full px-7 py-3 text-2xl font-medium outline-none"
						style={mode === 'header' ? {background: '#daf1ff', color: '#0e1728'} : {background: '#ffffff12', color: '#daf1ff'}}>
						<span aria-hidden="true">↑ </span>Actualizaciones
					</button>
					<span role="status" className="text-2xl text-[#9dbfff]">{first + 1}–{Math.min(first + PAGE, items.length)} de {items.length}</span>
				</div>
				<div role="group" aria-label="Apps visibles" className="grid grid-cols-4 gap-5" style={{minHeight: Math.min(3, Math.ceil(items.length / COLUMNS)) * 164 - 20}}>
					{items.slice(first, first + PAGE).map((app) => {
						const focused = mode === 'grid' && app.id === selectedId;
						return (
							<button key={app.id} type="button" ref={focused ? current : null} tabIndex={focused ? 0 : -1}
								onClick={() => { onSelect(app.id); onOpen(app); }} onFocus={() => { setMode('grid'); onSelect(app.id); }}
								className="flex h-36 items-center gap-5 rounded-3xl px-6 text-left text-2xl font-medium outline-none"
								style={focused ? {background: '#daf1ff', color: '#0e1728'} : {background: '#ffffff10', color: '#e4e9f4'}}>
								<span aria-hidden="true" className="h-20 w-20 shrink-0 overflow-hidden rounded-2xl">
									<AppArt app={app} />
								</span>
								<span className="line-clamp-2 break-words">{app.title}</span>
							</button>
						);
					})}
				</div>
				<p className="mt-8 text-2xl text-white/75">Flechas para elegir · OK para abrir · Atrás para volver</p>
			</div>
		</div>
	);
}
