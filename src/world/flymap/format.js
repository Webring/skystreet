// Формат карты .flymap (версия 1) — общие правила для игры (браузер) и скриптов (Node).
// Полное описание: docs/flymap.md. Здесь: проверка manifest.json, система координат карты,
// пересчёт тайлов спутника (EPSG:3857, XYZ) в локальные метры.

export const FORMAT = 'flymap';
export const VERSION = 1;
export const MANIFEST = 'manifest.json';
export const RESERVED_IDS = [ 'test' ]; // встроенная карта игры
export const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const R = 6378137; // радиус сферы Web Mercator
const D2R = Math.PI / 180;
const HALF = Math.PI * R; // половина ширины мира в метрах EPSG:3857

// Локальная система карты «mercator-local»: x — на восток, z — на юг (север = −z), y — вверх, метры.
// x = (X − X0)·cos φ0, z = −(Y − Y0)·cos φ0, где X, Y — EPSG:3857 точки, X0, Y0 — начала (origin).
// Масштаб одинаков по обеим осям, поэтому XYZ-тайлы спутника — ровные квадраты в локальных метрах.
export function makeFrame( origin ) {

	const s = Math.cos( origin.lat * D2R );
	const mercX = ( lon ) => R * lon * D2R;
	const mercY = ( lat ) => R * Math.log( Math.tan( Math.PI / 4 + ( lat * D2R ) / 2 ) );
	const X0 = mercX( origin.lon ), Y0 = mercY( origin.lat );
	const tileM = ( z ) => ( 2 * HALF ) / 2 ** z; // сторона тайла в метрах EPSG:3857

	return {
		scale: s,
		toLocal( lat, lon ) {

			return [ ( mercX( lon ) - X0 ) * s, - ( mercY( lat ) - Y0 ) * s ];

		},
		toLatLon( x, z ) {

			const X = x / s + X0, Y = Y0 - z / s;
			return [ ( 2 * Math.atan( Math.exp( Y / R ) ) - Math.PI / 2 ) / D2R, X / R / D2R ];

		},
		// сторона тайла уровня z в локальных метрах
		tileSize( z ) {

			return tileM( z ) * s;

		},
		// метров на пиксель на уровне z (тайл tilePx пикселей)
		metersPerPixel( z, tilePx = 256 ) {

			return ( tileM( z ) * s ) / tilePx;

		},
		// квадрат тайла (z, x, y) в локальных метрах
		tileRect( z, x, y ) {

			const T = tileM( z );
			return { minX: ( - HALF + x * T - X0 ) * s, minZ: - ( HALF - y * T - Y0 ) * s, size: T * s };

		},
		// какие тайлы уровня z задевают прямоугольник (включительно)
		tileRange( z, minX, minZ, maxX, maxZ ) {

			const T = tileM( z ), n = 2 ** z;
			const tx = ( x ) => ( x / s + X0 + HALF ) / T;
			const ty = ( zz ) => ( HALF - ( Y0 - zz / s ) ) / T;
			const clamp = ( v ) => Math.max( 0, Math.min( n - 1, v ) );
			return {
				x0: clamp( Math.floor( tx( minX ) ) ), x1: clamp( Math.ceil( tx( maxX ) ) - 1 ),
				y0: clamp( Math.floor( ty( minZ ) ) ), y1: clamp( Math.ceil( ty( maxZ ) ) - 1 ),
			};

		},
	};

}

// Путь к тайлу по шаблону imagery/{z}/{x}/{y}.jpg; scheme 'tms' — ось y снизу вверх (как у gdal2tiles)
export function tilePath( template, z, x, y, scheme = 'xyz' ) {

	const yy = scheme === 'tms' ? 2 ** z - 1 - y : y;
	return template.replace( '{z}', z ).replace( '{x}', x ).replace( '{y}', yy );

}

const num = ( v ) => typeof v === 'number' && Number.isFinite( v );
const str = ( v ) => typeof v === 'string' && v.length > 0;

