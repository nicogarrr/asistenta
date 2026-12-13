import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

// Navegación con el mando sobre el build. Todas las ciudades y respuestas son ficticias.
test('Ajustes: OK no guarda la sugerencia de una consulta anterior', {
	skip: process.env.PA_TEST_REAL_BROWSER !== '1'
}, async (t) => {
	const {chromium} = await import('playwright');
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage({serviceWorkers: 'block', reducedMotion: 'reduce', viewport: {width: 1280, height: 720}});
	page.setDefaultTimeout(5000);
	const dist = new URL('../dist/', import.meta.url);
	const errors = [];
	page.on('pageerror', (err) => errors.push(err.message));
	let attempts = 0;
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		if (url.origin === 'https://geocoding-api.open-meteo.com') {
			const name = url.searchParams.get('name');
			if (name === 'Vacío') return route.fulfill({json: {}});
			if (name === 'Dos' && ++attempts === 1) return route.fulfill({status: 503, body: 'Sin conexión'});
			return route.fulfill({json: {results: [
				{name: 'Dato incompleto', latitude: null, longitude: 2},
				{name: name + ' ciudad', latitude: 1, longitude: 2}
			]}});
		}
		const file = new URL(url.pathname.slice(1) || 'index.html', dist);
		if (url.origin !== 'https://home.test' || !file.href.startsWith(dist.href)) return route.abort();
		return route.fulfill({path: fileURLToPath(file)});
	});
	await page.addInitScript(() => {
		localStorage.setItem('home-config-v2', JSON.stringify({
			userName: 'Prueba', location: {name: 'Inicial', latitude: 0, longitude: 0},
			bgAnimated: false, oledGuard: false, showWeather: false, picksEnabled: false
		}));
	});

	const key = (k) => page.keyboard.press(k);
	const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('home-config-v2')).location.name);
	await page.goto('https://home.test/');
	const settings = page.getByRole('option', {name: 'Ajustes', selected: true});
	await page.getByRole('listbox').waitFor();
	for (let i = 0; i < 15 && !(await settings.count()); i++) await key('ArrowRight');
	await settings.waitFor();
	await key('Enter');
	for (let i = 0; i < 3; i++) await key('ArrowDown');
	await key('Enter');
	const input = page.getByRole('textbox');
	await input.fill('Uno');
	await page.getByText('Uno ciudad', {exact: true}).waitFor();
	assert.equal(await page.getByText('Dato incompleto').count(), 0);

	// El resultado antiguo desaparece incluso antes de la segunda petición.
	await input.fill('Vacío');
	await key('Enter');
	await key('Enter');
	assert.equal(await saved(), 'Inicial');
	await page.getByText('Sin resultados', {exact: true}).waitFor();
	await input.fill('Dos');
	await page.getByText(/Pulsa OK para reintentar/).waitFor();
	assert.equal(await saved(), 'Inicial');
	await key('Enter');
	await page.getByText('Dos ciudad', {exact: true}).waitFor();
	await key('ArrowDown');
	await key('Enter');
	await page.getByRole('heading', {name: 'Ajustes'}).waitFor();
	assert.equal(await saved(), 'Dos ciudad');
	assert.equal(attempts, 2);
	assert.deepEqual(errors, []);
});
