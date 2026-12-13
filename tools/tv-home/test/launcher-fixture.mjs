import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

// webOS, datos de prueba y archivos locales. Ningún acceso a TV o cuenta real.
export async function launcher (t, {width, height, points, order = {}, hidden = [], respond}) {
	const {chromium} = await import('playwright');
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage({viewport: {width, height}, serviceWorkers: 'block', reducedMotion: 'reduce'});
	page.setDefaultTimeout(5000);
	const dist = new URL('../dist/', import.meta.url);
	const errors = [];
	const requests = [];
	page.on('pageerror', (err) => errors.push(err.message));
	await page.route('**/*', (route) => {
		const url = new URL(route.request().url());
		const file = new URL(url.pathname.slice(1) || 'index.html', dist);
		if (url.origin === 'https://home.test' && file.href.startsWith(dist.href)) {
			return route.fulfill({path: fileURLToPath(file)});
		}
		requests.push(url.href);
		return respond ? respond(route) : route.abort();
	});
	await page.addInitScript(({points, order, hidden}) => {
		localStorage.setItem('home-config-v2', JSON.stringify({
			userName: 'Prueba', showWeather: false, bgAnimated: false, oledGuard: false, picksEnabled: false
		}));
		localStorage.setItem('home-hidden-v1', JSON.stringify(hidden));
		localStorage.setItem('home-app-order-v1', JSON.stringify(order));
		window.inventory = {launchPoints: points};
		window.launches = [];
		window.infoCalls = [];
		window.calls = [];
		window.PalmServiceBridge = class {
			call (uri, params) {
				window.calls.push(uri);
				let result = {returnValue: true};
				if (uri.endsWith('/listLaunchPoints')) result = window.inventory;
				if (uri.endsWith('/getAppInfo')) {
					window.infoCalls.push(JSON.parse(params));
					result = window.infoResult || {returnValue: false};
				}
				if (uri.endsWith('/launch')) {
					window.launches.push(JSON.parse(params));
					if (window.launchResult) result = window.launchResult;
				}
				queueMicrotask(() => this.onservicecallback(JSON.stringify(result)));
			}
			cancel () {}
		};
	}, {points, order, hidden});
	await page.goto('https://home.test/');
	await page.getByRole('listbox', {name: 'Aplicaciones'}).waitFor();
	const key = (k) => page.keyboard.press(k);
	const launches = () => page.evaluate(() => window.launches);
	const refresh = (data) => page.evaluate((reply) => {
		window.inventory = reply;
		document.dispatchEvent(new Event('visibilitychange'));
	}, data);
	const focused = async (label) => {
		const button = page.getByRole('button', {name: label, exact: true});
		await button.waitFor();
		assert.ok(await button.evaluate((el) => {
			const b = el.getBoundingClientRect();
			return document.activeElement === el && b.x > 0 && b.y > 0 && b.right < innerWidth && b.bottom < innerHeight &&
				el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
		}), label);
	};
	return {page, key, launches, refresh, focused, errors, requests};
}
