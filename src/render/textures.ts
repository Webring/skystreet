import * as THREE from 'three';

// Процедурные текстуры фасадов. Один тайл = 4 пролёта × 4 этажа.
// Основа светлая — цвет здания задаётся цветом вершин (умножение).

export const TEX_BAYS = 4;
export const TEX_FLOORS = 4;
export const BAY_WIDTH = 3.2;

type Rng = () => number;

const S = 512;
const CELL = S / 4;

function rng( seed: number ) {

	let s = seed >>> 0 || 1;
	return () => ( s = ( s * 16807 ) % 2147483647 ) / 2147483647;

}

function makeCanvas( size = S ): [ HTMLCanvasElement, CanvasRenderingContext2D ] {

	const c = document.createElement( 'canvas' );
	c.width = c.height = size;
	return [ c, c.getContext( '2d' )! ];

}

function noise( ctx: CanvasRenderingContext2D, size: number, amount: number, r: Rng ) {

	const img = ctx.getImageData( 0, 0, size, size );
	const d = img.data;
	for ( let i = 0; i < d.length; i += 4 ) {

		const n = ( r() - 0.5 ) * amount;
		d[ i ] += n; d[ i + 1 ] += n; d[ i + 2 ] += n;

	}

	ctx.putImageData( img, 0, 0 );

}

function glass( ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: Rng, curtains = true ) {

	const g = ctx.createLinearGradient( x, y, x + w, y + h );
	const base = 40 + r() * 30;
	g.addColorStop( 0, `rgb(${base + 30},${base + 45},${base + 60})` );
	g.addColorStop( 0.5, `rgb(${base},${base + 10},${base + 22})` );
	g.addColorStop( 1, `rgb(${base + 15},${base + 25},${base + 40})` );
	ctx.fillStyle = g;
	ctx.fillRect( x, y, w, h );
	if ( curtains && r() < 0.45 ) {

		const cw = w * ( 0.2 + r() * 0.3 );
		const tones = [ '#d8cdb5', '#c9b8a0', '#e6e0d0', '#b8a58a', '#d0c0c8' ];
		ctx.fillStyle = tones[ Math.floor( r() * tones.length ) ];
		ctx.globalAlpha = 0.75;
		ctx.fillRect( r() < 0.5 ? x : x + w - cw, y, cw, h );
		ctx.globalAlpha = 1;

	}

	// переплёт
	ctx.fillStyle = 'rgba(245,245,240,0.95)';
	ctx.fillRect( x + w * 0.48, y, Math.max( 2, w * 0.04 ), h );
	ctx.fillRect( x, y + h * 0.3, w * 0.48, Math.max( 2, h * 0.035 ) );

}

function frame( ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, t = 3, color = '#f4f2ec' ) {

	ctx.fillStyle = color;
	ctx.fillRect( x - t, y - t, w + 2 * t, h + 2 * t );

}

// 0 — панельный дом
function panel( ctx: CanvasRenderingContext2D, r: Rng ) {

	ctx.fillStyle = '#f2f0ea';
	ctx.fillRect( 0, 0, S, S );
	noise( ctx, S, 14, r );
	for ( let fy = 0; fy < 4; fy ++ ) for ( let bx = 0; bx < 4; bx ++ ) {

		const x0 = bx * CELL, y0 = fy * CELL;
		// швы панелей
		ctx.fillStyle = 'rgba(90,85,80,0.35)';
		ctx.fillRect( x0, y0, CELL, 2 );
		ctx.fillRect( x0, y0, 2, CELL );
		const balcony = bx === 1 || ( bx === 3 && fy % 2 === 0 );
		const wx = x0 + CELL * 0.2, wy = y0 + CELL * 0.22, ww = CELL * 0.6, wh = CELL * 0.48;
		if ( balcony ) {

			// лоджия: тёмная ниша + экран ограждения
			ctx.fillStyle = 'rgb(70,70,72)';
			ctx.fillRect( x0 + CELL * 0.08, y0 + CELL * 0.12, CELL * 0.84, CELL * 0.8 );
			glass( ctx, x0 + CELL * 0.14, y0 + CELL * 0.16, CELL * 0.72, CELL * 0.45, r );
			ctx.fillStyle = r() < 0.5 ? '#e9e6dc' : '#d9d2c2';
			ctx.fillRect( x0 + CELL * 0.06, y0 + CELL * 0.6, CELL * 0.88, CELL * 0.34 );
			ctx.fillStyle = 'rgba(0,0,0,0.12)';
			ctx.fillRect( x0 + CELL * 0.06, y0 + CELL * 0.6, CELL * 0.88, 3 );

		} else {

			frame( ctx, wx, wy, ww, wh );
			glass( ctx, wx, wy, ww, wh, r );

		}

	}

}