// Проверка manifest.json. Возвращает { errors, warnings }; карта годится, если errors пуст.
// files — множество путей внутри пакета (если известно): проверяем, что всё упомянутое есть.
export function validateManifest( m, files = null ) {

	const errors = [], warnings = [];
	const need = ( ok, msg ) => ok || errors.push( msg );
	if ( ! m || typeof m !== 'object' ) return { errors: [ 'manifest.json — не объект JSON' ], warnings };
	need( m.format === FORMAT, `format должен быть "${FORMAT}"` );
	need( Number.isInteger( m.version ) && m.version >= 1, 'version — целое число ≥ 1' );
	if ( Number.isInteger( m.version ) && m.version > VERSION ) errors.push( `карта версии ${m.version}, а игра понимает до ${VERSION} — обнови игру` );
	need( str( m.id ) && ID_RE.test( m.id ), 'id — латиница, цифры, - и _, до 40 знаков, с маленькой буквы или цифры' );
	if ( RESERVED_IDS.includes( m.id ) ) errors.push( `id "${m.id}" занят встроенной картой` );
	need( str( m.title ), 'title — название карты' );
	const o = m.origin || {};
	need( num( o.lat ) && Math.abs( o.lat ) < 85 && num( o.lon ) && Math.abs( o.lon ) <= 180, 'origin.lat/lon — центр карты в градусах WGS84' );
	if ( o.elevation !== undefined && ! num( o.elevation ) ) errors.push( 'origin.elevation — число (м над уровнем моря)' );
	if ( m.frame !== undefined && m.frame !== 'mercator-local' ) errors.push( `frame "${m.frame}" не поддерживается (только mercator-local)` );
	const b = m.bounds || {};
	need( num( b.minX ) && num( b.minZ ) && num( b.size ) && b.size > 0, 'bounds — { minX, minZ, size } в метрах' );
	if ( num( b.size ) && b.size > 20000 ) warnings.push( `карта ${Math.round( b.size / 1000 )} км — больше 20 км может тормозить` );
	need( m.world && str( m.world.path ), 'world.path — файл с векторными слоями' );
	if ( m.terrain !== undefined ) {

		need( str( m.terrain.path ), 'terrain.path — файл рельефа' );
		need( Number.isInteger( m.terrain.res ) && m.terrain.res >= 2, 'terrain.res — сторона сетки рельефа (точек)' );
		if ( m.terrain.encoding !== undefined && m.terrain.encoding !== 'f32le' ) errors.push( 'terrain.encoding — только "f32le"' );

	}

	if ( m.spawn !== undefined ) need( num( m.spawn.x ) && num( m.spawn.z ), 'spawn.x/z — точка старта' );
	if ( m.imagery !== undefined ) {

		if ( ! Array.isArray( m.imagery ) ) errors.push( 'imagery — массив источников спутника' );
		else m.imagery.forEach( ( im, i ) => {

			const at = `imagery[${i}]`;
			if ( im.type === 'tiles' ) {

				need( str( im.path ) && /\{z\}/.test( im.path ) && /\{x\}/.test( im.path ) && /\{y\}/.test( im.path ), `${at}.path — шаблон вида imagery/{z}/{x}/{y}.jpg` );
				need( Number.isInteger( im.minzoom ) && Number.isInteger( im.maxzoom ) && im.minzoom >= 0 && im.minzoom <= im.maxzoom && im.maxzoom <= 24, `${at}.minzoom/maxzoom — уровни 0…24` );
				if ( im.scheme !== undefined && im.scheme !== 'xyz' && im.scheme !== 'tms' ) errors.push( `${at}.scheme — "xyz" или "tms"` );

			} else if ( im.type === 'remote' ) {

				need( str( im.url ) && /^https:\/\//.test( im.url ) && /\{z\}/.test( im.url ), `${at}.url — https-шаблон с {z} {x} {y}` );
				need( Number.isInteger( im.zoom ) && im.zoom >= 0 && im.zoom <= 22, `${at}.zoom — уровень тайлов` );
				if ( im.maxzoom !== undefined ) need( Number.isInteger( im.maxzoom ) && im.maxzoom >= im.zoom && im.maxzoom <= 22, `${at}.maxzoom — подробный уровень у камеры, не меньше zoom и до 22` );

			} else errors.push( `${at}.type — "tiles" (внутри файла) или "remote" (из сети)` );

		} );

	}

	if ( files ) {

		const has = ( p ) => files.has( p );
		if ( m.world && str( m.world.path ) && ! has( m.world.path ) ) errors.push( `нет файла ${m.world.path}` );
		if ( m.terrain && str( m.terrain.path ) && ! has( m.terrain.path ) ) errors.push( `нет файла ${m.terrain.path}` );
		if ( m.preview && ! has( m.preview ) ) warnings.push( `нет картинки ${m.preview}` );
		for ( const im of Array.isArray( m.imagery ) ? m.imagery : [] ) {

			if ( im.type !== 'tiles' || ! str( im.path ) ) continue;
			const prefix = im.path.slice( 0, im.path.indexOf( '{' ) );
			if ( ! [ ...files ].some( ( f ) => f.startsWith( prefix ) ) ) warnings.push( `в пакете нет ни одного тайла ${im.path}` );

		}

	}

	return { errors, warnings };

}
