// Значки игры из src/icons/favicon.svg: favicon.ico (16, 32, 48 пикс) для старых браузеров
// и apple-touch-icon.png (180 пикс, без скругления — iOS скругляет сам).
// Перерисовать после правки SVG: CHROME=/путь/к/chrome-headless-shell bun tools/icons.ts
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const DIR = 'src/icons';
const svg = fs.readFileSync( `${DIR}/favicon.svg`, 'utf8' );
const browser = await puppeteer.launch( { executablePath: process.env.CHROME, headless: true } );
const page = await browser.newPage();

async function png( source: string, size: number ) {

	await page.setViewport( { width: size, height: size } );
	await page.setContent( `<style>html,body{margin:0;background:transparent}img{display:block;width:${size}px;height:${size}px}</style>` +
		`<img src="data:image/svg+xml;base64,${Buffer.from( source ).toString( 'base64' )}">` );
	await page.waitForFunction( () => document.images[ 0 ].complete );
	return Buffer.from( await page.screenshot( { omitBackground: true, type: 'png' } ) );

}

// ICO: каталог и картинки PNG внутри (такие ICO понимают все браузеры)
function ico( images: { size: number; data: Buffer }[] ) {

	const head = Buffer.alloc( 6 + 16 * images.length );
	head.writeUInt16LE( 1, 2 ); // тип: значок
	head.writeUInt16LE( images.length, 4 );
	let offset = head.length;
	images.forEach( ( { size, data }, i ) => {

		const e = 6 + i * 16;
		head.writeUInt8( size, e );
		head.writeUInt8( size, e + 1 );
		head.writeUInt16LE( 1, e + 4 ); // плоскости
		head.writeUInt16LE( 32, e + 6 ); // бит на пиксель
		head.writeUInt32LE( data.length, e + 8 );
		head.writeUInt32LE( offset, e + 12 );
		offset += data.length;

	} );
	return Buffer.concat( [ head, ...images.map( ( im ) => im.data ) ] );

}

const images = [];
for ( const size of [ 16, 32, 48 ] ) images.push( { size, data: await png( svg, size ) } );
fs.writeFileSync( `${DIR}/favicon.ico`, ico( images ) );
fs.writeFileSync( `${DIR}/apple-touch-icon.png`, await png( svg.replace( 'rx="14"', 'rx="0"' ), 180 ) );
await browser.close();
for ( const f of [ 'favicon.ico', 'apple-touch-icon.png' ] ) console.log( `${DIR}/${f}  ${( fs.statSync( `${DIR}/${f}` ).size / 1024 ).toFixed( 1 )} КБ` );
