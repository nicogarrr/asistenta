import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

// Inventario Luna simulado y build local. Nunca se llama a una tele.
test('Nuvio TV: solo por id, sin duplicados ni salto de foco al volver al Home', {
	skip: process.env.PA_TEST_REAL_BROWSER !== '1'
}, async (t) => {
	const {chromium} = await import('playwright');
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage({viewport: {width: 1920, height: 1080}, serviceWorkers: 'block'});
	page.setDefaultTimeout(4000);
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
		window.pending = [];
		window.launched = [];
		window.PalmServiceBridge = class {
			call (uri, params) {
				if (uri.endsWith('/listLaunchPoints')) {
					window.pending.push((reply) => this.onservicecallback(JSON.stringify(reply)));
					return;
				}
				if (uri.endsWith('/launch')) window.launched.push(JSON.parse(params));
				queueMicrotask(() => this.onservicecallback('{"returnValue":true}'));
			}
			cancel () {}
		};
	});

	const nuvio = page.getByRole('option', {name: 'Nuvio TV', exact: true});
	const focused = () => page.getByRole('option', {selected: true}).getAttribute('aria-label');
	const reopen = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	const reply = (data, index = 0) => page.evaluate(({data, index}) => {
		window.pending.splice(index, 1)[0](data);
	}, {data, index});
	const installed = {launchPoints: [
		{id: 'space.nuvio.webos', title: 'Nuvio TV'}, {id: 'space.nuvio.webos', title: 'Otro acceso'},
		{id: 'otro', title: 'Nuvio TV'}
	]};
	await page.goto('https://home.test/');
	await page.waitForFunction(() => window.pending.length === 1);
	assert.equal(await nuvio.count(), 0);
	const first = await focused();
	await reply(installed);
	await nuvio.waitFor();
	assert.equal(await nuvio.count(), 1);
	assert.equal(await focused(), first);
	await page.keyboard.press('ArrowLeft');
	assert.equal(await focused(), 'Nuvio TV');
	await page.keyboard.press('Enter');
	assert.deepEqual(await page.evaluate(() => window.launched), [{id: 'space.nuvio.webos', params: {}}]);

	// Dos respuestas en orden inverso: la antigua no repone una app ya ausente.
	await reopen();
	await reopen();
	await reply({launchPoints: [{id: 'otro', title: 'Nuvio TV'}]}, 1);
	await nuvio.waitFor({state: 'detached'});
	await reply(installed);
	await page.keyboard.press('ArrowRight');
	assert.equal(await nuvio.count(), 0);
	const selected = await focused();
	await reopen();
	await reply(installed);
	await nuvio.waitFor();
	assert.equal(await focused(), selected);
	await reopen();
	await reply({returnValue: false});
	await nuvio.waitFor({state: 'detached'});
	assert.equal(await focused(), selected);
	assert.equal(await page.evaluate(() => window.launched.length), 1);
	// Una preferencia previa sigue mandando aunque Nuvio vuelva a estar instalada.
	await page.evaluate(() => localStorage.setItem('home-hidden-v1', JSON.stringify(['space.nuvio.webos'])));
	await page.reload();
	await page.waitForFunction(() => window.pending.length === 1);
	const initial = Number(await page.getByRole('option', {selected: true}).getAttribute('aria-setsize'));
	await reply({launchPoints: [...installed.launchPoints, {id: 'demo', title: 'Ejemplo'}]});
	await page.waitForFunction((count) => document.querySelector('[aria-selected=true]')?.getAttribute('aria-setsize') === String(count), initial + 1);
	assert.equal(await nuvio.count(), 0);
	assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('home-hidden-v1'))), ['space.nuvio.webos']);
	assert.deepEqual(errors, []);
});
