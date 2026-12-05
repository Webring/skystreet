// Скриншоты для README из тестового города: чистый кадр без HUD, прицела и табличек.
// CHROME=/путь/к/chrome-headless-shell bun tools/readme-shots.ts https://localhost:5173
// Пишет docs/img/*.jpg (1600×900).
import puppeteer from 'puppeteer-core';

// Код в page.evaluate выполняется в браузере и работает с внутренностями игры (window.__game) — там без строгих типов
declare const window: Window & { __game: any; __ready?: boolean };
const base = process.argv[ 2 ] || 'https://localhost:5173';
const out = process.env.SHOTS || 'docs/img';
const only = process.argv.slice( 3 );
const browser = await puppeteer.launch( { executablePath: process.env.CHROME, headless: true, acceptInsecureCerts: true, args: [ '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist' ] } );
const page = await browser.newPage();
await page.setViewport( { width: 1600, height: 900 } );
const errors = [];
page.on( 'pageerror', ( e ) => errors.push( ( e as Error ).message ) );
page.on( 'console', ( m ) => {

	if ( m.type() === 'error' ) errors.push( m.text() );

} );
// функция выполняется в браузере (с window.__game), результат — что угодно
const ev = ( fn: ( arg?: any ) => unknown, arg?: unknown ): Promise<any> => page.evaluate( fn, arg );
const wait = ( ms ) => ev( ( n ) => window.__game.advance( n ), Math.max( 1, Math.round( ms / 1000 * 72 ) ) );
const settle = () => new Promise( ( r ) => setTimeout( r, 500 ) );
const want = ( name ) => ! only.length || only.includes( name );

async function shot( name ) {

	await ev( () => {

		const g = window.__game;
		document.getElementById( 'hud' ).hidden = true;
		document.getElementById( 'cross' ).hidden = true;
		const r = document.getElementById( 'radar' );
		if ( r ) r.hidden = true;
		g.banner.timer = 0; // в ручном режиме табличка спрячется на следующей отрисовке

	} );
	await settle();
	await page.screenshot( { path: `${out}/${name}.jpg`, type: 'jpeg', quality: 86 } );
	console.log( 'снято', name );

}

// Камера со стороны: rig в точку from, взгляд в точку at
const look = ( from, at ) => ev( ( [ f, a ] ) => {

	const g = window.__game;
	g.rig.position.set( ...f );
	g.rig.quaternion.identity();
	g.camera.position.set( 0, 0, 0 );
	g.camera.lookAt( ...a );
	g.camera.updateMatrixWorld( true );

}, [ from, at ] );

const reset = () => ev( () => {

	const g = window.__game;
	g.desktop.keys.clear();
	g.desktop.buttons.clear();
	g.forceView = null;
	if ( g.seated ) g.exitVehicle();
	g.vehicles.list.slice().forEach( ( v ) => g.vehicles.remove?.( v ) );
	g.sim.respawn();

} );

await page.goto( `${base}/?world=test`, { waitUntil: 'load' } );
await page.waitForFunction( () => window.__game?.sim && document.fonts.status === 'loaded', { timeout: 60000 } );

// Стартовая страница (интерфейс)
if ( want( 'menu' ) ) {

	await ev( () => {

		const b = document.getElementById( 'enter-vr' ) as HTMLButtonElement;
		b.disabled = false;
		b.removeAttribute( 'title' );

	} );
	await settle();
	await page.screenshot( { path: `${out}/menu.jpg`, type: 'jpeg', quality: 88 } );
	console.log( 'снято menu' );

}

await ev( () => {

	const g = window.__game;
	g.setPlaying( true );
	g.manual = true;

} );
await wait( 200 );

// Ночной страж: планирование на плаще вдоль проспекта, камера сзади-сверху
if ( want( 'glide' ) ) {

	await reset();
	await ev( () => {

		const g = window.__game, sim = g.sim;
		sim.setMode( 'bat' );
		sim.player.pos.set( 0, 150, 260 );
		sim.player.vel.set( 0, - 2, - 24 );
		g.forceView = { yaw: 0, pitch: - 0.2 };
		g.desktop.keys.add( 'ShiftLeft' );

	} );
	await wait( 1800 );
	const p = await ev( () => window.__game.sim.player.pos.toArray() );
	await look( [ p[ 0 ] + 1.4, p[ 1 ] + 2.6, p[ 2 ] + 4.6 ], [ p[ 0 ] - 0.3, p[ 1 ] - 5, p[ 2 ] - 16 ] );
	await shot( 'glide' );

}

// Аэромобиль: крылья выдвинуты, летит над улицей
if ( want( 'flycar' ) ) {

	await reset();
	await ev( () => window.__game.menuAction( 'spawn:flycar' ) );
	await ev( () => {

		const g = window.__game;
		g.seated.place( new g.camera.position.constructor( 0, 0.8, 300 ), 0 );
		g.desktop.keys.add( 'KeyW' );

	} );
	await wait( 4000 );
	await ev( () => window.__game.desktop.keys.delete( 'KeyW' ) );
	await ev( () => window.__game.desktop.keys.add( 'KeyF' ) );
	await wait( 100 );
	await ev( () => window.__game.desktop.keys.delete( 'KeyF' ) );
	await wait( 1500 );
	await ev( () => window.__game.desktop.keys.add( 'ShiftLeft' ) );
	await wait( 1500 );
	await ev( () => window.__game.desktop.keys.add( 'KeyS' ) );
	await wait( 1300 );
	await ev( () => window.__game.desktop.keys.delete( 'KeyS' ) );
	await wait( 2500 );
	const p = await ev( () => window.__game.seated.phys.pos.toArray() );
	await look( [ p[ 0 ] - 7, p[ 1 ] + 2.2, p[ 2 ] - 9 ], [ p[ 0 ], p[ 1 ] - 0.3, p[ 2 ] + 1 ] );
	await shot( 'flycar' );

}

// Самолёт: вид из кабины в небе — приборы и город внизу
if ( want( 'cockpit' ) ) {

	await reset();
	await ev( () => window.__game.menuAction( 'spawn:plane-air' ) );
	await wait( 2500 );
	await ev( () => {

		const g = window.__game;
		g.desktop.pitch = - 0.16;
		g.desktop.yaw = 0;

	} );
	await wait( 300 );
	await shot( 'cockpit' );

}

// Разведчик: два гарпуна в стенах небоскрёбов, вид от первого лица
if ( want( 'scout' ) ) {

	await reset();
	await ev( () => {

		const g = window.__game, sim = g.sim;
		sim.setMode( 'odm' );
		sim.player.pos.set( 0, 60, 60 );
		sim.player.vel.set( 0, 0, - 18 );
		g.forceView = { yaw: 0.35, pitch: 0.15 };

	} );
	await wait( 50 );
	await ev( () => window.__game.desktop.buttons.add( 0 ) );
	await wait( 50 );
	await ev( () => {

		window.__game.forceView = { yaw: - 0.35, pitch: 0.15 };

	} );
	await wait( 50 );
	await ev( () => window.__game.desktop.buttons.add( 2 ) );
	await wait( 900 );
	await ev( () => {

		window.__game.forceView = { yaw: 0, pitch: 0.05 };

	} );
	await wait( 300 );
	await shot( 'scout' );

}

console.log( errors.length ? 'ОШИБКИ:\n' + errors.join( '\n' ) : 'ошибок нет' );
await browser.close();
