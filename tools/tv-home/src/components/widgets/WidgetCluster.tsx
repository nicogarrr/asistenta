import {useEffect, useMemo, useState} from 'react';
import Clock from './Clock';
import {cachedReadingFor, forecastCacheKey, forecastRetryDelayMs, writeForecastCache, staleLabel, FORECAST_FRESH_MS, FORECAST_SHOWN_MS,
	fetchForecast} from '../../service/weather';
import {useConfig} from '../../lib/config';

function DateLine () {
	const [d, setD] = useState(() => new Date());
	useEffect(() => {
		const id = setInterval(() => setD(new Date()), 60_000);
		return () => clearInterval(id);
	}, []);
	const weekday = d.toLocaleDateString('es-ES', {weekday: 'long'});
	const rest = d.toLocaleDateString('es-ES', {month: 'long', day: 'numeric'});
	return (
		<div className="text-right">
			<div className="text-[26px] font-medium leading-tight tracking-tight text-white/92">{weekday}</div>
			<div className="text-xl font-normal text-white/75">{rest}</div>
		</div>
	);
}

function hourLabel (h: number, clock24: boolean): string {
	if (clock24) return String(h).padStart(2, '0');
	const h12 = ((h + 11) % 12) + 1;
	return `${h12}${h < 12 ? 'am' : 'pm'}`;
}

// Current conditions + next-5-hours strip + 3-day outlook, one Open-Meteo call.
// First paint comes from the saved copy (never waits for the network); the
// fetch refreshes it in the background. On failure the saved reading stays on
// screen and the retry backs off 2 → 10 → 30 min (pattern from Hearth, MIT).
function WeatherBlock () {
	const {tempUnit, clock24, location} = useConfig();
	const loc = useMemo(() => ({...location, temperatureUnit: tempUnit}), [location, tempUnit]);
	const saved = useMemo(() => {
		try { return cachedReadingFor(localStorage, loc, Date.now()); } catch { return null; }
	}, [loc]);
	const [reading, setReading] = useState(saved);
	const [err, setErr] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const tick = () => setNow(Date.now());
		const id = window.setInterval(tick, 60_000);
		document.addEventListener('visibilitychange', tick);
		return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', tick); };
	}, []);
	useEffect(() => {
		let alive = true;
		let timer = 0;
		let deadline = 0;
		let pending: AbortController | undefined;
		let fails = 0;
		const load = async () => {
			const controller = new AbortController();
			pending = controller;
			deadline = window.setTimeout(() => controller.abort(), 10_000);
			try {
				const forecast = await fetchForecast(loc, controller.signal);
				if (!alive) return;
				const at = Date.now();
				fails = 0;
				setReading({forecast, at});
				setNow(at);
				setErr(false);
				try { writeForecastCache(localStorage, forecastCacheKey(loc), forecast, at); } catch { /* sin caché */ }
				timer = window.setTimeout(load, FORECAST_FRESH_MS);
			} catch {
				if (!alive) return;
				setErr(true);
				setNow(Date.now());
				timer = window.setTimeout(load, forecastRetryDelayMs(++fails));
			} finally {
				window.clearTimeout(deadline);
			}
		};
		// Volver al Home no debe volver a pedir una lectura de hace segundos.
		const wait = saved ? saved.at + FORECAST_FRESH_MS - Date.now() : 0;
		if (wait > 0) timer = window.setTimeout(load, wait);
		else void load();
		return () => {
			alive = false;
			window.clearTimeout(timer);
			window.clearTimeout(deadline);
			pending?.abort();
		};
	}, [loc, saved]);

	// El reloj del widget también caduca el dato si hay una petición pendiente.
	if (!reading || now < reading.at || now - reading.at > FORECAST_SHOWN_MS) {
		return <div role="status" className="text-right text-xl font-normal text-white/80">
			{err || reading ? 'Tiempo no disponible' : 'Consultando el tiempo…'}
		</div>;
	}
	const {forecast: fc, at} = reading;
	const stale = staleLabel(at, now);
	return (
		<div className="flex w-full flex-col items-end gap-3">
			{/* now */}
			<div className="flex items-center justify-end gap-3">
				<span className="text-[32px] leading-none opacity-95">{fc.now.glyph}</span>
				<div className="text-right leading-tight">
					<div className="text-[32px] font-semibold text-white/95">{fc.now.temp}{fc.now.unit}</div>
					<div className="text-xl font-normal text-white/80">{fc.now.label}</div>
					{stale && <div className="text-lg font-medium text-amber-200">{stale}</div>}
				</div>
			</div>

			{/* next 5 hours: con una copia vieja serian horas pasadas presentadas como futuras, no se muestran */}
			{!stale && fc.hours.length > 0 && <div className="flex w-full justify-between">
				{fc.hours.map((h, i) => (
					<div key={i} className="flex w-14 flex-col items-center gap-0.5">
						<span className="text-base font-medium text-white/75">{hourLabel(h.hour, clock24)}</span>
						<span className="text-2xl leading-tight opacity-95">{h.glyph}</span>
						<span className="text-lg font-medium text-white/95">{h.temp}°</span>
					</div>
				))}
			</div>}

			{fc.days.length > 0 && <div className="m3-divider" />}

			{/* 3-day outlook — columns, not rows, to keep the card short */}
			{fc.days.length > 0 && <div className="flex w-full justify-between px-1">
				{fc.days.map((d) => (
					<div key={d.label} className="flex flex-col items-center gap-0.5">
						<span className="text-lg font-medium text-white/75">{d.label}</span>
						<span className="text-2xl leading-tight opacity-95">{d.glyph}</span>
						<span className="text-lg font-medium tabular-nums">
							<span className="text-white/85">{d.hi}°</span>
							<span className="text-white/70">/{d.lo}°</span>
						</span>
					</div>
				))}
			</div>}
		</div>
	);
}

// Top-right Material 3 elevated card: clock · date · weather+forecast, softly
// separated. No backdrop-blur — it re-rasterizes over the moving background each
// frame and tanks the TV GPU; the .m3-card tonal gradient fakes the surface for free.
export default function WidgetCluster () {
	const {showWeather, location, tempUnit} = useConfig();
	// La identidad del estado incluye ciudad y unidad, no solo la caché en disco.
	const key = forecastCacheKey({...location, temperatureUnit: tempUnit});
	return (
		<div className="m3-card flex w-[374px] flex-col items-end gap-3 px-6 py-6">
			<Clock compact />
			<div className="m3-divider" />
			<DateLine />
			{showWeather && <div className="m3-divider" />}
			{showWeather && <div className="w-full truncate text-right text-xl font-medium text-white/80">{location.name}</div>}
			{showWeather && <WeatherBlock key={key} />}
		</div>
	);
}
