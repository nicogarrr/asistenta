import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {CUSTOM} from '../service/glasshouse';
import {HOMEBREW_ID, NUVIO_ID, type AppItem} from '../lib/apps';
import {checkInstalled, checkPublished, compareVersions, LG_STORE_ID, NUVIO_CATALOG, openUpdater,
	routeFor, sourceFor, versionOf, type Destination} from '../service/updates';

interface Result {local?: string; published?: string}
interface Action {label: string; run: () => void}

const ACTIVE = {background: '#daf1ff', color: '#0e1728'};
const REST = {background: '#ffffff10', color: '#e4e9f4'};

function comparison (result: Result | null, online: boolean) {
	if (!result) return 'Actualización no comprobada';
	if (online && !result.published) return 'No se pudo verificar la publicación. Comprueba la red y el certificado o inténtalo más tarde.';
	if (!result.local) return 'Versión instalada desconocida. Compruébala en la ficha.';
	switch (compareVersions(result.local, result.published)) {
		case -1: return 'Hay una versión más reciente';
		case 0: return 'Al día según la publicación consultada';
		case 1: return 'Instalada posterior a la publicada. No bajes de versión.';
		default: return 'Actualización no comprobada';
	}
}

// Se remonta al elegir otra app. Ninguna consulta externa por montar el panel,
// cambiar el foco o volver desde el actualizador.
export default function Updates ({items, selected, onSelect, onClose}: {
	items: AppItem[];
	selected: number;
	onSelect: (id: string) => void;
	onClose: () => void;
}) {
	const app = items[selected];
	const first = Math.max(0, Math.min(selected - 3, items.length - 7));
	const [index, setIndex] = useState(-1); // -1: lista. El resto, botones de la ficha.
	const [result, setResult] = useState<Result | null>(null);
	const [busy, setBusy] = useState<'checking' | 'opening' | null>(null);
	const [confirm, setConfirm] = useState(false);
	const [notice, setNotice] = useState('');
	const current = useRef<HTMLButtonElement>(null);
	const pending = useRef<AbortController | null>(null);
	const local = result?.local ?? versionOf(app.version);
	const published = result?.published;
	const online = !!sourceFor(app.id);
	const route = routeFor(app.id, items, local);
	const nuvio = app.id === NUVIO_ID && route.target === HOMEBREW_ID;
	const canPrepare = !CUSTOM && nuvio && !!published && (!local || compareVersions(local, published) === -1);

	const cancel = () => {
		pending.current?.abort();
		pending.current = null;
		setBusy(null);
		setConfirm(false);
		setNotice('');
		setIndex(0);
	};
	useEffect(() => {
		// El inventario se reemplaza al volver. No heredar una comparación vieja
		// ni una confirmación si se ha retirado Homebrew o actualizado la app.
		setResult(null);
		setBusy(null);
		setConfirm(false);
		setIndex(-1);
		setNotice('');
		return () => { pending.current?.abort(); pending.current = null; };
	}, [items]);
	const check = async () => {
		if (pending.current) return;
		const request = new AbortController();
		pending.current = request;
		setBusy('checking');
		setIndex(0);
		setNotice('');
		setResult(null);
		const timer = window.setTimeout(() => request.abort(), 8000);
		try {
			const [installed, release] = await Promise.all([
				checkInstalled(app).catch(() => undefined),
				checkPublished(app.id, request.signal).catch(() => undefined)
			]);
			if (pending.current !== request) return;
			setResult({local: installed, published: release});
			setBusy(null);
			pending.current = null;
		} finally { window.clearTimeout(timer); }
	};
	const open = async (target: Destination) => {
		if (pending.current) return;
		const request = new AbortController();
		pending.current = request;
		setConfirm(false);
		setBusy('opening');
		setIndex(0);
		try {
			await openUpdater(target, items, app, local, published);
			if (pending.current === request) setNotice('Apertura solicitada. Comprueba la versión al volver.');
		} catch {
			if (pending.current === request) setNotice('No se confirmó la apertura. Comprueba la tele antes de repetir.');
		} finally {
			if (pending.current === request) { pending.current = null; setBusy(null); }
		}
	};

	const actions: Action[] = [];
	if (confirm) {
		actions.push({label: 'No añadir', run: cancel}, {label: 'Abrir diálogo en Homebrew', run: () => void open('catalog')});
	} else if (busy === 'checking') {
		actions.push({label: 'Cancelar consulta', run: cancel});
	} else if (!busy) {
		if (online || (!CUSTOM && !local)) actions.push({label: online ? 'Comprobar en GitHub' : 'Consultar versión en la TV', run: () => void check()});
		if (route.inApp) actions.push({label: 'Abrir Nuvio TV', run: () => void open('nuvio')});
		if (route.target === HOMEBREW_ID) actions.push({label: 'Abrir Homebrew', run: () => void open('homebrew')});
		if (route.target === LG_STORE_ID) actions.push({label: 'Abrir LG Content Store', run: () => void open('store')});
		if (canPrepare) actions.push({label: 'Preparar catálogo de Nuvio', run: () => { setIndex(0); setConfirm(true); }});
	}
	if (!confirm && busy !== 'checking') actions.push({label: 'Volver', run: onClose});

	const focused = Math.min(index, actions.length - 1);
	useLayoutEffect(() => { current.current?.focus({preventScroll: true}); }, [focused, selected, busy, confirm, actions.length]);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const back = e.keyCode === 461 || e.key === 'Escape' || e.key === 'GoBack';
			if (!back && !['Enter', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Tab'].includes(e.key)) return;
			e.preventDefault(); e.stopPropagation();
			if (back) {
				if (e.repeat) return;
				if (confirm || busy === 'checking') cancel();
				else if (focused >= 0 && !busy) setIndex(-1);
				else onClose();
				return;
			}
			if (e.key === 'Enter' || e.key === ' ') { if (!e.repeat) current.current?.click(); return; }
			const delta = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) ? -1 : 1;
			if (focused < 0) {
				if (e.key === 'ArrowRight' || e.key === 'Tab') setIndex(0);
				else if (e.key !== 'ArrowLeft' && items[selected + delta]) onSelect(items[selected + delta].id);
			} else if (e.key === 'ArrowLeft') {
				if (confirm) setIndex(0);
				else if (!busy) setIndex(-1);
			} else if (e.key !== 'ArrowRight' || confirm) {
				setIndex(Math.max(0, Math.min(actions.length - 1, focused + delta)));
			}
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}, [selected, items, onSelect, onClose, busy, confirm, focused, actions.length]);

	const buttons = actions.map(({label, run}, i) => (
		<button key={label} type="button" ref={i === focused ? current : null} tabIndex={i === focused ? 0 : -1}
			onFocus={() => setIndex(i)} onClick={run} className="min-h-[76px] rounded-2xl px-6 py-3 text-left text-2xl font-medium outline-none"
			style={focused === i ? ACTIVE : REST}>{label}</button>
	));
	return (
		<div role="dialog" aria-modal="true" aria-labelledby="updates-title" className="absolute inset-0 z-30 flex items-center justify-center bg-black/80">
			<div className="m3-card w-[1592px] p-12 text-white" style={{backgroundColor: '#0d1220'}}>
				<h2 id="updates-title" className="mb-7 text-5xl font-medium">Actualizaciones</h2>
				{confirm ? (
					<div role="alertdialog" aria-modal="true" aria-labelledby="catalog-title" aria-describedby="catalog-info" className="rounded-3xl bg-white/5 p-9">
						<h3 id="catalog-title" className="text-4xl">¿Preparar el catálogo oficial de Nuvio?</h3>
						<p id="catalog-info" className="my-6 text-2xl text-white/85">Homebrew mostrará la dirección para que la revises. Solo se añade si confirmas allí. Después, busca Nuvio TV y elige «Update» si aparece. No desinstales la app.</p>
						<p className="mb-8 break-all text-2xl text-[#9dbfff]">{NUVIO_CATALOG}</p>
						<div className="flex gap-4">{buttons}</div>
					</div>
				) : (
					<div className="flex gap-10">
						<div className="w-[510px] shrink-0">
							<div className="mb-4 text-2xl text-[#9dbfff]">En esta TV · {selected + 1} de {items.length}</div>
							<div role="listbox" aria-label="Apps instaladas" className="flex flex-col gap-3">
								{items.slice(first, first + 7).map((item, i) => {
									const active = item.id === app.id;
									const focus = active && focused < 0;
									return (
										<button type="button" role="option" key={item.id} aria-selected={active} aria-posinset={first + i + 1}
											aria-setsize={items.length} tabIndex={focus ? 0 : -1} disabled={!!busy}
											ref={focus ? current : null} onClick={() => active ? setIndex(0) : onSelect(item.id)}
											className="min-h-[76px] truncate rounded-2xl px-6 py-5 text-left text-2xl font-medium outline-none"
											style={focus ? ACTIVE : active ? {background: '#284568', color: 'white'} : REST}>
											{item.title}
										</button>
									);
								})}
							</div>
						</div>
						<div className="min-w-0 flex-1 rounded-3xl bg-white/5 p-8">
							<h3 className="truncate text-4xl font-semibold leading-tight">{app.title}</h3>
							<p className="mt-4 text-2xl">Instalada: {local ?? (CUSTOM ? 'no indicada por Glasshouse' : 'desconocida')}{published && ' · Publicada: ' + published}</p>
							<p className="my-3 text-2xl text-[#9dbfff]" role="status">
								{busy === 'checking' ? 'Consultando versión…' : busy ? 'Abriendo…' : notice || comparison(result, online)}
							</p>
							<p className="text-2xl font-medium">{route.channel}</p>
							<p className="mt-2 text-[21px] leading-7 text-white/85">{route.help}</p>
							{nuvio && <p className="mt-2 text-[21px] leading-7 text-white/85">Homebrew → Nuvio TV → Update.{CUSTOM
								? ' Glasshouse no puede añadir el catálogo. Si no aparece la ficha, usa Nuvio WebTV Installer.'
								: !result && ' Si falta la ficha, comprueba la publicación y prepara el catálogo.'}</p>}
							<div className="mt-6 flex flex-col gap-2">{buttons}</div>
						</div>
					</div>
				)}
				<p className="mt-6 text-2xl text-white/75">{confirm ? '← → Elegir · OK Confirmar · Atrás Cancelar' : '↑↓ Elegir · → Ver opciones · ← Apps · Atrás Volver'}</p>
			</div>
		</div>
	);
}
