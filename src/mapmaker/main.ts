import L from 'leaflet';
import { buildMap, type BuildIO, type BuildParams, type Pixels } from '../mapgen/build.ts';
import { packFlymap } from '../mapgen/pack.ts';
import { installMap } from '../world/flymap/store.ts';

const $ = <T extends HTMLElement = HTMLElement>( id: string ) => {

	const el = document.getElementById( id );
	if ( ! el ) throw new Error( `на странице нет #${id}` );
	return el as T;

};

const ui = {
	search: $<HTMLFormElement>( 'search-form' ), query: $<HTMLInputElement>( 'search' ), results: $( 'search-results' ),
	size: $<HTMLInputElement>( 'size' ), sizeValue: $( 'size-value' ), sizeNote: $( 'size-note' ),
	spawnPick: $<HTMLButtonElement>( 'spawn-pick' ), spawnReset: $<HTMLButtonElement>( 'spawn-reset' ), spawnNote: $( 'spawn-note' ),
	title: $<HTMLInputElement>( 'title' ), build: $<HTMLButtonElement>( 'build' ), status: $( 'status' ),
	result: $( 'result' ), resultNote: $( 'result-note' ), open: $<HTMLAnchorElement>( 'open' ), download: $<HTMLButtonElement>( 'download' ),
	logBox: $<HTMLDetailsElement>( 'log-box' ), log: $( 'log' ),
	resume: $<HTMLButtonElement>( 'resume' ), resumeLabel: $( 'resume-label' ), stop: $<HTMLButtonElement>( 'stop' ),
};

const Z = 17;
const D2R = Math.PI / 180;
const tileX = ( lon: number ) => ( ( lon + 180 ) / 360 ) * 2 ** Z;
const tileY = ( lat: number ) => ( ( 1 - Math.asinh( Math.tan( lat * D2R ) ) / Math.PI ) / 2 ) * 2 ** Z;
const lonOf = ( x: number ) => ( x / 2 ** Z ) * 360 - 180;
const latOf = ( y: number ) => Math.atan( Math.sinh( Math.PI * ( 1 - ( 2 * y ) / 2 ** Z ) ) ) / D2R;
const tileMeters = ( lat: number ) => ( 40075016.686 * Math.cos( lat * D2R ) ) / 2 ** Z;

const KEY = 'flyvr.mapmaker';
interface Saved { lat: number; lon: number; zoom: number; tiles: number; title: string }

function loadSaved(): Saved | null {

	try {

		const raw = localStorage.getItem( KEY );
		return raw ? JSON.parse( raw ) as Saved : null;

	} catch ( e ) {

		console.warn( 'конструктор: настройки не прочитались', e );
		return null;

	}

}

function save() {

	const c = map.getCenter();
	const s: Saved = { lat: c.lat, lon: c.lng, zoom: map.getZoom(), tiles: tiles(), title: ui.title.value };
	try {

		localStorage.setItem( KEY, JSON.stringify( s ) );

	} catch ( e ) {

		console.warn( 'конструктор: настройки не сохранились', e );

	}

}

const saved = loadSaved();
const map = L.map( 'map', { zoomControl: true, attributionControl: true } ).setView( saved ? [ saved.lat, saved.lon ] : [ 40, - 30 ], saved?.zoom ?? 3 );
L.tileLayer( 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
	maxZoom: 19,
	attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
} ).addTo( map );
map.attributionControl.setPrefix( '<a href="https://leafletjs.com">Leaflet</a>' );
if ( saved ) {

	ui.size.value = String( saved.tiles );
	ui.title.value = saved.title;

}

const WORLD: L.LatLngTuple[] = [ [ 85, - 540 ], [ 85, 540 ], [ - 85, 540 ], [ - 85, - 540 ] ];
const shade = L.polygon( [ WORLD ], { stroke: false, fillColor: '#0c0e15', fillOpacity: 0.55, interactive: false } ).addTo( map );
const area = L.rectangle( [ [ 0, 0 ], [ 0, 0 ] ], { color: '#ffb59a', weight: 4, opacity: 1, fill: false, interactive: false } ).addTo( map );
const spawnMarker = L.circleMarker( [ 0, 0 ], { radius: 10, color: '#11131a', weight: 3, fillColor: '#a0c9ff', fillOpacity: 1, interactive: false } );
let spawn: L.LatLng | null = null;
let picking = false;
let busy = false;

const tiles = () => Number( ui.size.value );

