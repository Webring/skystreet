// Проверка фич второй итерации через настоящий игровой цикл (ПК-ввод) + скриншоты:
// меню в мире, транспорт (машина/вертолёт/НЛО), лазание по стенам, плащ, руки.
import fs from 'node:fs';
import { launchBrowser } from './browser.ts';

// Код в page.evaluate выполняется в браузере и работает с внутренностями игры (window.__game) — там без строгих типов
declare const window: Window & { __game: any; __ready?: boolean };
const base = process.argv[2] || 'https://localhost:4173';
const world = process.argv[3] || 'test';
const out = process.env.SHOTS || 'tools/shots';
fs.mkdirSync(out, { recursive: true });
const browser = await launchBrowser();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
const errors: string[] = [];
page.on('pageerror', e => errors.push((e as Error).message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(`${base}/?world=${world}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__game?.sim, { timeout: 60000 });
const wait = (ms: number) => page.evaluate(n => window.__game.advance(n), Math.max(1, Math.round(ms / 1000 * 72)));
// функция выполняется в браузере: внутри window.__game, результат — что угодно
const ev = (fn: (arg?: any) => unknown, arg?: unknown): Promise<any> => page.evaluate(fn, arg);
const key = async (code: string, ms = 60) => { await ev(c => window.__game.desktop.keys.add(c), code); await wait(ms); await ev(c => window.__game.desktop.keys.delete(c), code); await wait(30); };
const shot = (name: string) => page.screenshot({ path: `${out}/${world}-${name}.png` });
const R: Record<string, any> = {};

await ev(() => { const g = window.__game; g.setPlaying(true); g.manual = true; });
await wait(200);

// Навести взгляд (ПК: прицел = центр экрана) на кнопку меню и кликнуть ЛКМ
async function clickMenu(id: string) {
	const ok = await ev((id) => {
		const g = window.__game, m = g.menu;
		const b = m.buttons.find(q => q.id === id);
		if (!b) return false;
		const W = m.canvas.width, H = m.canvas.height;
		const local = g.camera.position.clone().set(((b.x + b.w / 2) / W - 0.5) * m.width, (0.5 - (b.y + b.h / 2) / H) * m.height, 0);
		const world = m.panel.localToWorld(local);
		const head = g.input.head.pos.clone();
		const d = world.sub(head).normalize();
		g.forceView = { yaw: Math.atan2(-d.x, -d.z), pitch: Math.asin(d.y) };
		return true;
	}, id);
	if (!ok) throw new Error('нет кнопки ' + id);
	await wait(40);
	await ev(() => window.__game.desktop.buttons.add(0));
	await wait(30);
	await ev(() => { const g = window.__game; g.desktop.buttons.delete(0); g.forceView = null; });
	await wait(60);
}

const state = () => ev(() => {
	const g = window.__game, s = g.seated;
	return {
		menu: g.menu.open, mode: g.sim.modeName,
		seated: s ? s.kind : null,
		speedKmh: Math.round((s ? s.phys.speed : g.sim.player.vel.length()) * 3.6),
		alt: Math.round(s ? s.altM : g.sim.player.pos.y),
		pos: (s ? s.phys.pos : g.sim.player.pos).toArray().map(v => +v.toFixed(1)),
		crawl: g.sim.crawl.active,
		vehicles: g.vehicles.list.map(v => v.kind),
		hud: document.getElementById('hud').innerText.split('\n').slice(0, 4).join(' | '),
	};
});

try {

// 1. Меню: Tab открывает, мир на паузе
const before = await state();
await key('Tab');
R.menuOpen = await state();
const pausedPos = R.menuOpen.pos.join();
await ev(() => window.__game.desktop.keys.add('KeyW'));
await wait(500);
await ev(() => window.__game.desktop.keys.delete('KeyW'));
R.menuPaused = (await state()).pos.join() === pausedPos;
await shot('menu');

// 2. Режим через меню
await clickMenu('mode:bat');
R.modeAfterClick = (await state()).mode;

// 2б. Настройки: слои и громкость
await clickMenu('page:settings');
await shot('settings');
await clickMenu('layer:trees');
await clickMenu('vol:master:-');
R.settings = await ev(() => ({ trees: window.__game.world.layers.trees.visible, saved: JSON.parse(localStorage.getItem('flyvr.settings')) }));
await clickMenu('layer:trees');
await clickMenu('vol:master:+');
await clickMenu('seat:fwd:+');
await clickMenu('page:areas');
await shot('settings-areas');
await clickMenu('area:ground:o:+');
R.areas = await ev(() => ({ saved: JSON.parse(localStorage.getItem('flyvr.settings')).areas.ground, seat: JSON.parse(localStorage.getItem('flyvr.settings')).seat }));
await clickMenu('area-reset');
await clickMenu('page:settings');
await clickMenu('seat:fwd:-');
await clickMenu('page:main');

// 3. Машина: появилась перед нами, сели, едем
await clickMenu('spawn:car');
R.carSeated = await state();
await wait(300);
await ev(() => window.__game.desktop.keys.add('KeyW'));
await wait(3000);
R.carDrive = await state();
await shot('car-drive');
await ev(() => { const g = window.__game; g.desktop.keys.delete('KeyW'); g.desktop.keys.add('KeyS'); });
await wait(2500);
await ev(() => window.__game.desktop.keys.delete('KeyS'));
await key('KeyR');
R.carExit = await state();

await ev(() => window.__game.sim.respawn());
await wait(300);
await key('Tab');
await clickMenu('spawn:manual');
await ev(() => { const g = window.__game, v = g.seated; if (g.world.name === 'Тестовый город') v.place(new g.camera.position.constructor(0, 0.8, 200), 0); });
R.manualSeated = await state();
await wait(300);
await ev(() => window.__game.desktop.keys.add('KeyW'));
await wait(1000);
R.manualNeutral = await ev(() => { const p = window.__game.seated.phys; return { gear: p.gear, speed: +p.speed.toFixed(1), rpm: Math.round(p.rpm) }; });
await key('KeyE');
await wait(1500);
await key('KeyE');
await wait(2000);
R.manualDrive = await ev(() => { const v = window.__game.seated; return { gear: v.phys.gear, lever: v.shifter.gear, kmh: Math.round(v.phys.speed * 3.6), rpm: Math.round(v.phys.rpm) }; });
await shot('manual-drive');
await ev(() => window.__game.desktop.keys.delete('KeyW'));
await key('KeyR');

// 4. Вертолёт: шаг вверх, полёт вперёд
await key('Tab');
await clickMenu('spawn:heli');
R.heliSeated = await state();
await ev(() => window.__game.desktop.keys.add('Space'));
await wait(5000);
await ev(() => window.__game.desktop.keys.delete('Space'));
R.heliUp = await state();
await ev(() => { const g = window.__game; g.desktop.keys.add('KeyW'); });
await wait(3000);
await ev(() => { const g = window.__game; g.desktop.keys.delete('KeyW'); g.desktop.pitch = -0.35; });
await wait(100);
R.heliFwd = await state();
await shot('heli');

// 5. НЛО
await key('KeyR'); // выпрыгнули из вертолёта
R.heliJump = await state();
await wait(1500);
await key('Tab');
await clickMenu('spawn:ufo');
R.ufoSeated = await state();
await ev(() => { const g = window.__game; g.desktop.keys.add('Space'); });
await wait(2000);
await ev(() => { const g = window.__game; g.desktop.keys.delete('Space'); g.desktop.keys.add('KeyW'); g.desktop.keys.add('ShiftLeft'); });
await wait(2500);
await ev(() => { const g = window.__game; g.desktop.keys.delete('KeyW'); g.desktop.keys.delete('ShiftLeft'); g.desktop.pitch = -0.2; });
await wait(800);
R.ufo = await state();
await shot('ufo');
await key('KeyR');
await wait(200);

// 5б. Аэромобиль: едем, F — крылья, тянем нос и взлетаем
await ev(() => { const g = window.__game; g.sim.respawn(); });
await wait(300);
await key('Tab');
await clickMenu('spawn:flycar');
R.flycarSeated = await state();
R.flycarFolded = await ev(() => { const v = window.__game.seated; return { wings: v.flyWings.some(w => w.pivot.visible), fin: v.fin.visible, nozzle: v.nozzle.visible }; });
await ev(() => { const g = window.__game, v = g.seated, p = v.phys.pos;
	g.rig.position.set(p.x + 4.5, p.y + 1.2, p.z + 3.5); g.rig.quaternion.identity(); g.camera.position.set(0,0,0); g.camera.lookAt(p.x, p.y, p.z); g.camera.updateMatrixWorld(true); });
await new Promise(r => setTimeout(r, 300));
await shot('flycar-folded');
// на прямую улицу (в тестовом городе — x = 0, на север)
await ev(() => { const g = window.__game, v = g.seated; if (g.world.name === 'Тестовый город') { v.place(new g.camera.position.constructor(0, 0.8, 300), 0); } });
await ev(() => window.__game.desktop.keys.add('KeyW'));
await wait(4000);
await ev(() => { const g = window.__game; g.desktop.keys.delete('KeyW'); });
await key('KeyF');
await wait(1500);
R.flycarWings = await ev(() => { const v = window.__game.seated; return { mode: v.phys.mode, wings: +v.phys.wings.toFixed(2), wingsVisible: v.flyWings.every(w => w.pivot.visible), fin: v.fin.visible }; });
await ev(() => { const g = window.__game; g.desktop.keys.add('ShiftLeft'); });
await wait(1500);
await ev(() => { const g = window.__game; g.desktop.keys.add('KeyS'); });
await wait(1200);
await ev(() => { const g = window.__game; g.desktop.keys.delete('KeyS'); g.desktop.pitch = -0.1; g.desktop.yaw = -0.5; });
await wait(3000);
R.flycarFly = await state();
await ev(() => { const g = window.__game; g.desktop.keys.delete('ShiftLeft'); });
await wait(1000);
R.flycarThrottleHeld = await ev(() => +window.__game.seated.throttle.value.toFixed(2));
await shot('flycar-fly');
await ev(() => { const g = window.__game, v = g.seated, p = v.phys.pos;
	g.rig.position.set(p.x + 7, p.y + 2.5, p.z + 6); g.rig.quaternion.identity(); g.camera.position.set(0,0,0); g.camera.lookAt(p.x, p.y, p.z); g.camera.updateMatrixWorld(true); });
await new Promise(r => setTimeout(r, 300));
await shot('flycar-wings');
await ev(() => { const g = window.__game; g.desktop.keys.clear(); });
await key('KeyR');
await wait(300);

// 5в. Самолёт: стоит на прямой улице, РУД вперёд, разбег, штурвал на себя — взлёт
await ev(() => { const g = window.__game; g.sim.respawn(); });
await wait(200);
await key('Tab');
await clickMenu('spawn:plane');
R.planeSeated = { ...(await state()), runway: await ev(() => Math.round(window.__game.seated.runway || 0)) };
await ev(() => { const g = window.__game; g.desktop.pitch = -0.32; g.desktop.yaw = 0; });
await wait(300);
await shot('plane-cockpit');
await ev(() => window.__game.desktop.keys.add('ShiftLeft'));
await wait(2500);
await ev(() => window.__game.desktop.keys.delete('ShiftLeft'));
await key('KeyF'); // закрылки 10°
R.planeRoll = { throttle: await ev(() => +window.__game.seated.throttle.value.toFixed(2)), flaps: await ev(() => window.__game.seated.flapValue()) };
for (let i = 0; i < 40; i++) { await wait(250); if (await ev(() => window.__game.seated.phys.speed > 27)) break; }
R.planeRotate = await state();
await ev(() => window.__game.desktop.keys.add('KeyS'));
await wait(1200);
await ev(() => window.__game.desktop.keys.delete('KeyS'));
await wait(3000);
R.planeAirborne = { ...(await state()), grounded: await ev(() => window.__game.seated.phys.grounded), rpm: await ev(() => Math.round(window.__game.seated.phys.rpm)) };
await ev(() => { const g = window.__game, p = g.seated.phys.pos, f = new g.camera.position.constructor(0, 0, -1).applyQuaternion(g.seated.phys.quat);
	g.rig.position.set(p.x - f.x * 16 + 9, p.y + 4, p.z - f.z * 16 + 9); g.rig.quaternion.identity(); g.camera.position.set(0,0,0); g.camera.lookAt(p.x, p.y, p.z); g.camera.updateMatrixWorld(true); });
await new Promise(r => setTimeout(r, 300));
await shot('plane');
await ev(() => { const g = window.__game; g.desktop.keys.clear(); });
await key('KeyR');
await wait(200);
// и сразу в небе
await key('Tab');
await clickMenu('spawn:plane-air');
await wait(3000);
R.planeAir = await state();
// меню в перевёрнутом самолёте: панель перед глазами и не вверх ногами
await ev(() => { const g = window.__game, v = g.seated, V = g.camera.position.constructor;
	v.phys.quat.multiply(new g.camera.quaternion.constructor().setFromAxisAngle(new V(0, 0, 1), Math.PI)); v.sync(0); g.desktop.pitch = 0.1; });
await key('Tab');
R.menuInverted = await ev(() => { const g = window.__game, m = g.menu, V = g.camera.position.constructor, Q = g.camera.quaternion.constructor;
	const q = m.panel.getWorldQuaternion(new Q()), cq = g.camera.getWorldQuaternion(new Q());
	const toPanel = m.panel.getWorldPosition(new V()).sub(g.camera.getWorldPosition(new V())).normalize();
	return { open: m.open, upDot: +new V(0, 1, 0).applyQuaternion(q).dot(new V(0, 1, 0).applyQuaternion(cq)).toFixed(2),
		frontDot: +toPanel.dot(new V(0, 0, -1).applyQuaternion(cq)).toFixed(2), worldUpY: +new V(0, 1, 0).applyQuaternion(cq).y.toFixed(2) }; });
await shot('menu-inverted');
await key('Tab');
await ev(() => { const g = window.__game; g.desktop.keys.clear(); });
await key('KeyR');
await wait(200);
// паутина: дальность и длина нити в настройках (на земле — прицел по меню рассчитан на ровную голову)
await ev(() => window.__game.sim.respawn());
await wait(100);
await key('Tab');
await clickMenu('page:settings');
await clickMenu('web:len:-');
await clickMenu('web:range:+');
R.webSettings = await ev(() => ({ saved: JSON.parse(localStorage.getItem('flyvr.settings')).web, mode: { range: window.__game.sim.modes.spider.range, len: window.__game.sim.modes.spider.maxLen } }));
await clickMenu('web:len:+');
await clickMenu('web:range:-');
await key('Tab');

// 5г. Деревья: влетаем в дерево — падает; улетели далеко — встало
R.trees = await ev(() => {
	const g = window.__game, t = g.world.trees, sim = g.sim;
	sim.setMode('flight'); sim.respawn();
	let x = 0, y = 0, z = 0, found = false;
	for (const c of t.chunks.values()) {
		for (let i = 0; i < c.count; i++) {
			if (c.removed[i]) continue;
			x = c.x[i]; y = c.y[i]; z = c.z[i]; found = true; break;
		}
		if (found) break;
	}
	if (!found) throw new Error('в мире нет загруженных деревьев');
	sim.player.pos.set(x, y + 1.5, z + 6);
	sim.player.vel.set(0, 0, -20);
	return { count: t.count, at: [x, y, z].map(v => +v.toFixed(1)) };
});
const countFallenTrees = () => ev(() => {
	let n = 0;
	for (const c of window.__game.world.trees.chunks.values()) n += c.falling.size + c.down.size;
	return n;
});
await wait(600);
R.trees.fallen = await countFallenTrees();
await wait(1500);
await ev(() => { const g = window.__game; g.sim.player.pos.x += 400; g.sim.player.vel.set(0, 0, 0); });
await wait(8000);
R.trees.afterAway = await countFallenTrees();

// 5д. Стенолаз лазает по стенам (как Ночной страж ниже)
R.spiderCrawl = await ev(() => {
	const g = window.__game, sim = g.sim;
	sim.setMode('spider'); sim.respawn();
	const p = sim.player.pos;
	p.set(p.x + 25, 1.2, p.z);
	let best = null;
	for (let i = 0; i < 72; i++) { const yaw = (i / 72) * Math.PI * 2; const d = p.clone().set(-Math.sin(yaw), 0, -Math.cos(yaw)); const hit = g.world.collision.raycast(p, d, 60);
		if (hit && Math.abs(hit.normal.y) < 0.3 && (!best || hit.distance < best.d)) best = { yaw, d: hit.distance, point: hit.point, n: hit.normal }; }
	p.copy(best.point).addScaledVector(best.n, 0.6);
	g.forceView = { yaw: best.yaw, pitch: 0.2 };
	return true;
});
await wait(200);
await ev(() => window.__game.desktop.keys.add('ShiftLeft'));
await wait(100);
R.spiderCrawl = (await state()).crawl;
await ev(() => window.__game.desktop.keys.add('KeyW'));
await wait(1500);
R.spiderClimb = await state();
await ev(() => { const g = window.__game; g.desktop.keys.clear(); g.forceView = null; });
await wait(200);

// 6. Лазание: Ночной страж, к стене вплотную, Shift — прилип, W — вверх
await ev(() => {
	const g = window.__game, sim = g.sim;
	sim.setMode('bat'); sim.respawn();
	const p = sim.player.pos;
	// с земли рядом со стартом (на картах старт бывает на крыше) ищем ближайшую стену по горизонтали
	const gnd = g.world.collision.ground;
	p.set(p.x + 25, (gnd ? gnd.at(p.x + 25, p.z) : 0) + 1.2, p.z);
	let best = null;
	for (let i = 0; i < 72; i++) {
		const yaw = (i / 72) * Math.PI * 2;
		const d = p.clone().set(-Math.sin(yaw), 0, -Math.cos(yaw));
		const hit = g.world.collision.raycast(p, d, 60);
		if (hit && Math.abs(hit.normal.y) < 0.3 && (!best || hit.distance < best.d)) best = { yaw, d: hit.distance, point: hit.point, n: hit.normal };
	}
	p.copy(best.point).addScaledVector(best.n, 0.6);
	g.forceView = { yaw: best.yaw, pitch: 0.2 };
});
await wait(300);
await ev(() => window.__game.desktop.keys.add('ShiftLeft'));
await wait(100);
R.crawlStart = await state();
await ev(() => window.__game.desktop.keys.add('KeyW'));
await wait(2500);
R.crawlClimb = await state();
await shot('crawl');
await ev(() => { const g = window.__game; g.desktop.keys.clear(); g.forceView = null; });
await wait(200);

// 7. Плащ: планирование с высоты, вид из глаз и со стороны
await ev(() => { const g = window.__game, sim = g.sim; sim.setMode('bat'); sim.respawn(); sim.player.pos.y += 120; sim.player.vel.set(0, 0, -25); g.forceView = { yaw: 0, pitch: -0.25 }; g.desktop.keys.add('ShiftLeft'); });
await wait(1500);
R.glide = await state();
await shot('glide-fpv');
// камера сбоку-сзади (руки и плащ — только для проверки модели)
await ev(() => {
	const g = window.__game, p = g.sim.player.pos;
	g.rig.position.set(p.x + 1.6, p.y + 0.6, p.z + 2.4);
	g.rig.quaternion.identity();
	g.camera.position.set(0, 0, 0);
	g.camera.lookAt(p.x, p.y + 0.3, p.z);
	g.camera.updateMatrixWorld(true);
});
await new Promise(r => setTimeout(r, 400));
await shot('glide-cape');
await ev(() => { const g = window.__game; g.desktop.keys.clear(); g.forceView = null; });

// 8. Руки крупно: Разведчик, рука с клинком
await ev(() => { const g = window.__game; g.sim.setMode('odm'); g.sim.respawn(); });
await wait(200);
await ev(() => {
	const g = window.__game, h = g.hands[1].root.position;
	g.rig.position.set(h.x + 0.35, h.y + 0.12, h.z - 0.25);
	g.rig.quaternion.identity();
	g.camera.position.set(0, 0, 0);
	g.camera.lookAt(h.x, h.y, h.z);
	g.camera.updateMatrixWorld(true);
});
await new Promise(r => setTimeout(r, 400));
await shot('hands-odm');

// 9. Ночной страж: крюкомёт в руке и пояс (вид сбоку)
await ev(() => { const g = window.__game; g.sim.setMode('bat'); g.sim.respawn(); });
await wait(200);
await ev(() => {
	const g = window.__game, h = g.hands[1].root.position;
	g.rig.position.set(h.x + 0.45, h.y + 0.1, h.z - 0.1);
	g.rig.quaternion.identity();
	g.camera.position.set(0, 0, 0);
	g.camera.lookAt(h.x, h.y, h.z - 0.1);
	g.camera.updateMatrixWorld(true);
});
await new Promise(r => setTimeout(r, 400));
await shot('hands-bat');

// 10. Экран на запястье: «нажимаем пальцем» кнопку Стенолаза (как в VR, без шлема)
R.wristPoke = await ev(() => {
	const g = window.__game, w = g.wrist, L = g.hands[0];
	L.root.visible = true;
	L.root.position.set(0, 10, -0.4);
	L.root.quaternion.identity();
	L.root.rotateZ(-Math.PI / 2); // запястье повёрнуто к лицу
	L.root.updateMatrixWorld(true);
	w.mesh.updateMatrixWorld(true);
	const b = w.buttons.find(q => q.id === 'mode:spider');
	const at = (z) => w.mesh.localToWorld(new g.camera.position.constructor(((b.x + b.w / 2) / w.canvas.width - 0.5) * w.w, (0.5 - (b.y + b.h / 2) / w.canvas.height) * w.h, z));
	const n = new g.camera.position.constructor(0, 0, 1).transformDirection(w.mesh.matrixWorld);
	const head = w.mesh.getWorldPosition(new g.camera.position.constructor()).addScaledVector(n, 0.4);
	const far = w.update(0.02, at(0.03), head);
	const press = w.update(0.02, at(0.0), head);
	w.setInfo({ mode: 'Стенолаз', speed: 87, alt: 42, state: 'B — сесть: Машина' }, 'spider');
	g.rig.position.copy(head);
	g.rig.quaternion.identity();
	g.camera.position.set(0, 0, 0);
	g.camera.lookAt(w.mesh.getWorldPosition(new g.camera.position.constructor()));
	g.camera.updateMatrixWorld(true);
	return { far, press };
});
await new Promise(r => setTimeout(r, 400));
await shot('wrist');

// 11. Смена карты без перезагрузки (в VR сессия бы не прервалась)
const loadedBefore = await ev(() => window.__game.world.name);
await ev(() => { window.__game.manual = false; });
// первая карта из папки maps/ (каталог dev-сервера); нет карт — пропускаем
const pkg = await ev(async () => { try { return (await (await fetch('maps/index.json')).json()).find(c => c.id); } catch (e) { return null; } });
if (pkg) {
	await ev((f) => window.__game.installMapFromUrl('maps/' + f), pkg.file);
	await ev((id) => window.__game.switchWorld(id), pkg.id);
	await page.waitForFunction((id) => window.__game?.world && window.__game.sim && new URL(location.href).searchParams.get('world') === id && window.__game.world.buildingCount > 0, { timeout: 90000 }, pkg.id);
	R.switchWorld = await ev(() => ({ before: undefined, after: window.__game.world.name, roads: window.__game.world.roadCount, url: location.search, vehicles: window.__game.vehicles.list.length }));
	R.switchWorld.before = loadedBefore;
} else R.switchWorld = 'нет карт в maps/ — пропущено';

} catch (e) {
	R.error = ( e as Error ).message;
	errors.push( 'exception: ' + R.error );
}
const checks: [boolean, string][] = [
	[R.menuPaused === true, 'меню не поставило игру на паузу'],
	[R.modeAfterClick === 'bat', `modeAfterClick=${R.modeAfterClick}`],
	[R.carSeated?.seated === 'car', `carSeated=${R.carSeated?.seated}`],
	[R.manualDrive?.kmh > 20, `manualDrive.kmh=${R.manualDrive?.kmh}`],
	[R.heliUp?.alt > 5, `heliUp.alt=${R.heliUp?.alt}`],
	[R.ufo?.alt > 20, `ufo.alt=${R.ufo?.alt}`],
	[R.flycarFly?.alt > 3, `flycarFly.alt=${R.flycarFly?.alt}`],
	[R.planeAirborne?.grounded === false, `planeAirborne.grounded=${R.planeAirborne?.grounded}`],
	[R.trees?.fallen >= 1 && R.trees?.afterAway === 0, `trees fallen=${R.trees?.fallen}, afterAway=${R.trees?.afterAway}`],
	[R.spiderCrawl === true, `spiderCrawl=${R.spiderCrawl}`],
	[R.crawlStart?.crawl === true, `crawlStart=${R.crawlStart?.crawl}`],
	[R.wristPoke?.press === 'mode:spider', `wristPoke.press=${R.wristPoke?.press}`],
];
if (!R.error) for (const [ok, msg] of checks) if (!ok) errors.push('проверка: ' + msg);
console.log(JSON.stringify(R, null, 1));
console.log(errors.length ? 'ОШИБКИ:\n' + errors.join('\n') : 'ошибок нет');
await browser.close();
if (errors.length) process.exit(1);
