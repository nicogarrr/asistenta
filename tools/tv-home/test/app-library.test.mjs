import assert from 'node:assert/strict';
import test from 'node:test';
import {launcher} from './launcher-fixture.mjs';

const skip = process.env.PA_TEST_REAL_BROWSER !== '1';
const hb = {id: 'org.webosbrew.hbchannel', title: 'HBC'};
const points = [
	{id: 'space.nuvio.webos'}, {id: 'netflix'}, hb, {id: 'com.limelight.webos'}, {id: 'com.aurora.gamestream'},
	...Array.from({length: 21}, (_, n) => ({id: 'local.' + n, title: 'App ' + n})),
	hb, {id: 'demo', title: 'Homebrew Channel'}, {id: 'fantasma', title: 'Invisible', visible: false},
	{id: 'com.webos.service.demo', title: 'Servicio'}, {id: 'tld.my.customhome', title: 'Home'}
];

for (const [width, height] of [[1280, 720], [1920, 1080]]) {
	test('Mando ' + height + 'p: cinco en el dock, 26 accesibles y una sola apertura de Homebrew', {skip}, async (t) => {
		const {page, key, launches, refresh, focused, errors, requests} = await launcher(t, {width, height, points});
		const dock = page.getByRole('listbox', {name: 'Aplicaciones'});
		const hbTile = dock.getByRole('option', {name: 'Homebrew Channel'});
		const hint = page.getByRole('button', {name: 'Todas las apps 26'});
		await hint.waitFor();
		const box = await dock.boundingBox();
		const hintBox = await hint.boundingBox();
		assert.ok(box.x + box.width < hintBox.x && hintBox.x + hintBox.width < width);
		const tiles = await dock.getByRole('option').all();
		assert.ok(tiles.length <= 11);
		const positions = await Promise.all(tiles.map((el) => el.boundingBox()));
		assert.equal(positions.filter((b) => b.x >= box.x && b.x + b.width <= box.x + box.width).length, 5);
		assert.equal(await hbTile.count(), 1);
		assert.ok(Number(await hbTile.getAttribute('aria-posinset')) <= 5);
		const initial = await dock.getByRole('option', {selected: true}).getAttribute('aria-label');
		await key('ArrowDown');
		const dialog = page.getByRole('dialog', {name: 'Todas las apps'});
		await dialog.waitFor();
		await focused(initial);
		await dialog.getByRole('button', {name: 'Nuvio TV'}).waitFor();
		await dialog.getByRole('button', {name: 'Moonlight TV'}).waitFor();
		await dialog.getByRole('button', {name: 'Aurora'}).waitFor();
		assert.equal(await dialog.getByRole('group', {name: 'Apps visibles'}).getByRole('button').count(), 12);
		await key('ArrowRight');
		await focused('Homebrew Channel');
		await key('ArrowDown');
		await key('ArrowDown');
		await key('ArrowDown');
		await dialog.getByText('13–24 de 26').waitFor();
		await key('ArrowDown');
		await key('ArrowDown');
		await key('ArrowDown');
		await dialog.getByText('25–26 de 26').waitFor();
		await focused('App 20');
		await key('Escape');
		assert.equal(await dock.getByRole('option', {selected: true}).getAttribute('aria-label'), initial);
		await key('ArrowDown');
		await focused('App 20');
		assert.deepEqual(await launches(), []);
		assert.equal(await page.evaluate(() => window.calls.filter((uri) => uri.endsWith('/listLaunchPoints')).length), 1);
		await key('Escape');
		for (let i = 0; i < 5 && await hbTile.getAttribute('aria-selected') !== 'true'; i++) await key('ArrowRight');
		await page.keyboard.down('Enter');
		await page.keyboard.down('Enter');
		await page.keyboard.up('Enter');
		assert.deepEqual(await launches(), [{id: hb.id, params: {}}]);
		await refresh({returnValue: false});
		await hint.waitFor({state: 'detached'});
		assert.equal(await hbTile.count(), 0);
		await refresh({launchPoints: points.filter((p) => p.id !== hb.id)});
		await page.getByRole('button', {name: 'Todas las apps 25'}).waitFor();
		assert.equal(await hbTile.count(), 0);
		assert.deepEqual(requests, []);
		assert.deepEqual(errors, []);
	});
}

test('Ocultas y orden manual se mantienen; Gestionar apps permite recuperar Homebrew', {skip}, async (t) => {
	const order = {misc: ['local.0', 'local.1', hb.id]};
	const {page, key, launches, requests, errors} = await launcher(t, {
		width: 1280, height: 720, points, order, hidden: [hb.id, 'local.0']
	});
	const dock = page.getByRole('listbox', {name: 'Aplicaciones'});
	const selected = dock.getByRole('option', {selected: true});
	await page.getByRole('button', {name: 'Todas las apps 24'}).waitFor();
	await key('ArrowDown');
	assert.equal(await page.getByRole('button', {name: 'Homebrew Channel'}).count(), 0);
	await key('Escape');
	for (let i = 0; i < 16 && await selected.getAttribute('aria-label') !== 'Ajustes'; i++) await key('ArrowRight');
	await key('Enter');
	await page.getByRole('heading', {name: 'Ajustes'}).waitFor();
	for (let i = 0; i < 16; i++) await key('ArrowDown');
	await key('Enter');
	await page.getByRole('heading', {name: 'Gestionar apps'}).waitFor();
	const row = page.getByText('Homebrew Channel', {exact: true}).locator('..');
	assert.match(await row.textContent(), /Oculta/);
	for (let i = 0; i < 9; i++) await key('ArrowDown');
	await key('Enter');
	assert.match(await row.textContent(), /Visible/);
	await key('Escape');
	await key('Escape');
	await page.getByRole('button', {name: 'Todas las apps 25'}).waitFor();
	assert.equal(await selected.getAttribute('aria-label'), 'Ajustes');
	assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('home-app-order-v1'))), order);
	assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('home-hidden-v1'))), ['local.0']);
	const pos = async (name) => Number(await dock.getByRole('option', {name, exact: true}).getAttribute('aria-posinset'));
	assert.ok(await pos('Homebrew Channel') > await pos('App 1'));
	await key('ArrowDown');
	await page.getByRole('dialog').getByRole('button', {name: 'Homebrew Channel'}).waitFor();
	assert.deepEqual(await launches(), []);
	assert.deepEqual(requests, []);
	assert.deepEqual(errors, []);
});
