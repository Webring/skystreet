import * as THREE from 'three';
import type { Flymap } from './flymap/package.ts';
import type { Frame, Rect } from './flymap/format.ts';

// Спутниковая подложка из XYZ-тайлов (EPSG:3857): из пакета .flymap («tiles») или из сети («remote»).
// Тайлы склеиваются на canvas ровно по квадрату карты (или его куску — для детализации у камеры).
// Тайлы из сети (Esri) не сохраняются на диск — так требуют условия Esri.

export const ESRI = {
	url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
	attribution: 'Спутник: Esri, Maxar, Earthstar Geographics',
};

const fill = ( t: string, z: number, x: number, y: number ) => t.replace( '{z}', `${z}` ).replace( '{x}', `${x}` ).replace( '{y}', `${y}` );

// Источник тайлов: из пакета или из сети
export interface TileSource {
	kind: 'tiles' | 'remote';
	minzoom: number;
	maxzoom: number;
	tileSize: number;
	attribution: string;
	get( z: number, x: number, y: number ): Promise<Blob | null>;
}

export function imagerySources( pkg: Pick<Flymap, 'manifest' | 'tile'> ): TileSource[] {

	return ( pkg.manifest.imagery || [] ).map( ( im ): TileSource => im.type === 'tiles' ? {
		kind: 'tiles',
		minzoom: im.minzoom,
		maxzoom: im.maxzoom,
		tileSize: im.tileSize || 256,
		attribution: im.attribution || '',
		get: ( z: number, x: number, y: number ) => pkg.tile( im, z, x, y ),
	} : {
		kind: 'remote',
		minzoom: im.zoom,
		maxzoom: im.maxzoom ?? im.zoom, // подробнее zoom — только у камеры
		tileSize: im.tileSize || 256,
		attribution: im.attribution || '',
		get: async ( z: number, x: number, y: number ) => {

			const res = await fetch( fill( im.url, z, x, y ) );
			return res.ok ? res.blob() : null;

		},
	} );

}

// Самый подробный уровень, при котором квадрат sizeM укладывается в maxPx пикселей
export function chooseZoom( src: Pick<TileSource, 'minzoom' | 'maxzoom' | 'tileSize'>, frame: Frame, sizeM: number, maxPx: number ) {

	for ( let z = src.maxzoom; z > src.minzoom; z -- ) if ( ( sizeM / frame.tileSize( z ) ) * src.tileSize <= maxPx * 1.02 ) return z;
	return src.minzoom;

}

const pow2 = ( v: number ) => 2 ** Math.ceil( Math.log2( Math.max( 1, v ) ) );

// Склеить тайлы уровня z по квадрату rect { minX, minZ, size } (локальные метры) на canvas.
// Нет тайла — берём кусок родителя (до 4 уровней вверх). Возвращает { canvas, z, failed, total }.
export async function composeImagery(
	src: TileSource, frame: Frame, rect: Rect,
	{ maxPx = 4096, zoom, onProgress, workers = 6 }: { maxPx?: number; zoom?: number; onProgress?: ( f: number ) => void; workers?: number } = {},
) {

	const z = zoom ?? chooseZoom( src, frame, rect.size, maxPx );
	const ts = src.tileSize;
	const S = Math.min( maxPx, pow2( ( rect.size / frame.tileSize( z ) ) * ts ) );
	const canvas = document.createElement( 'canvas' );
	canvas.width = canvas.height = S;
	const ctx = canvas.getContext( '2d' )!;
	ctx.fillStyle = '#6b7360';
	ctx.fillRect( 0, 0, S, S );
	ctx.imageSmoothingQuality = 'high';

	const r = frame.tileRange( z, rect.minX, rect.minZ, rect.minX + rect.size, rect.minZ + rect.size );
	const jobs: [ number, number ][] = [];
	for ( let y = r.y0; y <= r.y1; y ++ ) for ( let x = r.x0; x <= r.x1; x ++ ) jobs.push( [ x, y ] );
	const total = jobs.length;
	const parents = new Map<string, Promise<ImageBitmap | null>>(); // общий родитель для соседних пропавших тайлов — грузим один раз
	const getBitmap = ( zz: number, x: number, y: number ) => {

		const key = `${zz}/${x}/${y}`;
		if ( ! parents.has( key ) ) parents.set( key, src.get( zz, x, y ).then( ( b ) => b ? createImageBitmap( b ) : null ).catch( () => null ) );
		return parents.get( key )!;

	};

	let done = 0, failed = 0;
	const worker = async () => {

		while ( jobs.length ) {

			const [ x, y ] = jobs.shift()!;
			let bmp: ImageBitmap | null = null, k = 0;
			try {

				const b = await src.get( z, x, y );
				bmp = b ? await createImageBitmap( b ) : null;

			} catch ( e ) {

				bmp = null;

			}

			while ( ! bmp && k < 4 && z - k > Math.max( 0, src.minzoom - 4 ) ) {

				k ++;
				bmp = await getBitmap( z - k, x >> k, y >> k );

			}

			const t = frame.tileRect( z, x, y );
			const dx = ( ( t.minX - rect.minX ) / rect.size ) * S, dy = ( ( t.minZ - rect.minZ ) / rect.size ) * S, dw = ( t.size / rect.size ) * S;
			const x0 = Math.floor( dx ), y0 = Math.floor( dy ), w = Math.ceil( dx + dw ) - x0, h = Math.ceil( dy + dw ) - y0;
			if ( bmp && k === 0 ) {

				ctx.drawImage( bmp, x0, y0, w, h );
				bmp.close?.();

			} else if ( bmp ) {

				// кусок родительского тайла: 1/2^k его стороны
				const n = 2 ** k, sw = bmp.width / n;
				ctx.drawImage( bmp, ( x % n ) * sw, ( y % n ) * sw, sw, sw, x0, y0, w, h );

			} else failed ++;

			done ++;
			onProgress?.( done / total );

		}

	};

	await Promise.all( Array.from( { length: workers }, worker ) );
	for ( const p of parents.values() ) p.then( ( b ) => b?.close?.() );
	return { canvas, z, failed, total };

}

export function canvasTexture( canvas: HTMLCanvasElement, anisotropy = 8 ) {

	const tex = new THREE.CanvasTexture( canvas );
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.anisotropy = anisotropy;
	return tex;

}

// Подложка на всю карту: первый источник, у которого загрузилось больше половины тайлов
export async function loadGroundImagery(
	sources: TileSource[], frame: Frame, bounds: Rect,
	{ maxPx = 4096, anisotropy = 8, onProgress }: { maxPx?: number; anisotropy?: number; onProgress?: ( f: number ) => void } = {},
) {

	for ( const src of sources ) {

		const res = await composeImagery( src, frame, bounds, { maxPx, onProgress, workers: src.kind === 'remote' ? 8 : 6 } );
		if ( res.failed <= res.total * 0.5 ) {

			const tex = canvasTexture( res.canvas, anisotropy );
			tex.userData.failed = res.failed;
			return { texture: tex, source: src, z: res.z };

		}

	}

	return null;

}
