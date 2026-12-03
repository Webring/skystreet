import { makeFrame, type Manifest, type Origin, type RemoteSource } from './format.ts';

export const ESRI = {
	url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
	attribution: 'Спутник: Esri, Maxar, Earthstar Geographics',
};

const fillUrl = ( t: string, z: number, x: number, y: number ) => t.replace( '{z}', `${z}` ).replace( '{x}', `${x}` ).replace( '{y}', `${y}` );

const same = ( a: Uint8Array, b: Uint8Array ) => a.length === b.length && a.every( ( v, i ) => v === b[ i ] );

// Уровень, на котором вся карта ≤ maxPx пикселей (подложка)
export function overviewZoom( manifest: Pick<Manifest, 'origin' | 'bounds'>, maxPx = 4096, tilePx = 256 ) {

	const frame = makeFrame( manifest.origin );
	let z = 0;
	while ( z < 22 && ( manifest.bounds.size / frame.tileSize( z + 1 ) ) * tilePx <= maxPx * 1.02 ) z ++;
	return z;

}

// До какого уровня сервер отдаёт настоящие снимки над центром карты. Выше обычно заглушка
// («Map data not yet available» у Esri) или 404: сравниваем с тайлом z22, который заведомо заглушка.
export async function probeMaxZoom( url: string, origin: Origin, { from = 17, to = 21 } = {} ) {

	const get = async ( z: number ) => {

		const n = 2 ** z, lat = origin.lat * Math.PI / 180;
		const x = Math.floor( ( ( origin.lon + 180 ) / 360 ) * n ), y = Math.floor( ( ( 1 - Math.asinh( Math.tan( lat ) ) / Math.PI ) / 2 ) * n );
		try {

			const res = await fetch( fillUrl( url, z, x, y ), { signal: AbortSignal.timeout( 20000 ) } );
			return res.ok ? new Uint8Array( await res.arrayBuffer() ) : null;

		} catch ( e ) {

			return null;

		}

	};

	const stub = await get( 22 );
	let best = from;
	for ( let z = from + 1; z <= to; z ++ ) {

		const b = await get( z );
		if ( ! b || b.length < 200 || ( stub && ( same( b, stub ) || ( b.length === stub.length && b.length < 6000 ) ) ) ) break;
		best = z;

	}

	return best;

}

// Источник спутника по ссылке для манифеста: подложка — обзорный уровень, у камеры — maxzoom ('auto' — проверить сервер)
export async function remoteEntry(
	manifest: Pick<Manifest, 'origin' | 'bounds'>,
	{ url, attribution = '', zoom, maxzoom = 'auto', tileSize = 256 }: { url: string; attribution?: string; zoom?: number; maxzoom?: number | string; tileSize?: number },
) {

	const z = zoom ?? overviewZoom( manifest );
	let mz = maxzoom === 'auto' ? await probeMaxZoom( url, manifest.origin, { from: z } ) : + maxzoom;
	if ( ! Number.isInteger( mz ) || mz < z ) mz = z;
	const e: RemoteSource = { type: 'remote', url, zoom: z };
	if ( mz > z ) e.maxzoom = mz;
	if ( tileSize !== 256 ) e.tileSize = tileSize;
	if ( attribution ) e.attribution = attribution;
	return e;

}
