import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from 'playwright';

// Leer los archivos del propio ZIP. No servidor local, TV, cuenta ni red.
const zip = JSON.parse(execFileSync('python3', ['-c', [
	'import base64, json, zipfile',
	'with zipfile.ZipFile("Asistenta-Home-Custom-1.zip") as z:',
	'    print(json.dumps({n:base64.b64encode(z.read(n)).decode() for n in z.namelist()}))'
].join('\n')], {encoding: 'utf8'}));
const base = 'http://home.test/home/launcher/';
const hb = 'org.webosbrew.hbchannel';
const nuvio = 'space.nuvio.webos';
const latest = 'https://api.github.com/repos/NuvioMedia/NuvioTVSmart/releases/latest';
const feed = 'https://raw.githubusercontent.com/NuvioMedia/NuvioTVWebOS/main/webosbrew/apps.json';

function fakeKit () {
	const f = window.fixture;
	if (f.missing) return;
	window.Glasshouse = {
		version: 2,
		storage: {
			get (_, cb) { cb(null, f.preferences); },
			set (_, value, cb) { f.preferences = value; cb(null); }
		},
		catalogue (cb) { if (f.hold) f.pending = cb; else cb(f.err, f.data); },
		open (kind, id, cb) { f.launches.push([kind, id, arguments.length]); cb(f.err); },
		iconUrl (id) { return id === 'other' ? 'https://invalid.test/image' : './icons/netflix.png'; },
		isCovered () { return !!f.hidden; },
		onCovered (cb) { f.covered = cb; },
		onChanged (cb) { f.changed = cb; },
		onHome (cb) { f.home = cb; }
	};
}

async function setup (t, options = {}) {
	const browser = await chromium.launch();
	t.after(() => browser.close());
	const page = await browser.newPage({viewport: {width: 1920, height: 1080}, serviceWorkers: 'block'});
	page.setDefaultTimeout(4000);
	const errors = [], requests = [];
	page.on('pageerror', (err) => errors.push(err.message));
	await page.addInitScript((options) => {
		window.fixture = {launches: [], native: 0, ...options};
		window.PalmServiceBridge = class { constructor () { window.fixture.native++; throw Error('No Luna'); } };
		Object.defineProperty(window, 'localStorage', {get () { throw Error('Caché bloqueada'); }});
	}, {data: {apps: [
		{id: hb, title: 'HBC', folder: true}, {id: 'netflix', title: 'Netflix', hidden: true},
		{id: nuvio, title: 'Nuvio TV'}, {id: 'other', title: 'Otra', icon: 'https://invalid.test/img'},
		{id: 'falso', title: 'Homebrew Channel'}, {id: hb, title: 'Duplicado', folder: true}
	], inputs: [{id: 'in', title: 'HDMI'}, {id: 'out', title: 'Oculta', hidden: true}]}, ...options});
	await page.route('**/*', (route) => {
		const url = route.request().url();
		if (url === new URL('/assets/home-kit.js', base).href) {
			return route.fulfill({contentType: 'text/javascript', body: '(' + fakeKit.toString() + ')()'});
		}
		if (url.startsWith(base)) {
			const name = url.slice(base.length) || 'index.html';
			const type = {html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png', woff2: 'font/woff2'};
			if (Object.hasOwn(zip, name)) {
				const bytes = Buffer.from(zip[name], 'base64');
				const body = name === 'index.html' ? bytes.toString().replace('<head>', '<head><script src="/assets/home-kit.js"></script>') : bytes;
				return route.fulfill({contentType: type[name.split('.').pop()], body});
			}
		}
		if (url.startsWith('https://api.open-meteo.com/v1/forecast?')) return route.abort();
		requests.push(url);
		const path = 'https://github.com/NuvioMedia/NuvioTVSmart/releases/';
		const digest = 'a'.repeat(64), name = 'NuvioTV-webOS-1.6.1.ipk';
		if (url === latest) return route.fulfill({json: {
			tag_name: '1.6.1', html_url: path + 'tag/1.6.1', draft: false, prerelease: false,
			assets: [{name, digest: 'sha256:' + digest, size: 10000, state: 'uploaded'}]
		}});
		if (url === feed) return route.fulfill({json: {packages: [{id: nuvio, manifest: {
			id: nuvio, version: '1.6.1', type: 'web', rootRequired: false,
			ipkHash: {sha256: digest}, ipkSize: 10000, ipkUrl: path + 'download/1.6.1/' + name
		}}]}});
		return route.abort();
	});
	await page.goto(base);
	const key = (k) => page.keyboard.press(k);
	const back = () => page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {keyCode: 461})));
	const verify = async (launches = [], outbound = []) => {
		assert.deepEqual(await page.evaluate(() => window.fixture.launches), launches);
		assert.equal(await page.evaluate(() => window.fixture.native), 0);
		assert.deepEqual(requests, outbound);
		assert.deepEqual(errors, []);
		assert.equal(page.url(), base);
	};
	return {page, key, back, verify};
}