function square() {

	const c = map.getCenter(), n = tiles();
	const tx = Math.floor( tileX( c.lng ) ), ty = Math.floor( tileY( c.lat ) );
	const x0 = tx - n / 2, y0 = ty - n / 2;
	return { lat: c.lat, lon: c.lng, south: latOf( y0 + n ), north: latOf( y0 ), west: lonOf( x0 ), east: lonOf( x0 + n ) };

}

function spawnInside() {

	if ( ! spawn ) return true;
	const s = square(), m = 15 / tileMeters( s.lat ) / 2 ** Z * 360;
	return spawn.lat > s.south + m && spawn.lat < s.north - m && spawn.lng > s.west + m && spawn.lng < s.east - m;

}

function refresh() {

	const s = square();
	const near = map.getZoom() >= 12;
	area.setBounds( [ [ s.south, s.west ], [ s.north, s.east ] ] );
	shade.setLatLngs( [ WORLD, [ [ s.north, s.west ], [ s.north, s.east ], [ s.south, s.east ], [ s.south, s.west ] ] ] );
	shade.setStyle( { fillOpacity: near ? 0.55 : 0 } );
	const min = Number( ui.size.min ), max = Number( ui.size.max ), p = ( tiles() - min ) / ( max - min );
	ui.size.style.setProperty( '--p', `calc(${( p * 100 ).toFixed( 1 )}% + ${( 2 - p * 4 ).toFixed( 1 )}px)` );
	const km = ( tiles() * tileMeters( s.lat ) ) / 1000;
	ui.sizeValue.textContent = `${km.toFixed( 1 )} км`;
	ui.sizeNote.textContent = ! near
		? 'Найди место или приблизь карту: квадрат станет виден'
		: tiles() > 24
			? 'Большая карта: дольше собирается и тяжелее для шлема. В шлеме лучше до 4 км'
			: 'Квадрат ровно такой, какой попадёт в игру';
	ui.sizeNote.classList.toggle( 'warn', near && tiles() > 24 );
	const inside = spawnInside();
	ui.spawnNote.textContent = picking
		? 'Нажми на карте, где начать игру'
		: spawn
			? inside ? 'Старт в выбранной точке: на крыше, если там дом' : 'Точка старта вне квадрата: выбери заново или передвинь карту'
			: 'На крыше здания в центре квадрата';
	ui.spawnNote.classList.toggle( 'warn', ! inside );
	ui.spawnReset.hidden = ! spawn;
	ui.build.disabled = busy || ! inside || ! near;

}

map.on( 'move', refresh );
map.on( 'moveend', save );
ui.size.addEventListener( 'input', () => {

	refresh();
	save();

} );
ui.title.addEventListener( 'change', save );

ui.spawnPick.addEventListener( 'click', () => {

	picking = ! picking;
	document.body.classList.toggle( 'picking', picking );
	refresh();

} );
ui.spawnReset.addEventListener( 'click', () => {

	spawn = null;
	spawnMarker.remove();
	refresh();

} );
map.on( 'click', ( e: L.LeafletMouseEvent ) => {

	if ( ! picking ) return;
	picking = false;
	document.body.classList.remove( 'picking' );
	spawn = e.latlng;
	spawnMarker.setLatLng( spawn ).addTo( map );
	refresh();

} );

interface Place { display_name: string; lat: string; lon: string; boundingbox?: string[]; type?: string }

