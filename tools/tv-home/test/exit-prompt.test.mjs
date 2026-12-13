import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

// Reloj, mando y bus simulados. Sin recomendaciones ni consultas externas.
for (const [width, height] of [[1280, 720], [1920, 1080]]) {
	test('Salida ' + height + 'p: las flechas respetan los bordes y despertar no confirma', {
		skip: process.env.PA_TEST_REAL_BROWSER !== '1'
	}, async (t) => {
		const {chromium} = await import('playwright');
		const browser = await chromium.launch();
		t.after(() => browser.close());
		const page = await browser.newPage({viewport: {width, height}, serviceWorkers: 'block', reducedMotion: 'reduce'});
		page.setDefaultTimeout(5000);
		await page.clock.install();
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
				userName: 'Prueba', showWeather: false, bgAnimated: false, oledGuard: false, picksEnabled: false
			}));
			window.launches = [];
			window.PalmServiceBridge = class {
				call (uri, params) {
					if (uri.endsWith('/launch')) window.launches.push(JSON.parse(params).id);
					queueMicrotask(() => this.onservicecallback('{"returnValue":true,"launchPoints":[]}'));
				}
				cancel () {}
			};
		});
		await page.goto('https://home.test/');
		const key = (k) => page.keyboard.press(k);
		const launches = () => page.evaluate(() => window.launches);
		const dock = page.getByRole('option', {selected: true});
		const initial = await dock.getAttribute('aria-label');
		const dialog = page.getByRole('dialog', {name: '¿Salir al Home de LG?'});
		const focused = async (name) => {
			const button = dialog.getByRole('button', {name, exact: true});
			await button.waitFor();
			assert.ok(await button.evaluate((el) => {
				const b = el.getBoundingClientRect();
				return document.activeElement === el && b.x > 0 && b.right < innerWidth && b.bottom < innerHeight &&
					document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === el;
			}), name);
		};

		await page.clock.fastForward(65_000);
		await dock.waitFor({state: 'hidden'});
		await key('ArrowRight');
		assert.equal(await dock.getAttribute('aria-label'), initial);
		await key('Escape');
		await focused('Quedarse');
		await key('ArrowLeft');
		await focused('Quedarse');
		await key('Enter');
		assert.deepEqual(await launches(), []);
		assert.equal(await dock.getAttribute('aria-label'), initial);

		await key('Escape');
		await key('ArrowRight');
		await focused('Salir');
		await page.clock.fastForward(65_000);
		await dialog.waitFor({state: 'hidden'});
		await key('Enter');
		await focused('Quedarse');
		assert.deepEqual(await launches(), []);
		await key('Tab');
		await focused('Salir');
		await key('Escape');
		assert.equal(await dock.getAttribute('aria-label'), initial);

		await key('Escape');
		await key('ArrowRight');
		await key('ArrowRight');
		await focused('Salir');
		await page.keyboard.down('Enter');
		await page.keyboard.down('Enter');
		await page.keyboard.up('Enter');
		await dialog.waitFor({state: 'hidden'});
		assert.deepEqual(await launches(), ['com.webos.app.home']);
		assert.deepEqual(errors, []);
	});
}
