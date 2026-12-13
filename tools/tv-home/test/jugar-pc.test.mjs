import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

// Requiere el build local y Playwright del repo. Ninguna petición sale del navegador.
test('mando → Jugar en PC: inventario lento, reintento y apertura de un único cliente', {
	skip: process.env.PA_TEST_REAL_BROWSER !== '1'
}, async (t) => {
	const {chromium} = await import('playwright');
	const browser = await chromium.launch({headless: true});
	t.after(() => browser.close());
	const page = await browser.newPage({viewport: {width: 1920, height: 1080}, serviceWorkers: 'block'});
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
		localStorage.setItem('home-config-v2', JSON.stringify({userName: 'Prueba', showWeather: false, bgAnimated: false}));
		window.launched = [];
		window.inventory = {launchPoints: [
			{id: 'com.aurora.gamestream', title: 'Aurora'},
			{id: 'com.limelight.webos', title: 'Moonlight'},
			{id: 'com.limelight.webos', title: 'Otro acceso'}
		]};
		window.PalmServiceBridge = class {
			call (uri, params) {
				let reply = {returnValue: true};
				if (uri.endsWith('/listLaunchPoints')) {
					if (window.hold) {
						window.finish = () => this.onservicecallback(JSON.stringify(window.inventory));
						return;
					}
					reply = window.inventory;
				}
				if (uri.endsWith('/launch')) {
					window.launched.push(JSON.parse(params).id);
					reply.returnValue = !window.deny;
				}
				queueMicrotask(() => this.onservicecallback(JSON.stringify(reply)));
			}
			cancel () {}
		};
	});

	const key = (k) => page.keyboard.press(k);
	const dialog = page.getByRole('dialog');
	const launches = () => page.evaluate(() => window.launched);
	await page.goto('https://home.test/');
	await page.getByRole('listbox').waitFor();
	// El inventario puede cambiar el número de fichas antes de Jugar en PC.
	const game = page.getByRole('option', {name: 'Jugar en PC', selected: true});
	for (let i = 0; i < 10 && !(await game.count()); i++) await key('ArrowRight');
	await game.waitFor();
	assert.equal(await page.getByRole('option', {name: /Aurora|Moonlight/}).count(), 0);

	// OK no lanza nada a ciegas; Atrás sigue disponible con la consulta pendiente.
	await page.evaluate(() => { window.hold = true; });
	await key('Enter');
	await dialog.getByText('Buscando clientes', {exact: false}).waitFor();
	const passes = await dialog.getByRole('listitem').allTextContents();
	assert.deepEqual(passes.map((s) => s.match(/(\d+) Mb\/s/)?.[1]), ['16', '12', '16']);
	await key('Enter');
	await key('Escape');
	await dialog.waitFor({state: 'hidden'});
	await page.evaluate(() => { window.finish(); window.hold = false; });
	assert.deepEqual(await launches(), []);

	// Una denegación no equivale a «sin instalar». Recuperar en el mismo panel.
	await page.evaluate(() => { window.inventory = {returnValue: false}; });
	await key('Enter');
	await dialog.getByText('No se pudo consultar', {exact: false}).waitFor();
	await page.evaluate(() => { window.inventory = {launchPoints: []}; });
	await key('Enter');
	await dialog.getByText('no aparecen', {exact: false}).waitFor();
	assert.equal(await dialog.getByRole('button', {name: /Abrir/}).count(), 0);
	await page.evaluate(() => {
		window.inventory = {launchPoints: [{id: 'com.limelight.webos'}, {id: 'com.aurora.gamestream'}]};
	});
	await key('Enter');
	await dialog.getByRole('button', {name: 'Abrir Moonlight TV'}).waitFor();
	await key('ArrowDown');
	await page.waitForFunction(() => document.activeElement?.textContent === 'Abrir Aurora');
	await page.evaluate(() => { window.deny = true; });
	await key('Enter');
	await dialog.getByText('No se confirmó', {exact: false}).waitFor();
	assert.deepEqual(await launches(), ['com.aurora.gamestream']);
	await page.evaluate(() => { window.deny = false; });
	await key('ArrowUp');
	await key('Enter');
	await dialog.waitFor({state: 'hidden'});
	assert.deepEqual(await launches(), ['com.aurora.gamestream', 'com.limelight.webos']);
	await page.getByRole('option', {name: 'Jugar en PC', selected: true}).waitFor();
	assert.deepEqual(errors, []);
});
