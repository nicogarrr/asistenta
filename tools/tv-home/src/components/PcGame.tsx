import {useEffect, useRef, useState} from 'react';
import {installedClients, openClient, type GameClient} from '../service/pc-game';
import {isWebOS} from '../service/luna';

// La guía no toca ajustes del cliente ni se conecta al PC. Se abre desde una
// única ficha del dock, incluso sin conexión o si falla el inventario de webOS.
export default function PcGame ({onClose}: {onClose: () => void}) {
	const [clients, setClients] = useState<GameClient[]>([]);
	const [attempt, setAttempt] = useState(0);
	const [loading, setLoading] = useState(true);
	const [notice, setNotice] = useState('');
	const [selected, setSelected] = useState(0);
	const [opening, setOpening] = useState(false);
	const buttons = useRef<(HTMLButtonElement | null)[]>([]);
	const busy = useRef(false);
	const mounted = useRef(false);

	useEffect(() => {
		mounted.current = true;
		return () => { mounted.current = false; };
	}, []);

	useEffect(() => {
		let live = true;
		if (!isWebOS()) {
			setNotice('La guía está disponible aquí. Para abrir las apps necesitas webOS.');
			setLoading(false);
			return;
		}
		installedClients().then((found) => {
			if (!live) return;
			setClients(found);
			setNotice(found.length ? 'Elige el cliente que quieres abrir.' : 'Moonlight TV y Aurora no aparecen en la lista de apps de esta tele.');
			setLoading(false);
		}).catch(() => {
			if (!live) return;
			setNotice('No se pudo consultar la lista de apps. Comprueba los permisos del Home o vuelve a intentarlo.');
			setLoading(false);
		});
		return () => { live = false; };
	}, [attempt]);

	const launch = async (index: number) => {
		if (busy.current) return;
		busy.current = true;
		setOpening(true);
		setNotice(`Abriendo ${clients[index].name}…`);
		try {
			await openClient(clients, index);
			if (mounted.current) onClose();
		} catch {
			if (!mounted.current) return;
			busy.current = false;
			setOpening(false);
			setNotice(`No se confirmó la apertura de ${clients[index].name}. Comprueba la tele antes de repetir.`);
		}
	};
	const refresh = () => {
		setLoading(true);
		setClients([]);
		setSelected(0);
		setAttempt((n) => n + 1);
	};
	const actions = clients.map(({name}, i) => ({label: `Abrir ${name}`, run: () => { void launch(i); }}));
	if (isWebOS()) actions.push({label: 'Comprobar aplicaciones', run: refresh});
	actions.push({label: 'Volver', run: onClose});
	const disabled = loading || opening;

	useEffect(() => {
		if (!disabled) buttons.current[selected]?.focus();
	}, [selected, disabled]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const back = e.keyCode === 461 || e.key === 'GoBack' || e.key === 'Escape';
			if (!back && !['ArrowUp', 'ArrowDown', 'Tab', 'Enter'].includes(e.key)) return;
			e.preventDefault(); e.stopPropagation();
			if (back) { if (!e.repeat) onClose(); return; }
			if (disabled) return;
			if (e.key === 'Enter') { if (!e.repeat) buttons.current[selected]?.click(); return; }
			const delta = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) ? -1 : 1;
			setSelected((s) => (s + delta + actions.length) % actions.length);
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}, [actions.length, disabled, selected, onClose]);

	return (
		<div role="dialog" aria-modal="true" aria-labelledby="pc-title" className="absolute inset-0 z-30 flex items-center justify-center bg-black/80">
			<div className="m3-card flex items-stretch gap-12 p-12" style={{width: 'min(1120px, 94vw)', backgroundColor: '#0d1220'}}>
				<div className="flex flex-1 flex-col">
					<h2 id="pc-title" className="text-4xl font-medium text-white">Jugar en PC</h2>
					<p className="mt-4 mb-5 min-h-20 text-xl text-white/75" role="status">
						{loading ? 'Buscando clientes en esta tele…' : notice}
					</p>
					{!loading && actions.map(({label, run}, i) => (
						<button key={label} type="button" disabled={opening} ref={(el) => { buttons.current[i] = el; }}
							tabIndex={i === selected ? 0 : -1} onFocus={() => setSelected(i)} onClick={run}
							className="mb-3 rounded-2xl px-6 py-4 text-left text-xl font-medium outline-none"
							style={selected === i ? {background: '#daf1ff', color: '#0e1728'} : {background: '#ffffff10', color: '#e4e9f4'}}>
							{label}
						</button>
					))}
					<div className="mt-auto pt-3 text-lg text-white/65">↑↓ Elegir · OK Confirmar · Atrás Volver</div>
				</div>
				<div className="flex-1 rounded-3xl p-8" style={{background: 'linear-gradient(145deg, #243452, #191c2f)'}}>
					<h3 className="text-2xl font-semibold text-white">Prueba de fluidez</h3>
					<p className="mt-4 text-xl text-white/85">1080p · 60 FPS · HEVC</p>
					<p className="mt-2 text-lg text-white/75">¿Hay tirones? Prueba a bajar solo la tasa de bits. Ajústala después de la resolución y los FPS.</p>
					<ol aria-label="Pasadas de la prueba" className="my-6 flex items-center justify-between gap-2">
						{['A', 'B', 'A'].map((step, i) => (
							<li key={i} className="flex-1 rounded-2xl bg-black/25 px-2 py-4 text-center">
								<div className="text-base text-white/70">{i + 1} · {step}</div>
								<div className="text-2xl font-semibold text-white">{step === 'A' ? 16 : 12} <span className="text-base">Mb/s</span></div>
							</li>
						))}
					</ol>
					<p className="text-lg text-white/85">Reconecta entre pasadas. Repite la misma escena 60 s en el mismo cliente. Compara los tirones y la respuesta del mando.</p>
					<p className="mt-5 text-base text-white/65">Guía manual. El Home no cambia ajustes ni mide la latencia.</p>
				</div>
			</div>
		</div>
	);
}