test('ZIP en /home/launcher/: Todas, Actualizaciones y Homebrew sin parámetros, versiones ni cambios de página', async (t) => {
	const {page, key, back, verify} = await setup(t);
	await page.getByRole('option', {name: 'Nuvio TV', selected: true}).waitFor();
	await page.getByText('Tiempo no disponible').waitFor();
	assert.deepEqual(await page.getByRole('option').evaluateAll((els) => els.map((e) => e.ariaLabel)),
		['Nuvio TV', 'Otra', 'Homebrew Channel', 'HDMI', 'Ajustes']);
	await key('ArrowDown');
	const library = page.getByRole('dialog', {name: 'Todas las apps'});
	await library.getByText('1–3 de 3').waitFor();
	await key('ArrowUp');
	await key('Enter');
	const panel = page.getByRole('dialog', {name: 'Actualizaciones'});
	await panel.getByText(/Instalada: no indicada por Glasshouse/).waitFor();
	await verify();
	await key('ArrowRight');
	await key('Enter');
	await panel.getByText(/Publicada: 1.6.1/).waitFor();
	assert.equal(await panel.getByRole('button', {name: /Preparar|Consultar versión/}).count(), 0);
	await key('ArrowDown');
	await key('Enter');
	await panel.getByText(/Apertura solicitada/).waitFor();
	await back(); await back();
	await library.waitFor();
	await page.evaluate(() => window.fixture.home());
	await library.waitFor({state: 'detached'});
	await key('ArrowRight'); await key('ArrowRight'); await key('Enter');
	await key('ArrowRight'); await key('Enter');
	await back();
	await page.getByRole('option', {name: 'Nuvio TV', selected: true}).waitFor();
	await verify([['app', hb, 3], ['app', hb, 3], ['input', 'in', 3]], [latest, feed]);
});

test('Covered pausa la pantalla; Home cierra paneles y al volver solo se abre el inventario actual', async (t) => {
	const {page, key, verify} = await setup(t, {hidden: true});
	await page.waitForFunction(() => window.fixture.covered && !document.querySelector('canvas'));
	await page.evaluate(() => window.fixture.covered(false));
	await page.getByRole('option', {name: 'Nuvio TV', selected: true}).waitFor();
	await key('ArrowDown');
	await page.getByRole('dialog').waitFor();
	await page.evaluate(() => window.fixture.covered(true));
	await page.locator('canvas').waitFor({state: 'detached'});
	await key('Enter');
	await page.evaluate(() => {
		window.fixture.data = {apps: [{id: 'com.limelight.webos', title: 'Moonlight'}], inputs: []};
		window.fixture.changed();
		window.fixture.covered(false);
	});
	await page.getByRole('option', {name: 'Moonlight TV', selected: true}).waitFor();
	await key('Enter');
	await page.evaluate(() => { window.fixture.hold = true; window.fixture.changed(); });
	await page.waitForFunction(() => window.fixture.pending);
	await key('Enter');
	await page.evaluate(() => {
		window.fixture.hold = false;
		window.fixture.data = {apps: [{id: 'next', title: 'Nueva'}], inputs: []};
		window.fixture.changed();
	});
	await page.getByRole('option', {name: 'Nueva', selected: true}).waitFor();
	await page.evaluate(() => window.fixture.pending(null, {apps: [{id: 'old', title: 'Antigua'}], inputs: []}));
	await key('Enter');
	await verify([['app', 'com.limelight.webos', 3], ['app', 'next', 3]]);
});

test('Error de catálogo: Minimal como salida manual, reintento con Home y fallo de apertura sin repetir', async (t) => {
	const {page, key, verify} = await setup(t, {err: true});
	await page.getByText(/Sin catálogo.*Glasshouse Minimal/).waitFor();
	assert.equal(await page.getByRole('button', {name: /Todas/}).count(), 0);
	await page.evaluate(() => { window.fixture.err = false; window.fixture.home(); });
	await page.getByRole('option', {name: 'Nuvio TV', selected: true}).waitFor();
	await page.evaluate(() => { window.fixture.err = true; });
	await key('Enter');
	await page.getByText(/No se pudo abrir Nuvio TV/).waitFor();
	await verify([['app', nuvio, 3]]);
});

test('Sin kit: orientación visible sobre Glasshouse Minimal, ni red ni servicios', async (t) => {
	const {page, verify} = await setup(t, {missing: true});
	await page.getByText(/Si no arranca, elige Glasshouse Minimal/).waitFor();
	await verify();
});

test('Catálogo vacío: ajustes útiles, sin opciones nativas y solo preferencias de pantalla en el kit', async (t) => {
	const {page, key, verify} = await setup(t, {
		data: {apps: [], inputs: []}, preferences: {showWeather: false, liveIcons: true, userName: 'Prueba'}
	});
	await page.setViewportSize({width: 3840, height: 2160});
	await page.getByText(/Sin accesos visibles/).waitFor();
	await key('Enter');
	await page.getByText('Custom 1 · v0.4.4').waitFor();
	assert.equal(await page.getByText(/TMDB|root|Salvapantallas|Gestionar apps/).count(), 0);
	await key('ArrowRight');
	await page.waitForFunction(() => window.fixture.preferences.clock24 === false);
	const saved = await page.evaluate(() => window.fixture.preferences);
	assert.equal('liveIcons' in saved || 'tmdbKey' in saved, false);
	await page.evaluate(() => window.fixture.home());
	await page.getByRole('option', {name: 'Ajustes', selected: true}).waitFor();
	await key('Enter');
	await page.getByText('12 h', {exact: true}).waitFor();
	await verify();
});