// 1 — кирпич
function brick( ctx: CanvasRenderingContext2D, r: Rng ) {

	ctx.fillStyle = '#ffffff';
	ctx.fillRect( 0, 0, S, S );
	for ( let y = 0; y < S; y += 8 ) {

		ctx.fillStyle = 'rgba(0,0,0,0.16)';
		ctx.fillRect( 0, y, S, 1.5 );
		const off = ( y / 8 ) % 2 ? 0 : 8;
		for ( let x = off; x < S; x += 16 ) ctx.fillRect( x, y, 1.5, 8 );

	}

	noise( ctx, S, 26, r );
	for ( let fy = 0; fy < 4; fy ++ ) for ( let bx = 0; bx < 4; bx ++ ) {

		const x0 = bx * CELL, y0 = fy * CELL;
		const wx = x0 + CELL * 0.25, wy = y0 + CELL * 0.2, ww = CELL * 0.5, wh = CELL * 0.55;
		ctx.fillStyle = 'rgba(0,0,0,0.18)';
		ctx.fillRect( wx - 6, wy + wh + 3, ww + 12, 5 );
		frame( ctx, wx, wy, ww, wh, 3 );
		glass( ctx, wx, wy, ww, wh, r );

	}

}

// 2 — штукатурка («сталинка»/административное)
function plaster( ctx: CanvasRenderingContext2D, r: Rng ) {

	ctx.fillStyle = '#fbf8f0';
	ctx.fillRect( 0, 0, S, S );
	noise( ctx, S, 10, r );
	for ( let fy = 0; fy < 4; fy ++ ) {

		ctx.fillStyle = 'rgba(255,255,255,0.7)';
		ctx.fillRect( 0, fy * CELL + CELL - 6, S, 4 );
		ctx.fillStyle = 'rgba(0,0,0,0.1)';
		ctx.fillRect( 0, fy * CELL + CELL - 2, S, 2 );
		for ( let bx = 0; bx < 4; bx ++ ) {

			const x0 = bx * CELL, y0 = fy * CELL;
			// пилястры
			ctx.fillStyle = 'rgba(0,0,0,0.06)';
			ctx.fillRect( x0, y0, 6, CELL );
			const wx = x0 + CELL * 0.27, wy = y0 + CELL * 0.14, ww = CELL * 0.46, wh = CELL * 0.66;
			ctx.fillStyle = 'rgba(255,255,255,0.8)';
			ctx.fillRect( wx - 8, wy - 10, ww + 16, 6 );
			frame( ctx, wx, wy, ww, wh, 4, '#efeadc' );
			glass( ctx, wx, wy, ww, wh, r );

		}

	}

}

// 3 — стеклянный фасад
function curtainWall( ctx: CanvasRenderingContext2D, r: Rng ) {

	for ( let fy = 0; fy < 4; fy ++ ) for ( let bx = 0; bx < 4; bx ++ ) {

		const x0 = bx * CELL, y0 = fy * CELL;
		const g = ctx.createLinearGradient( x0, y0, x0 + CELL, y0 + CELL );
		const b = 150 + r() * 40;
		g.addColorStop( 0, `rgb(${b},${b + 15},${b + 30})` );
		g.addColorStop( 1, `rgb(${b - 50},${b - 35},${b - 15})` );
		ctx.fillStyle = g;
		ctx.fillRect( x0, y0, CELL, CELL );

	}

	ctx.fillStyle = 'rgba(60,64,70,0.9)';
	for ( let i = 0; i <= 8; i ++ ) ctx.fillRect( i * ( S / 8 ) - 2, 0, 4, S );
	for ( let fy = 0; fy < 4; fy ++ ) {

		ctx.fillStyle = 'rgba(50,54,60,0.85)';
		ctx.fillRect( 0, fy * CELL + CELL * 0.82, S, CELL * 0.18 );

	}

}

