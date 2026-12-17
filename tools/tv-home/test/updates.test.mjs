import assert from 'node:assert/strict';
import test from 'node:test';
import {launcher} from './launcher-fixture.mjs';

const skip = process.env.PA_TEST_REAL_BROWSER !== '1';
const NUVIO = 'space.nuvio.webos';
const HB = 'org.webosbrew.hbchannel';
const feed = 'https://raw.githubusercontent.com/NuvioMedia/NuvioTVWebOS/main/webosbrew/apps.json';
const latest = 'https://api.github.com/repos/NuvioMedia/NuvioTVSmart/releases/latest';
const release = {
	tag_name: '1.5.9', html_url: 'https://github.com/NuvioMedia/NuvioTVSmart/releases/tag/1.5.9',
	draft: false, prerelease: false,
	assets: [{name: 'NuvioTV-webOS-1.5.9.ipk', digest: 'sha256:' + 'a'.repeat(64), size: 10000, state: 'uploaded'}]
};
const nuvio = {id: NUVIO, version: '1.2.3'};
const hb = {id: HB, version: '0.8.0'};
const payload = (v, id = NUVIO) => ({
	packages: [{id, manifest: {
		id, version: v, type: 'web', rootRequired: false,
		ipkHash: {sha256: 'a'.repeat(64)}, ipkSize: 10000,
		ipkUrl: 'https://github.com/NuvioMedia/NuvioTVSmart/releases/download/' + v + '/NuvioTV-webOS-' + v + '.ipk'
	}}]
});
async function openPanel (t, points, respond, width = 1280) {
	const session = await launcher(t, {width, height: width * 9 / 16, points, respond: (route) => {
		const req = route.request();
		assert.equal(req.method(), 'GET');
		assert.equal(req.postData(), null);
		assert.equal(req.headers().cookie, undefined);
		assert.equal(req.headers().referer, undefined);
		return req.url() === latest ? route.fulfill({json: release}) : respond(route);
	}});
	const {page, key, focused, requests} = session;
	await page.getByRole('button', {name: /Todas las apps/}).waitFor();
	await key('ArrowLeft');
	await key('ArrowDown');
	await page.getByRole('dialog', {name: 'Todas las apps'}).waitFor();
	await key('ArrowUp');
	await focused('Actualizaciones');
	await key('Enter');
	const panel = page.getByRole('dialog', {name: 'Actualizaciones'});
	await panel.waitFor();
	await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'option');
	assert.deepEqual(requests, []);
	assert.deepEqual(await page.evaluate(() => window.infoCalls), []);
	return {...session, panel};
}

for (const width of [1280, 1920]) {
	test('Nuvio antigua con mando ' + width + ': consulta voluntaria, No añadir y diálogo oficial sin instalar', {skip}, async (t) => {
		const {page, key, launches, focused, requests, errors, panel} = await openPanel(t, [nuvio, hb],
			(route) => route.fulfill({json: payload('1.5.9')}), width);
		await panel.getByText('Instalada: 1.2.3').waitFor();
		await panel.getByText('Actualización no comprobada').waitFor();
		await panel.getByText(/Antes de 1.5.5/).waitFor();
		assert.equal(await panel.getByRole('button', {name: /Preparar|Abrir Nuvio/}).count(), 0);
		await key('ArrowRight');
		await focused('Comprobar en GitHub');
		await key('Enter');
		await panel.getByText('Hay una versión más reciente').waitFor();
		await panel.getByText('Instalada: 1.2.3 · Publicada: 1.5.9').waitFor();
		assert.deepEqual(requests, [latest, feed]);
		await key('ArrowDown');
		await focused('Abrir Homebrew');
		await key('ArrowDown');
		await focused('Preparar catálogo de Nuvio');
		await key('Enter');
		await panel.getByRole('alertdialog').getByText(feed, {exact: true}).waitFor();
		await focused('No añadir');
		await key('Enter');
		assert.deepEqual(await launches(), []);
		await focused('Comprobar en GitHub');
		await key('ArrowDown');
		await key('ArrowDown');
		await key('Enter');
		await focused('No añadir');
		await key('ArrowRight');
		await focused('Abrir diálogo en Homebrew');
		await page.keyboard.down('Enter');
		await page.keyboard.down('Enter');
		await page.keyboard.up('Enter');
		await panel.getByText(/Apertura solicitada/).waitFor();
		assert.deepEqual(await launches(), [{id: HB, params: {launchMode: 'addRepository', url: feed}}]);
		assert.deepEqual(requests, [latest, feed]);
		assert.equal(await page.evaluate(() => window.calls.some((s) => /install|exec|remove|repository/i.test(s))), false);
		await key('Escape');
		await key('Escape');
		await focused('Nuvio TV');
		assert.deepEqual(errors, []);
	});
}

