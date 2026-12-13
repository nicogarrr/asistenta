import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// Son tamaños de ventana CSS, no modos de captura ni mediciones de una TV.
test('Home: 3 recomendaciones, tiempo y foco del mando caben al cambiar la pantalla', {
	skip: process.env.PA_TEST_REAL_BROWSER !== '1'
}, async (t) => {
	const {chromium} = await import('playwright');
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage({serviceWorkers: 'block', reducedMotion: 'reduce'});
	page.setDefaultTimeout(5000);
	const dist = new URL('../dist/', import.meta.url);
	const errors = [];
	page.on('pageerror', (err) => errors.push(err.message));
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		const file = new URL(url.pathname.slice(1) || 'index.html', dist);
		if (url.origin !== 'https://home.test' || !file.href.startsWith(dist.href)) return route.abort();
		return route.fulfill({path: fileURLToPath(file)});
	});
	await page.addInitScript(() => {
		localStorage.setItem('home-config-v2', JSON.stringify({
			userName: 'Prueba '.repeat(30), location: {name: 'Prueba', latitude: 0, longitude: 0},
			bgAnimated: false, oledGuard: false, showWeather: true, tmdbKey: 'demo', picksEnabled: true
		}));
		const picks = ['Lago', 'Isla', 'Costa'].map((title, index) => ({
			id: index, kind: 'movie', title, providerAppId: 'netflix', providerName: 'Netflix', backdrop: ''
		}));
		localStorage.setItem('tmdb-picks-v2', JSON.stringify({ts: Date.now(), picks}));
	});

	await page.goto('https://home.test/');
	const hero = page.getByRole('listbox', {name: 'Para ti'});
	const dock = page.getByRole('listbox', {name: 'Aplicaciones'});
	const selected = page.getByRole('option', {selected: true});
	const press = (key) => page.keyboard.press(key);
	await hero.waitFor();
	await page.evaluate(() => document.fonts.ready);
	const initial = await selected.getAttribute('aria-label');
	for (const [width, height] of [[1280, 720], [1920, 1080], [3840, 2160], [1366, 768], [1280, 800]]) {
		await page.setViewportSize({width, height});
		await page.waitForFunction(() => {
			const bounds = document.querySelector('.tv-stage').getBoundingClientRect();
			return Math.abs(bounds.width - Math.min(innerWidth, innerHeight * 16 / 9)) < 1;
		});
		const frame = await page.locator('.tv-stage').boundingBox();
		const info = await page.locator('.m3-card').boundingBox();
		const apps = await dock.boundingBox();
		const focus = await selected.boundingBox();
		const label = await page.getByRole('status').filter({hasText: initial}).boundingBox();
		assert.ok(frame.x >= -1 && frame.y >= -1 && frame.x + frame.width <= width + 1 && frame.y + frame.height <= height + 1);
		assert.ok(info.x + info.width < width && apps.y + apps.height < height);
		assert.ok(focus.width >= frame.width * 0.07); // La ficha no se queda diminuta en 4K CSS.
		assert.ok(focus.x > apps.x && focus.x + focus.width < apps.x + apps.width);
		assert.equal(await selected.evaluate((el) => getComputedStyle(el).transitionDuration), '0s');
		assert.equal(await hero.getByRole('option').count(), 3);
		for (const card of await hero.getByRole('option').all()) {
			const b = await card.boundingBox();
			assert.ok(b.x > 0 && b.y > 0 && b.x + b.width < info.x && b.y + b.height < label.y, width + '×' + height);
		}
	}
	assert.equal(await selected.getAttribute('aria-label'), initial);
	for (const [key, title] of [
		['ArrowUp', 'Lago'], ['ArrowRight', 'Isla'], ['ArrowDown', 'Costa'],
		['ArrowUp', 'Isla'], ['ArrowDown', 'Costa'], ['ArrowLeft', 'Lago']
	]) {
		await press(key);
		await hero.getByRole('option', {selected: true, name: title + ' · Netflix'}).waitFor();
		assert.ok(await selected.evaluate((el) => parseFloat(getComputedStyle(el).outlineWidth) >= 4));
	}
	await press('ArrowDown');
	assert.equal(await selected.getAttribute('aria-label'), initial);

	// El scroll de Ajustes no debe mover el escenario al enfocar la última fila.
	const settings = dock.getByRole('option', {selected: true, name: 'Ajustes'});
	for (let i = 0; i < 15 && !(await settings.count()); i++) await press('ArrowRight');
	await settings.waitFor();
	const start = await settings.boundingBox();
	await press('Enter');
	await page.getByRole('heading', {name: 'Ajustes'}).waitFor();
	for (let i = 0; i < 24; i++) await press('ArrowDown');
	const last = page.getByText('Versión', {exact: true});
	const {version} = JSON.parse(readFileSync(new URL('appinfo.json', dist), 'utf8'));
	await last.locator('..').getByText('v' + version, {exact: true}).waitFor();
	assert.ok(await last.evaluate((el) => {
		const b = el.getBoundingClientRect();
		return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === el;
	}));
	await press('Escape');
	await settings.waitFor();
	assert.deepEqual(await settings.boundingBox(), start);
	assert.deepEqual(errors, []);
});
