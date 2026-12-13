import {useEffect, useLayoutEffect, useRef, useState} from 'react';

// El Home de LG solo se abre tras elegir expresamente Salir y confirmar.
// En reposo se desmonta este panel: al volver se vuelve a ofrecer Quedarse.
export const LG_HOME_APP_ID = 'com.webos.app.home';

export default function ExitPrompt ({onStay, onLeave}: {onStay: () => void; onLeave: () => void}) {
	const [sel, setSel] = useState(0);
	const selected = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => { selected.current?.focus({preventScroll: true}); }, [sel]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const back = e.keyCode === 461 || e.key === 'Escape' || e.key === 'GoBack';
			if (!back && !['ArrowLeft', 'ArrowRight', 'Tab', 'Enter', ' '].includes(e.key)) return;
			e.preventDefault();
			e.stopPropagation();
			if (e.repeat) return;
			if (back) onStay();
			else if (e.key === 'ArrowLeft') setSel(0);
			else if (e.key === 'ArrowRight') setSel(1);
			else if (e.key === 'Tab') setSel((s) => 1 - s);
			else selected.current?.click();
		};
		window.addEventListener('keydown', onKey, true);
		return () => window.removeEventListener('keydown', onKey, true);
	}, [onStay]);

	return (
		<div role="dialog" aria-modal="true" aria-labelledby="exit-title"
			className="absolute inset-0 z-50 flex items-end justify-center bg-black/70"
			style={{paddingBottom: 'calc(var(--tv-height) * 0.12)', animation: 'rise-in 0.15s ease both'}}>
			<div className="m3-card flex flex-col items-center gap-8 px-12 py-9" style={{backgroundColor: '#0d1220'}}>
				<h2 id="exit-title" className="text-3xl font-medium text-white">¿Salir al Home de LG?</h2>
				<div className="flex gap-5">
					{['Quedarse', 'Salir'].map((label, i) => (
						<button key={label} type="button" ref={sel === i ? selected : null} tabIndex={sel === i ? 0 : -1}
							onFocus={() => setSel(i)} onClick={i === 0 ? onStay : onLeave}
							className="min-w-[220px] rounded-2xl px-8 py-4 text-2xl font-semibold outline-none"
							style={sel === i ? {background: '#daf1ff', color: '#0e1728'} : {background: '#ffffff18', color: '#e4e9f4'}}>
							{label}
						</button>
					))}
				</div>
			</div>
		</div>
	);
}