// Recomendaciones de LG: 75 px / 20 px en FHD y 50 px / 14 px en HD.
// Medir después de la escala del escenario, no solo el CSS lógico.
for (const width of [1280, 1920]) {
	test('Foco y tamaño del mando con las cinco acciones de Nuvio a ' + width, {skip}, async (t) => {
		const points = [{...nuvio, version: '1.5.5'}, hb, ...Array.from({length: 5}, (_, i) => ({id: 'extra.' + i, title: 'App ' + i}))];
		const {page, key, panel, focused, launches} = await openPanel(t, points,
			(route) => route.fulfill({json: payload('1.5.9')}), width);
		const check = async (scope) => {
			const invalid = await scope.evaluate(async (root) => {
				await document.fonts.ready;
				const scale = innerWidth / 1920;
				const controls = root.matches('button') ? [root] : [...root.querySelectorAll('button, p')];
				return controls.filter((el) => {
					const b = el.getBoundingClientRect();
					if (Math.min(b.left, b.top, innerWidth - b.right, innerHeight - b.bottom) < 20) return true;
					if (parseFloat(getComputedStyle(el).fontSize) * scale < (innerWidth === 1280 ? 14 : 20)) return true;
					return el.matches('button') && (Math.min(b.width, b.height) < 75 * scale ||
						!el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)));
				}).map((el) => el.innerText);
			});
			assert.deepEqual(invalid, []);
		};
		await key('ArrowRight');
		await key('Enter');
		await panel.getByText('Hay una versión más reciente').waitFor();
		assert.equal(await panel.getByRole('button').count(), 5);
		await check(panel);
		for (let i = 0; i < 3; i++) await key('ArrowDown');
		await focused('Preparar catálogo de Nuvio');
		await key('Enter');
		await focused('No añadir');
		await check(panel);
		for (let i = 0; i < 3; i++) await key('Escape');
		await focused('Nuvio TV');
		await check(page.getByRole('dialog', {name: 'Todas las apps'}));
		await key('Escape');
		await check(page.getByRole('button', {name: /Todas las apps/}));
		assert.deepEqual(await launches(), []);
	});
}

test('Versión ausente: solo consulta la app elegida. Sin Homebrew, no ofrece un botón falso', {skip}, async (t) => {
	const {page, key, launches, requests, panel, refresh} = await openPanel(t, [{id: NUVIO}, {id: 'demo', title: 'Homebrew Channel'}],
		(route) => route.fulfill({json: payload('1.5.9')}));
	await panel.getByText('Instalada: desconocida').waitFor();
	await panel.getByText('Nuvio WebTV Installer', {exact: true}).waitFor();
	await page.evaluate(() => { window.infoResult = {returnValue: true, appInfo: {id: 'space.nuvio.webos', version: '1.5.9'}}; });
	await key('Enter');
	await key('Enter');
	await panel.getByText(/Al día/).waitFor();
	assert.deepEqual(await page.evaluate(() => window.infoCalls), [{id: NUVIO, properties: ['id', 'version']}]);
	assert.equal(await panel.getByRole('button', {name: /Abrir|Preparar/}).count(), 0);
	await refresh({launchPoints: [{id: NUVIO, version: '1.5.9'}, hb]});
	await panel.getByText('Actualización no comprobada').waitFor();
	await panel.getByRole('button', {name: 'Abrir Nuvio TV'}).waitFor();
	assert.deepEqual(await launches(), []);
	assert.deepEqual(requests, [latest, feed]);
});

test('Versión nueva: no rebaja ni propone otro catálogo; sin confirmar la apertura no la repite', {skip}, async (t) => {
	const {page, key, launches, requests, panel, focused} = await openPanel(t, [{id: NUVIO, version: '1.5.10'}, hb],
		(route) => route.fulfill({json: payload('1.5.9')}));
	await page.evaluate(() => { window.launchResult = {}; });
	await key('ArrowRight');
	await key('Enter');
	await panel.getByText(/Instalada posterior/).waitFor();
	assert.equal(await panel.getByRole('button', {name: /Preparar/}).count(), 0);
	await key('ArrowDown');
	await focused('Abrir Nuvio TV');
	await key('Enter');
	await panel.getByText(/No se confirmó/).waitFor();
	assert.deepEqual(await launches(), [{id: NUVIO, params: {}}]);
	assert.deepEqual(requests, [latest, feed]);
});

