import {memo} from 'react';
import {useConfig} from '../lib/config';
import {useGreeting} from '../lib/useGreeting';
import type {Pick} from '../service/tmdb';

// Sección "Para ti" estilo free-my-tv: un póster grande (backdrop) + dos
// pequeños al lado. Foco con borde de acento; OK lanza la app del proveedor
// (lo gestiona App). Sin clave TMDB la sección no se renderiza (la decide el padre).
const ACCENT = '#7ca8ff';

const Card = memo(function Card ({pick, big, focused, launching}: {pick: Pick; big: boolean; focused: boolean; launching: boolean}) {
	return (
		<div
			role="option" aria-selected={focused} aria-label={`${pick.title} · ${pick.providerName}`}
			className="tv-focus relative shrink-0 overflow-hidden rounded-[28px]"
			style={{
				// Dos fichas + su separación suman el alto de la principal.
				width: big ? 872 : 418,
				height: big ? 490 : 235,
				background: 'rgba(255,255,255,0.05)',
				border: `2px solid ${focused ? ACCENT : 'rgba(255,255,255,0.10)'}`,
				transform: focused ? 'scale(1.015)' : 'scale(1)',
				transition: 'transform 140ms var(--m3-ease-emphasized), border-color var(--m3-dur-short) var(--m3-ease-standard)',
				boxShadow: focused ? `0 0 28px -6px ${ACCENT}90, 0 22px 48px -24px rgba(0,0,0,0.9)` : '0 18px 40px -24px rgba(0,0,0,0.8)',
				animation: launching ? 'launch-pulse 0.55s var(--m3-ease-emphasized)' : 'none'
			}}
		>
			{pick.backdrop && (
				<img src={pick.backdrop} alt="" draggable={false} loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
			)}
			<div
				className="absolute inset-0"
				style={{background: 'linear-gradient(to top, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0.22) 50%, transparent 100%)'}}
			/>
			<div className="absolute bottom-0 left-0 right-0 px-6 pb-5">
				<div className={`truncate font-semibold text-white ${big ? 'text-4xl' : 'text-2xl'}`}>{pick.title}</div>
				<div className={`mt-1 truncate font-normal text-white/80 ${big ? 'text-2xl' : 'text-xl'}`}>{pick.providerName}</div>
			</div>
		</div>
	);
});

export default function Hero ({picks, selected, active, launchingKey}: {picks: Pick[]; selected: number; active: boolean; launchingKey: string | null}) {
	const {userName} = useConfig();
	const {greeting} = useGreeting(userName);
	const shown = picks.slice(0, 3);
	if (!shown.length) return null;

	return (
		<div className="absolute left-[5%] top-[6%]">
			<div className="max-w-[1314px] truncate text-2xl text-white/75">{greeting}</div>
			<h1 className="mt-2 text-5xl font-medium tracking-tight text-white">Para ti</h1>
			<div role="listbox" aria-label="Para ti" className="mt-8 flex items-start gap-6">
				<Card pick={shown[0]} big focused={active && selected === 0} launching={launchingKey === `${shown[0].kind}-${shown[0].id}`} />
				<div className="flex flex-col gap-5">
					{shown.slice(1).map((p, i) => (
						<Card key={`${p.kind}-${p.id}`} pick={p} big={false} focused={active && selected === i + 1} launching={launchingKey === `${p.kind}-${p.id}`} />
					))}
				</div>
			</div>
		</div>
	);
}