ui.search.addEventListener( 'submit', async ( e ) => {

	e.preventDefault();
	const q = ui.query.value.trim();
	if ( ! q ) return;
	ui.results.replaceChildren( card( 'search', 'Ищу…', q ) );
	try {

		const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=ru&q=${encodeURIComponent( q )}`;
		const res = await fetch( url );
		if ( ! res.ok ) throw new Error( `поиск ответил ${res.status} ${res.statusText}` );
		const places = await res.json() as Place[];
		if ( ! places.length ) {

			ui.results.replaceChildren( card( 'search', 'Ничего не нашлось', 'Попробуй написать иначе или передвинь карту сам' ) );
			return;

		}

		ui.results.replaceChildren( ...places.map( ( p ) => {

			const [ name, ...rest ] = p.display_name.split( ', ' );
			const el = card( 'location_city', name, rest.join( ', ' ) );
			el.addEventListener( 'click', () => {

				const b = p.boundingbox?.map( Number );
				if ( b && b.every( Number.isFinite ) ) map.fitBounds( [ [ b[ 0 ], b[ 2 ] ], [ b[ 1 ], b[ 3 ] ] ], { maxZoom: 16 } );
				else map.setView( [ Number( p.lat ), Number( p.lon ) ], 15 );
				ui.results.replaceChildren();
				if ( ! ui.title.value ) {

					ui.title.value = name;
					save();

				}

			} );
			return el;

		} ) );

	} catch ( err ) {

		ui.results.replaceChildren( card( 'warning', 'Поиск не сработал', ( err as Error ).message ) );

	}

} );

function card( icon: string, title: string, meta: string ) {

	const el = document.createElement( 'div' );
	el.className = 'map-card';
	el.innerHTML = '<span class="tile"><span class="icon"></span></span><span class="text"><span class="title"></span><span class="meta"></span></span>';
	el.querySelector( '.icon' )!.textContent = icon;
	el.querySelector( '.title' )!.textContent = title;
	el.querySelector( '.meta' )!.textContent = meta;
	return el;

}

const TRANSLIT: Record<string, string> = {
	а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p',
	р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

function slug( title: string ) {

	const s = [ ...title.toLowerCase() ].map( ( ch ) => TRANSLIT[ ch ] ?? ch ).join( '' ).replace( /[^a-z0-9]+/g, '-' ).replace( /^-+|-+$/g, '' ).slice( 0, 40 );
	return s || 'map';

}

async function decodePng( png: Uint8Array ): Promise<Pixels> {

	const bmp = await createImageBitmap( new Blob( [ png as Uint8Array<ArrayBuffer> ], { type: 'image/png' } ), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } );
	const canvas = new OffscreenCanvas( bmp.width, bmp.height );
	const g = canvas.getContext( '2d', { willReadFrequently: true } );
	if ( ! g ) throw new Error( 'браузер не дал canvas, чтобы прочитать рельеф' );
	g.drawImage( bmp, 0, 0 );
	bmp.close();
	return { width: canvas.width, height: canvas.height, data: g.getImageData( 0, 0, canvas.width, canvas.height ).data };

}

function plural( n: number, one: string, few: string, many: string ) {

	const a = n % 100, b = n % 10;
	if ( a > 10 && a < 20 ) return many;
	if ( b === 1 ) return one;
	if ( b > 1 && b < 5 ) return few;
	return many;

}

function setStatus( text: string, kind: 'busy' | 'error' | '' = '' ) {

	ui.status.hidden = false;
	ui.status.textContent = text;
	ui.status.className = `status ${kind}`.trim();

}

function log( line: string ) {

	ui.log.textContent += line + '\n';
	ui.log.scrollTop = ui.log.scrollHeight;

}

const CACHE = 'flyvr-mapmaker';
const CACHE_DAYS = 3;
const PENDING = 'flyvr.mapmaker.pending';
const RETRY_S = 30;
const memory = new Map<string, Uint8Array>();
const hasCaches = 'caches' in self;
const cacheUrl = ( key: string ) => `${location.origin}/__mapmaker-cache/${encodeURIComponent( key )}`;

async function cacheGet( key: string ) {

	if ( ! hasCaches ) return memory.get( key ) ?? null;
	const r = await ( await caches.open( CACHE ) ).match( cacheUrl( key ) );
	return r ? new Uint8Array( await r.arrayBuffer() ) : null;

}

async function cacheSet( key: string, data: Uint8Array ) {

	if ( ! hasCaches ) {

		memory.set( key, data );
		return;

	}

	await ( await caches.open( CACHE ) ).put( cacheUrl( key ), new Response( data as Uint8Array<ArrayBuffer>, { headers: { 'x-saved': String( Date.now() ) } } ) );

}

async function cachePrune() {

	if ( ! hasCaches ) return;
	const c = await caches.open( CACHE );
	for ( const req of await c.keys() ) {

		const saved = Number( ( await c.match( req ) )?.headers.get( 'x-saved' ) );
		if ( ! saved || Date.now() - saved > CACHE_DAYS * 86400000 ) await c.delete( req );

	}

}

interface Pending { params: BuildParams; title: string }

function readPending(): Pending | null {

	try {

		const raw = localStorage.getItem( PENDING );
		return raw ? JSON.parse( raw ) as Pending : null;

	} catch ( e ) {

		console.warn( 'конструктор: незаконченная сборка не прочиталась', e );
		return null;

	}

}

function writePending( p: Pending | null ) {

	try {

		if ( p ) localStorage.setItem( PENDING, JSON.stringify( p ) );
		else localStorage.removeItem( PENDING );

	} catch ( e ) {

		console.warn( 'конструктор: незаконченная сборка не сохранилась', e );

	}

}

let lastBlob: Blob | null = null;
let lastName = '';
let controller: AbortController | null = null;

function showResume( p: Pending | null ) {

	ui.resume.hidden = ! p || busy;
	if ( p ) ui.resumeLabel.textContent = `Продолжить «${p.title}»`;

}

async function run( params: BuildParams, title: string ) {

	if ( busy ) return;
	busy = true;
	picking = false;
	document.body.classList.remove( 'picking' );
	refresh();
	ui.result.hidden = true;
	ui.resume.hidden = true;
	ui.stop.hidden = false;
	ui.logBox.hidden = false;
	ui.log.textContent = '';
	const ctl = controller = new AbortController();
	writePending( { params, title } );
	const started = performance.now();
	let attempt = 0;
	setStatus( 'Начинаю', 'busy' );
	const io: BuildIO = {
		log,
		decodePng,
		signal: ctl.signal,
		progress: ( msg ) => setStatus( msg, 'busy' ),
		pause: () => new Promise( ( r ) => setTimeout( r, 0 ) ),
		cache: { get: cacheGet, set: cacheSet },
		waitRetry: ( reason ) => new Promise<void>( ( resolve, reject ) => {

			attempt ++;
			log( `  ${reason.split( '\n' )[ 0 ]}: жду ${RETRY_S} с и пробую снова` );
			let left = RETRY_S;
			const tick = () => setStatus( `Серверы OSM не отвечают. Повтор через ${left} с (попытка ${attempt + 1}). Скачанное сохранено`, 'busy' );
			tick();
			const timer = setInterval( () => {

				left --;
				if ( left > 0 ) return tick();
				clearInterval( timer );
				resolve();

			}, 1000 );
			ctl.signal.addEventListener( 'abort', () => {

				clearInterval( timer );
				reject( ctl.signal.reason );

			}, { once: true } );

		} ),
	};
	try {

		const res = await buildMap( params, io );
		setStatus( 'Упаковываю файл', 'busy' );
		const blob = await packFlymap( res.manifest, res.files );
		setStatus( 'Ставлю карту в игру', 'busy' );
		await installMap( blob );
		writePending( null );
		lastBlob = blob;
		lastName = `${params.name}.flymap`;
		const sec = ( performance.now() - started ) / 1000;
		setStatus( `Собрано за ${sec.toFixed( 0 )} с` );
		const st = res.stats;
		ui.resultNote.textContent = `«${title}» уже в игре: ${st.buildings} ${plural( st.buildings, 'дом', 'дома', 'домов' )}, ${st.roads} ${plural( st.roads, 'дорога', 'дороги', 'дорог' )}, перепад высот ${st.relief.toFixed( 0 )} м, старт ${st.roof ? 'на крыше' : 'на земле'}. Файл ${( blob.size / 1024 ).toFixed( 0 )} КБ.`;
		ui.open.href = `../?world=${encodeURIComponent( params.name )}`;
		ui.result.hidden = false;
		save();

	} catch ( err ) {

		if ( ctl.signal.aborted ) {

			log( 'остановлено' );
			setStatus( 'Остановлено. Скачанное сохранено: можно продолжить с того же места' );

		} else {

			log( String( ( err as Error ).stack || err ) );
			setStatus( `Не собралось: ${( err as Error ).message}. Скачанное сохранено: можно продолжить`, 'error' );

		}

	} finally {

		busy = false;
		controller = null;
		ui.stop.hidden = true;
		showResume( readPending() );
		refresh();

	}

}

ui.build.addEventListener( 'click', () => {

	const s = square();
	const title = ui.title.value.trim() || 'Моя карта';
	run( {
		name: slug( title ), title, lat: s.lat, lon: s.lon, tiles: tiles(),
		spawn: spawn ? [ spawn.lat, spawn.lng ] : null,
		source: 'overpass',
		generator: 'skystreet mapmaker',
	}, title );

} );

ui.resume.addEventListener( 'click', () => {

	const p = readPending();
	if ( ! p ) throw new Error( 'незаконченной сборки нет' );
	map.setView( [ p.params.lat, p.params.lon ], Math.max( map.getZoom(), 13 ) );
	run( p.params, p.title );

} );

ui.stop.addEventListener( 'click', () => controller?.abort( new DOMException( 'остановлено', 'AbortError' ) ) );

ui.download.addEventListener( 'click', () => {

	if ( ! lastBlob ) throw new Error( 'файла ещё нет: сначала собери карту' );
	const a = document.createElement( 'a' );
	a.href = URL.createObjectURL( lastBlob );
	a.download = lastName;
	document.body.append( a );
	a.click();
	a.remove();
	setTimeout( () => URL.revokeObjectURL( a.href ), 10000 );

} );

refresh();
const unfinished = readPending();
showResume( unfinished );
if ( unfinished ) setStatus( `Сборка «${unfinished.title}» не закончена. Скачанное сохранено: нажми «Продолжить»` );
cachePrune().catch( ( e ) => console.warn( 'конструктор: старые куски не удалились', e ) );
