// Сценарии режимов через настоящий игровой цикл (ввод ПК → физика → тросы → HUD) + скриншоты.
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
const errors = [];
page.on('pageerror', e => errors.push(( e as Error ).message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(`${base}/?world=${world}`, { waitUntil: 'load' });
await page.waitForFunction(() => window.__game?.sim, { timeout: 60000 });
const wait = ms => page.evaluate(n => window.__game.advance(n), Math.round(ms / 1000 * 72)); // игровое время, детерминированно
const state = () => page.evaluate(() => { const g = window.__game, p = g.sim.player; return { mode: g.sim.modeName, pos: p.pos.toArray().map(v => +v.toFixed(1)), speedKmh: Math.round(p.vel.length() * 3.6), hooks: (g.sim.mode.hooks || []).map(h => h.state), cables: g.cables.map(c => c.group.visible), hud: document.getElementById('hud').innerText.replace(/\n/g, ' | ') }; });
// функция выполняется в браузере (с window.__game)
const set = (fn: (arg?: any) => unknown, arg?: unknown): Promise<any> => page.evaluate(fn, arg);

// Найти направление на ближайшую высокую стену и смотреть на неё
async function lookAtWall(pitch = 0.45) {
	return page.evaluate((pitch) => {
		const g = window.__game, p = g.sim.player.pos;
		let best = null;
		for (let i = 0; i < 72; i++) {
			const yaw = (i / 72) * Math.PI * 2;
			const d = p.clone().set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
			const hit = g.world.collision.raycast(p.clone().setY(p.y + 0.75), d, 80);
			if (hit && hit.point.y > p.y + 8 && (!best || hit.distance < best.d)) best = { yaw, d: hit.distance };
		}
		if (best) g.forceView = { yaw: best.yaw, pitch };
		return best;
	}, pitch);
}

await set(() => { window.__game.setPlaying(true); window.__game.manual = true; });
const results: Record<string, any> = {};

// Разведчик
await set(() => { const g = window.__game; g.sim.setMode('odm'); g.sim.respawn(); });
await wait(300);
results.odmAim = await lookAtWall(0.5);
const y0 = (await state()).pos[1];
await set(() => window.__game.desktop.buttons.add(0)); // ЛКМ — правый гарпун
await wait(700);
await set(() => window.__game.desktop.keys.add('ShiftLeft')); // лебёдка
await wait(1200);
results.odmMid = await state();
await page.screenshot({ path: `${out}/${world}-odm.png` });
await wait(800);
results.odm = await state();
results.odmClimb = +(results.odm.pos[1] - y0).toFixed(1);
await set(() => { const g = window.__game; g.desktop.buttons.clear(); g.desktop.keys.clear(); });
await wait(100); // кадры с отпущенными кнопками, чтобы следующий клик был новым нажатием

// Паутина: с крыши — прыжок и раскачка
await set(() => { const g = window.__game; g.sim.setMode('spider'); g.sim.respawn(); g.sim.player.pos.y += 40; });
results.spiderAim = await lookAtWall(0.6);
await set(() => window.__game.desktop.buttons.add(0));
await wait(1500);
results.spider = await state();
await page.screenshot({ path: `${out}/${world}-spider.png` });
await set(() => { const g = window.__game; g.desktop.buttons.clear(); });
await wait(100);

// Полёт
await set(() => { const g = window.__game; g.sim.setMode('flight'); g.sim.respawn(); g.forceView = { yaw: 0.2, pitch: 0.25 }; });
await set(() => window.__game.desktop.buttons.add(0));
await wait(2500);
results.flight = await state();
await set(() => { const g = window.__game; g.desktop.buttons.clear(); });
await wait(2500);
results.flightHover = await state();
await page.screenshot({ path: `${out}/${world}-flight.png` });

// Ночной страж: крюк на стену, потом планирование с высоты
await set(() => { const g = window.__game; g.sim.setMode('bat'); g.sim.respawn(); });
results.batAim = await lookAtWall(0.35);
await set(() => window.__game.desktop.buttons.add(0));
await wait(100);
await set(() => window.__game.desktop.buttons.clear());
await wait(2500);
results.batGrapple = await state();
await set(() => { const g = window.__game; g.sim.mode.hook.release(); g.sim.player.pos.y += 150; g.sim.player.vel.set(0, 0, -20); g.forceView = { yaw: 0, pitch: -0.05 }; g.desktop.keys.add('ShiftLeft'); });
await wait(3000);
results.batGlide = await state();
await page.screenshot({ path: `${out}/${world}-bat.png` });

console.log(JSON.stringify(results, null, 1));
const checks: [boolean, string][] = [
	[results.odmClimb > 1, `odmClimb=${results.odmClimb} <= 1`],
	[results.spider?.speedKmh > 10, `spider.speedKmh=${results.spider?.speedKmh} <= 10`],
	[results.flight?.speedKmh > 50, `flight.speedKmh=${results.flight?.speedKmh} <= 50`],
	[results.flightHover?.speedKmh < results.flight?.speedKmh, `flightHover=${results.flightHover?.speedKmh} >= flight=${results.flight?.speedKmh}`],
	[results.batGrapple?.speedKmh > 20, `batGrapple.speedKmh=${results.batGrapple?.speedKmh} <= 20`],
	[results.batGlide?.speedKmh > 30, `batGlide.speedKmh=${results.batGlide?.speedKmh} <= 30`],
];
for (const [ok, msg] of checks) if (!ok) errors.push('проверка: ' + msg);
console.log(errors.length ? 'ОШИБКИ:\n' + errors.join('\n') : 'ошибок нет');
await browser.close();
if (errors.length) process.exit(1);
