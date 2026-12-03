// Скриншоты карты .flymap с разных точек: дороги, заборы, газоны с воздуха (для проверки картинки)
// bun tools/roads-shot.ts https://localhost:5173 <id карты из maps/>
import puppeteer from 'puppeteer-core';

// Код в page.evaluate выполняется в браузере и работает с внутренностями игры (window.__game) — там без строгих типов
declare const window: Window & { __game: any; __ready?: boolean };
const base = process.argv[2] || 'https://localhost:5173';
const id = process.argv[3];
if (!id) { console.error('укажи id карты: bun tools/roads-shot.ts <адрес> <id>'); process.exit(1); }
const out = process.env.SHOTS || 'tools/shots';
const browser = await puppeteer.launch({ executablePath: process.env.CHROME, headless: true, acceptInsecureCerts: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
const errors = [];
page.on('pageerror', e => errors.push(( e as Error ).message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(`${base}/?map=maps/${id}.flymap`, { waitUntil: 'load' }); // ставит пакет из maps/
await page.waitForFunction(() => window.__game?.world?.imageryPromise && window.__game.world.data, { timeout: 90000 });
await page.evaluate(() => window.__game.world.imageryPromise);
await page.evaluate(() => { const g = window.__game; g.setPlaying(true); g.manual = true; });
// точка на магистрали с разметкой: смотрим вдоль неё
const along = await page.evaluate(async () => {
	const data = window.__game.world.data;
	const r = data.roads.filter(r => r.k === 0 && r.m && r.p.length >= 6).sort((a, b) => b.p.length - a.p.length)[0];
	const i = Math.floor(r.p.length / 4) * 2;
	const [x0, z0, x1, z1] = [r.p[i - 2], r.p[i - 1], r.p[i], r.p[i + 1]];
	return { pos: [x0, 2.2, z0], yaw: Math.atan2(-(x1 - x0), -(z1 - z0)), pitch: -0.15 };
});
// у забора и в парке (точки из данных карты)
const extra = await page.evaluate(async () => {
	const data = window.__game.world.data;
	const f = data.barriers.filter(b => b.t === 0 && b.p.length >= 6)[3];
	const [x0, z0, x1, z1] = f.p;
	const nx = -(z1 - z0), nz = x1 - x0, l = Math.hypot(nx, nz);
	const fence = { pos: [(x0 + x1) / 2 + nx / l * 6, 1.7, (z0 + z1) / 2 + nz / l * 6], yaw: Math.atan2(nx / l, nz / l), pitch: -0.1 };
	const fenceFar = { pos: [(x0 + x1) / 2 + nx / l * 35, 1.7, (z0 + z1) / 2 + nz / l * 35], yaw: Math.atan2(nx / l, nz / l), pitch: -0.05 };
	const park = data.areas.filter(a => a.k === 0 || a.k === 6).sort((a, b) => b.o.length - a.o.length)[0];
	let cx = 0, cz = 0; for (let i = 0; i < park.o.length; i += 2) { cx += park.o[i]; cz += park.o[i + 1]; }
	cx /= park.o.length / 2; cz /= park.o.length / 2;
	// зебры у перекрёстка со съездами, как на скриншоте пользователя
	const cr = data.crossings;
	return { fence, fenceFar, park: { pos: [cx, 1.6, cz], yaw: 0.8, pitch: -0.25 }, parkAir: { pos: [cx + 90, 110, cz + 90], yaw: Math.PI / 4, pitch: -0.75 }, cross: { pos: [cr[0] + 10, 18, cr[1] + 10], yaw: Math.PI / 4, pitch: -0.9 } };
});
const views: { name: string; pos: number[]; yaw: number; pitch: number; green?: boolean }[] = [
	{ name: 'roads-street', ...along },
	{ name: 'fence', ...extra.fence },
	{ name: 'fence-far', ...extra.fenceFar },
	{ name: 'park-air', ...extra.parkAir },
	{ name: 'park-air-green', ...extra.parkAir, green: true },
	{ name: 'park-grass', ...extra.park },
	{ name: 'crossing', ...extra.cross },
	{ name: 'roads-low', pos: [0, 25, 120], yaw: 0.3, pitch: -0.35 },
	{ name: 'roads-high', pos: [-200, 160, 300], yaw: 0.6, pitch: -0.5 },
];
for (const v of views) {
	await page.evaluate((v) => {
		const g = window.__game, gr = g.world.collision.ground;
		g.rig.position.set(v.pos[0], (gr ? gr.at(v.pos[0], v.pos[2]) : 0) + v.pos[1], v.pos[2]);
		g.rig.quaternion.setFromEuler(new g.camera.rotation.constructor(0, v.yaw, 0));
		g.camera.position.set(0, 0, 0);
		g.camera.rotation.set(v.pitch, 0, 0);
		g.camera.updateMatrixWorld(true);
		g.world.grass?.fill(g.rig.position);
		if (v.green) { g.world.setAreaStyle('grass', '#86b852', 1); g.world.setAreaStyle('ground', '#6a9a40', 0.4); }
	}, v);
	await new Promise(r => setTimeout(r, 600));
	await page.screenshot({ path: `${out}/${id}-${v.name}.png` });
}
console.log(await page.evaluate(() => ({ roads: window.__game.world.roadCount, calls: window.__game.renderer.info.render.calls, tris: window.__game.renderer.info.render.triangles })));
console.log(errors.length ? 'ОШИБКИ:\n' + errors.join('\n') : 'ошибок нет');
await browser.close();