test('Atrás cancela la consulta; una publicación de otro id no habilita el alta del catálogo', {skip}, async (t) => {
	let release;
	const hold = new Promise((resolve) => { release = resolve; });
	let attempt = 0;
	const {page, key, panel, launches, requests, focused, errors} = await openPanel(t, [nuvio, hb], async (route) => {
		if (++attempt === 1) await hold;
		await route.fulfill({json: payload('1.5.9', attempt > 1 ? 'incorrecto' : NUVIO)});
	});
	await key('ArrowRight');
	const requested = page.waitForRequest(feed);
	await key('Enter');
	await requested;
	await focused('Cancelar consulta');
	await key('Escape');
	await focused('Comprobar en GitHub');
	release();
	await key('Enter');
	await panel.getByText(/No se pudo verificar/).waitFor();
	assert.equal(await panel.getByRole('button', {name: /Preparar/}).count(), 0);
	await key('ArrowDown');
	await focused('Abrir Homebrew');
	await key('Enter');
	await panel.getByText(/Apertura solicitada/).waitFor();
	assert.deepEqual(await launches(), [{id: HB, params: {}}]);
	assert.deepEqual(requests, [latest, feed, latest, feed]);
	assert.deepEqual(errors, []);
});

test('La tienda de LG se abre sin parámetros y solo si aparece. El resto sigue sin verificar', {skip}, async (t) => {
	const points = [{id: 'netflix', version: '1.0.0'}, {id: 'com.webos.app.discovery', title: 'LG Apps'},
		...Array.from({length: 14}, (_, n) => ({id: 'local.' + n, title: 'Mi app ' + n, version: '1.2.3'}))];
	const {page, key, panel, launches, requests, focused, errors} = await openPanel(t, points);
	const options = panel.getByRole('option');
	assert.equal(await options.count(), 7);
	await key('ArrowRight');
	await focused('Abrir LG Content Store');
	await key('Enter');
	await panel.getByText(/Apertura solicitada/).waitFor();
	await key('ArrowLeft');
	for (let i = 0; i < 15; i++) await key('ArrowDown');
	await panel.getByRole('option', {name: 'Mi app 13', selected: true}).waitFor();
	await panel.getByText('Sin verificar', {exact: true}).waitFor();
	assert.equal(await options.count(), 7);
	assert.equal(await panel.getByRole('button', {name: /Abrir|Comprobar|Preparar/}).count(), 0);
	assert.ok(await page.evaluate(() => document.activeElement?.textContent === 'Mi app 13'));
	assert.deepEqual(await launches(), [{id: 'com.webos.app.discovery', params: {}}]);
	assert.deepEqual(requests, []);
	assert.deepEqual(errors, []);
});


test('No valida Nuvio con una suma distinta ni con errores de red', {skip}, async (t) => {
	const json = payload('1.5.9');
	json.packages[0].manifest.ipkHash.sha256 = 'f'.repeat(64);
	let count = 0;
	const {panel, key, launches, focused} = await openPanel(t, [nuvio, hb], (route) =>
		count++ === 0 ? route.fulfill({json}) : route.abort('failed'));
	await key('ArrowRight');
	for (let n = 0; n < 2; n++) {
		await focused('Comprobar en GitHub');
		await key('Enter');
		await panel.getByText(/No se pudo verificar/).waitFor();
		assert.equal(await panel.getByRole('button', {name: /Preparar/}).count(), 0);
	}
	assert.equal(count, 2);
	assert.deepEqual(await launches(), []);
});

test('Moonlight, Aurora y Homebrew: solo publicación estable, ID y paquete webOS correctos', {skip}, async (t) => {
	const apps = [
		['com.limelight.webos', 'mariotaku/moonlight-tv', 'v', 'arm'],
		['com.aurora.gamestream', 'GuiDev1994/aurora-tv', 'aurora-v', 'arm'],
		[HB, 'webosbrew/webos-homebrew-channel', 'v', 'all']
	];
	for (const [id, repo, prefix, arch] of apps) {
		let count = 0;
		const {key, panel, focused, requests, page} = await openPanel(t, [{id, version: '1.0.0'}], (route) => {
			const tag = prefix + '1.0.1';
			const attempt = count++;
			const name = (attempt === 1 ? 'otro' : id) + '_1.0.1_' + arch + '.ipk';
			return route.fulfill({json: {
				...release, prerelease: attempt === 0, tag_name: tag,
				html_url: 'https://github.com/' + repo + '/releases/tag/' + tag,
				assets: [{...release.assets[0], name}]
			}});
		});
		await key('ArrowRight');
		for (let i = 0; i < 3; i++) {
			await focused('Comprobar en GitHub');
			await key('Enter');
			await panel.getByText(i < 2 ? /No se pudo verificar/ : /Hay una versión/).waitFor();
		}
		assert.deepEqual(requests, Array(3).fill('https://api.github.com/repos/' + repo + '/releases/latest'));
		await page.close();
	}
});
