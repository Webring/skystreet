// Скриншоты моделей из tools/models.html (без шлема): bun tools/models-shot.ts https://localhost:5173 odm holster plane
import puppeteer from 'puppeteer-core';

// Код в page.evaluate выполняется в браузере и работает с внутренностями игры (window.__game) — там без строгих типов
declare const window: Window & { __game: any; __ready?: boolean };
const [ base = 'https://localhost:5173', ...views ] = process.argv.slice( 2 );
const out = process.env.SHOTS || 'tools/shots';
const browser = await puppeteer.launch( { executablePath: process.env.CHROME, headless: true, acceptInsecureCerts: true, args: [ '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist' ] } );
const page = await browser.newPage();
await page.setViewport( { width: 900, height: 700 } );
const errors = [];
page.on( 'pageerror', ( e ) => errors.push( ( e as Error ).message ) );
page.on( 'console', ( m ) => { if ( m.type() === 'error' ) errors.push( m.text() ); } );
for ( const v of views.length ? views : [ 'odm', 'odm-fp', 'holster', 'plane', 'plane-side' ] ) {

	const [ name, query = '' ] = v.split( '?' );
	await page.goto( `${base}/tools/models.html?view=${name}${query ? '&' + query : ''}`, { waitUntil: 'load' } );
	await page.waitForFunction( () => window.__ready, { timeout: 30000 } );
	const file = `${out}/model-${name}${query ? '-' + query.replace( /[^a-z0-9]+/gi, '' ) : ''}.png`;
	await page.screenshot( { path: file } );
	console.log( file );

}

if ( errors.length ) console.log( 'ошибки:', errors );
await browser.close();
