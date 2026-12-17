import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

// Recorrido por el build de la aplicación: sin peticiones reales ni ubicaciones personales.
test('al cambiar ciudad o unidad sin red no sobrevive la lectura anterior', {
	skip: process.env.PA_TEST_REAL_BROWSER !== '1'
}, async (t) => {
	const {chromium} = await import('playwright');
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage({serviceWorkers: 'block', reducedMotion: 'reduce'});
	page.setDefaultTimeout(5000);
	const dist = new URL('../dist/', import.meta.url);
	const requests = [];
	const stalled = Promise.withResolvers();
	t.after(() => stalled.resolve());
	await page.clock.install();
	const errors = [];
	page.on('pageerror', (err) => errors.push(err.message));
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		if (url.origin === 'https://geocoding-api.open-meteo.com') {
			return route.fulfill({json: {results: [{name: 'Dos', latitude: 2, longitude: 3}]}});
		}
		if (url.origin === 'https://api.open-meteo.com') {
			const unit = url.searchParams.get('temperature_unit');
			const lat = url.searchParams.get('latitude');
			requests.push([unit, lat]);
			if (unit === 'fahrenheit') return stalled.promise; // Ningún byte: también debe terminar.
			if (lat === '2') return route.fulfill({status: 503, body: 'Sin conexión'});
			return route.fulfill({json: {current: {temperature_2m: 20, weather_code: 2, time: '2026-04-04T14:00'}}});
		}
		const file = new URL(url.pathname.slice(1) || 'index.html', dist);
		if (url.origin !== 'https://home.test' || !file.href.startsWith(dist.href)) return route.abort();
		return route.fulfill({path: fileURLToPath(file)});
	});
	await page.addInitScript(() => {
		localStorage.setItem('home-config-v2', JSON.stringify({
			userName: 'Prueba', location: {name: 'Uno', latitude: 0, longitude: 0},
			bgAnimated: false, oledGuard: false, showWeather: true, picksEnabled: false
		}));
	});

	const key = (k) => page.keyboard.press(k);
	const settings = async () => {
		const sel = page.getByRole('option', {name: 'Ajustes', selected: true});
		for (let i = 0; i < 15 && !(await sel.count()); i++) await key('ArrowRight');
		await sel.waitFor();
		await key('Enter');
		await page.getByRole('heading', {name: 'Ajustes'}).waitFor();
	};
	const original = page.getByText('20°C', {exact: true});
	const unavailable = page.getByText('Tiempo no disponible');
	await page.goto('https://home.test/');
	await original.waitFor();
	await settings();
	await key('ArrowDown');
	const started = page.waitForRequest((req) => req.url().includes('temperature_unit=fahrenheit'));
	await key('ArrowRight');
	await started;
	await key('Escape');
	await page.getByText('Consultando el tiempo…').waitFor();
	assert.equal(await original.count(), 0);
	await page.clock.fastForward(10_001);
	await unavailable.waitFor();
	stalled.resolve();
	assert.equal(await original.count(), 0);

	// Al volver a °C sí hay una lectura fresca de la misma ciudad.
	await settings();
	await key('ArrowDown');
	await key('ArrowLeft');
	await original.waitFor();
	await key('ArrowDown');
	await key('ArrowDown');
	await key('Enter');
	await page.locator('input').fill('Dos');
	await page.getByText('Dos', {exact: true}).waitFor();
	await key('ArrowDown');
	await key('Enter');
	await page.getByRole('heading', {name: 'Ajustes'}).waitFor();
	await key('Escape');
	await unavailable.waitFor();
	await page.getByText('Dos', {exact: true}).waitFor();
	assert.equal(await original.count(), 0);
	assert.deepEqual(requests, [['celsius', '0'], ['fahrenheit', '0'], ['celsius', '2']]);
	assert.deepEqual(errors, []);
});