// 4 — промзона/гаражи: профлист и ленточные окна сверху
function industrial( ctx: CanvasRenderingContext2D, r: Rng ) {

	ctx.fillStyle = '#f0f0ec';
	ctx.fillRect( 0, 0, S, S );
	for ( let x = 0; x < S; x += 10 ) {

		ctx.fillStyle = 'rgba(0,0,0,0.10)';
		ctx.fillRect( x, 0, 3, S );
		ctx.fillStyle = 'rgba(255,255,255,0.35)';
		ctx.fillRect( x + 4, 0, 2, S );

	}

	noise( ctx, S, 16, r );
	for ( let fy = 0; fy < 4; fy ++ ) {

		if ( fy % 2 ) continue;
		for ( let bx = 0; bx < 4; bx ++ ) {

			if ( r() < 0.35 ) continue;
			const x0 = bx * CELL, y0 = fy * CELL;
			glass( ctx, x0 + CELL * 0.08, y0 + CELL * 0.15, CELL * 0.84, CELL * 0.28, r, false );

		}

	}

}

// 5 — частный дом: сайдинг/доски
function house( ctx: CanvasRenderingContext2D, r: Rng ) {

	ctx.fillStyle = '#fbf7ee';
	ctx.fillRect( 0, 0, S, S );
	for ( let y = 0; y < S; y += 9 ) {

		ctx.fillStyle = 'rgba(0,0,0,0.13)';
		ctx.fillRect( 0, y, S, 2 );

	}

	noise( ctx, S, 18, r );
	for ( let fy = 0; fy < 4; fy ++ ) for ( let bx = 0; bx < 4; bx += 2 ) {

		const x0 = ( bx + 0.5 ) * CELL, y0 = fy * CELL;
		const wx = x0 + CELL * 0.2, wy = y0 + CELL * 0.25, ww = CELL * 0.55, wh = CELL * 0.5;
		frame( ctx, wx, wy, ww, wh, 6, '#f7f3e8' );
		glass( ctx, wx, wy, ww, wh, r );

	}

}

const GENERATORS = [ panel, brick, plaster, curtainWall, industrial, house ];

export function makeFacadeTexture( style: number, anisotropy = 4 ) {

	const [ c, ctx ] = makeCanvas();
	GENERATORS[ style ]( ctx, rng( 1234 + style * 777 ) );
	const tex = new THREE.CanvasTexture( c );
	tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = anisotropy;
	return tex;

}

// Плоская крыша: битум/гравий
export function makeRoofTexture( anisotropy = 4 ) {

	const [ c, ctx ] = makeCanvas( 256 );
	const r = rng( 99 );
	ctx.fillStyle = '#d0d0cc';
	ctx.fillRect( 0, 0, 256, 256 );
	noise( ctx, 256, 40, r );
	// пятна битума и заплатки
	for ( let i = 0; i < 18; i ++ ) {

		ctx.fillStyle = `rgba(0,0,0,${0.04 + r() * 0.06})`;
		ctx.beginPath();
		ctx.ellipse( r() * 256, r() * 256, 10 + r() * 40, 8 + r() * 30, r() * 3, 0, Math.PI * 2 );
		ctx.fill();

	}

	const tex = new THREE.CanvasTexture( c );
	tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = anisotropy;
	return tex;

}

// Земля тестового города: асфальт, разметка, тротуары, газоны
export function makeTestGroundTexture( blockSize: number, streetWidth: number, anisotropy = 8 ) {

	const size = 1024;
	const [ c, ctx ] = makeCanvas( size );
	const r = rng( 7 );
	const period = blockSize + streetWidth;
	const k = size / period;
	ctx.fillStyle = '#4a4c50';
	ctx.fillRect( 0, 0, size, size );
	noise( ctx, size, 18, r );
	const sw = streetWidth * k;
	const bs = blockSize * k;
	// тротуар
	ctx.fillStyle = '#9a9890';
	ctx.fillRect( sw / 2 - 3 * k, sw / 2 - 3 * k, bs + 6 * k, bs + 6 * k );
	// газон внутри квартала
	ctx.fillStyle = '#5f7a45';
	ctx.fillRect( sw / 2, sw / 2, bs, bs );
	// разметка
	ctx.fillStyle = 'rgba(240,240,230,0.8)';
	for ( let t = 0; t < size; t += 6 * k ) {

		ctx.fillRect( t, size - 1 * k, 3 * k, 0.25 * k );
		ctx.fillRect( size - 1 * k, t, 0.25 * k, 3 * k );

	}

	const tex = new THREE.CanvasTexture( c );
	tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = anisotropy;
	tex.userData = { period };
	return tex;

}
