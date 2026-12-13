import assert from 'node:assert/strict';
import {readFileSync, statSync} from 'node:fs';
import test from 'node:test';

const app = new URL('../', import.meta.url);
const dist = new URL('dist/', app);
const read = (file) => readFileSync(file, 'utf8');
const json = (path) => JSON.parse(read(new URL(path, app)));

test('el paquete, el manifiesto y el servicio identifican el mismo Home', () => {
	const pkg = json('package.json');
	const lock = json('package-lock.json');
	const manifest = json('dist/appinfo.json');
	assert.deepEqual(manifest, json('public/appinfo.json'));
	assert.equal(manifest.id, 'tld.my.customhome');
	assert.equal(manifest.type, 'web');
	assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
	assert.equal(manifest.version, pkg.version);
	assert.equal(lock.version, pkg.version);
	assert.equal(lock.packages[''].version, pkg.version);
	const service = json('service/package.json');
	const registry = json('service/services.json');
	assert.equal(service.name, manifest.id + '.service');
	assert.equal(registry.id, service.name);
	assert.ok(registry.services.some((s) => s.name === service.name));
	assert.ok(statSync(new URL('service/' + service.main, app)).isFile());
});

test('la entrada abre recursos relativos del build y los PNG tienen el tamaño de webOS', () => {
	const manifest = json('dist/appinfo.json');
	function asset (path) {
		const url = new URL(path, dist);
		assert.ok(url.href.startsWith(dist.href), 'Ruta fuera del paquete: ' + path);
		assert.ok(statSync(url).isFile(), path);
		return url;
	}
	const html = read(asset(manifest.main));
	const files = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
	assert.ok(files.some((file) => file.endsWith('.js')));
	assert.ok(files.some((file) => file.endsWith('.css')));
	for (const file of files) asset(file);
	for (const [path, size] of [[manifest.icon, 80], [manifest.largeIcon, 130]]) {
		const png = readFileSync(asset(path));
		assert.deepEqual(png, readFileSync(new URL('public/' + path, app)));
		assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a');
		assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size]);
	}
});
