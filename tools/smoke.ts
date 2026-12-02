// Дымовой тест в настоящем браузере (Firefox headless): грузим карту, проверяем отсутствие ошибок,
// гоняем физику с реальной геометрией и делаем скриншоты.
// bun tools/smoke.ts https://localhost:4173 test [id карты из maps/ …]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

// Код в page.evaluate выполняется в браузере и работает с внутренностями игры (window.__game) — там без строгих типов
declare const window: Window & { __game: any; __ready?: boolean };

const base = process.argv[ 2 ] || 'https://localhost:4173';
const worlds = process.argv.slice( 3 ).length ? process.argv.slice( 3 ) : [ 'test' ];
const outDir = process.env.SHOTS || 'tools/shots';
fs.mkdirSync( outDir, { recursive: true } );

// Нужен браузер с WebGL. На машине без GPU — Chrome headless shell (программный SwiftShader):
// CHROME=/путь/к/chrome-headless-shell bun tools/smoke.ts
const browser = process.env.CHROME
	? await puppeteer.launch( {
		executablePath: process.env.CHROME,
		headless: true,
		acceptInsecureCerts: true,
		args: [ '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--window-size=1280,720' ],
	} )
	: await puppeteer.launch( { browser: 'firefox', executablePath: '/usr/bin/firefox', headless: true, acceptInsecureCerts: true } );

let failed = false;
for ( const w of worlds ) {

	const page = await browser.newPage();
	await page.setViewport( { width: 1280, height: 720 } );
	const errors = [];
	page.on( 'pageerror', ( e ) => errors.push( 'pageerror: ' + ( e as Error ).message ) );
	page.on( 'console', ( m ) => {

		if ( m.type() === 'error' ) errors.push( 'console: ' + m.text() );

	} );
	const t0 = Date.now();
	await page.goto( w === 'test' ? `${base}/?world=test` : `${base}/?map=maps/${w}.flymap`, { waitUntil: 'load' } ); // карты — пакеты из maps/
	await page.waitForFunction( () => window.__game?.sim, { timeout: 60000 } );
	if ( w !== 'test' ) await page.waitForFunction( () => ( ( st ) => /спутник загружен/.test( st.textContent ) || st.classList.contains( 'error' ) )( document.getElementById( 'status' ) ), { timeout: 90000 } ).catch( () => {} );
	const status = await page.$eval( '#status', ( e ) => e.textContent );
	console.log( `\n[${w}] загрузка ${( ( Date.now() - t0 ) / 1000 ).toFixed( 1 )} c — ${status}` );

	// Скрываем меню и делаем «игровые» кадры: ставим камеру и гоняем физику из страницы
	const report = await page.evaluate( async () => {

		const { sim, renderer, scene, camera, rig, world } = window.__game;
		document.getElementById( 'menu' ).hidden = true;
		const info = renderer.info;
		const raf = () => new Promise<void>( ( r ) => requestAnimationFrame( () => r() ) );
		for ( let i = 0; i < 5; i ++ ) await raf();
		const p = sim.player.pos;
		const res: Record<string, unknown> = {
			spawn: [ p.x, p.y, p.z ].map( ( v ) => +v.toFixed( 1 ) ),
			triangles: info.render.triangles,
			calls: info.render.calls,
			geometries: info.memory.geometries,
			textures: info.memory.textures,
		};

		// Проверка: луч из точки старта во все стороны находит здания (есть за что цепляться)
		const dirs = 16;
		let hits = 0;
		const o = p.clone();
		for ( let i = 0; i < dirs; i ++ ) {

			const a = ( i / dirs ) * Math.PI * 2;
			const d = o.clone().set( Math.sin( a ), 0.35, Math.cos( a ) ).normalize();
			if ( world.collision.raycast( o, d, 90 ) ) hits ++;

		}

		res.hookTargets = `${hits}/${dirs}`;

		// Время кадра физики с реальной геометрией: 2 секунды полёта в режиме Полёт
		const input = window.__game.input;
		sim.setMode( 'flight' );
		input.hands[ 1 ].trigger = 1;
		input.hands[ 1 ].aim.set( 0.3, 0.15, - 1 ).normalize();
		const t0 = performance.now();
		for ( let i = 0; i < 144; i ++ ) sim.step( input, 1 / 72 );
		res.physicsMsPerFrame = +( ( performance.now() - t0 ) / 144 ).toFixed( 3 );
		res.afterFlight = [ p.x, p.y, p.z ].map( ( v ) => +v.toFixed( 1 ) );
		res.speedKmh = Math.round( sim.player.vel.length() * 3.6 );
		input.hands[ 1 ].trigger = 0;
		sim.respawn();
		return res;

	} );
	console.log( report );

	// Скриншоты: со старта и вниз
	for ( const v of [ { name: 'spawn', yaw: 0, pitch: - 0.1 }, { name: 'look-down', yaw: 0.8, pitch: - 0.6 } ] ) {

		await page.evaluate( ( v ) => {

			window.__game.forceView = v;

		}, v );
		await new Promise( ( r ) => setTimeout( r, 600 ) );
		await page.screenshot( { path: `${outDir}/${w}-${v.name}.png` } );

	}

	// Вид сверху над картой
	await page.evaluate( () => {

		const g = window.__game;
		g.sim.player.pos.y += 250;
		g.forceView = { yaw: 0.3, pitch: - 0.55 };

	} );
	await new Promise( ( r ) => setTimeout( r, 1500 ) );
	await page.screenshot( { path: `${outDir}/${w}-aerial.png` } );

	if ( errors.length ) {

		failed = true;
		console.log( 'ОШИБКИ:\n' + errors.join( '\n' ) );

	} else console.log( 'ошибок в консоли нет' );

	await page.close();

}

await browser.close();
process.exit( failed ? 1 : 0 );
