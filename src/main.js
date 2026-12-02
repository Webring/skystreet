import * as THREE from 'three';
import { CFG } from './config.js';
import { Simulation, MODE_ORDER } from './physics/sim.js';
import { makeInput, makeEdgeState, updateEdges } from './physics/input.js';
import { XRInput } from './app/xrInput.js';
import { DesktopInput } from './app/desktopInput.js';
import { createSky } from './render/sky.js';
import { Cable } from './render/cables.js';
import { HandModel } from './render/handModel.js';
import { Cape } from './render/cape.js';
import { Banner } from './render/hud.js';
import { WristPanel } from './render/wristPanel.js';
import { Belt } from './render/belt.js';
import { Vignette } from './render/vignette.js';
import { GameAudio } from './audio.js';
import { createTestCity } from './world/testCity.js';
import { createPackageWorld } from './world/osmWorld.js';
import { openFlymap } from './world/flymap/package.js';
import { listMaps, getMap, installMap, deleteMap, downloadMap, storageInfo } from './world/flymap/store.js';
import { VehicleManager } from './vehicles/manager.js';
import { VEHICLE_HINTS } from './vehicles/vehicles.js';
import { AREA_TYPES } from './world/landcover.js';
import { VRMenu, AREA_LABELS } from './render/vrMenu.js';
import { parseHints, onFonts } from './ui/m3.js';

const params = new URLSearchParams( location.search );
let worldId = params.get( 'world' ) || 'test';
const store = {

	get( k, d = null ) {

		try {

			// ключи 'flyvr.*' — со времён старого названия: не меняем, иначе пропадут сохранённые настройки
			return localStorage.getItem( 'flyvr.' + k ) ?? d;

		} catch ( e ) {

			return d;

		}

	},
	set( k, v ) {

		try {

			localStorage.setItem( 'flyvr.' + k, v );

		} catch ( e ) { /* приватный режим */ }

	},

};

// Настройки (сохраняются в браузере): слои мира, громкость, полигоны по типам, сиденье, клинки
const hex = ( c ) => '#' + c.toString( 16 ).padStart( 6, '0' );
const AREA_DEFAULTS = { ground: { c: '#6a9a40', o: 0 } };
for ( const [ t, st ] of Object.entries( AREA_TYPES ) ) AREA_DEFAULTS[ t ] = { c: hex( st.color ), o: 1 };
// Ползунки «тонкой настройки» на странице: как читать/писать значение и как подписать
const TUNE = {
	fwd: { get: () => Math.round( settings.seat.fwd * 100 ), set: ( v ) => ( settings.seat.fwd = v / 100 ), fmt: ( v ) => `${v} см` },
	up: { get: () => Math.round( settings.seat.up * 100 ), set: ( v ) => ( settings.seat.up = v / 100 ), fmt: ( v ) => `${v} см` },
	webRange: { get: () => settings.web.range, set: ( v ) => ( settings.web.range = v ), fmt: ( v ) => `${v} м` },
	webLen: { get: () => settings.web.len, set: ( v ) => ( settings.web.len = v ), fmt: ( v ) => `${v} м` },
};
const AREA_ORDER = [ 'grass', 'wood', 'pitch', 'tartan', 'playground', 'parking', 'water', 'ground' ];
const AREA_PALETTE = [ '#6f9a4a', '#86b852', '#5fa33a', '#7fc464', '#3f7a2c', '#4d6b38', '#9ac46a', '#b7a07a',
	'#a9564a', '#c9b37a', '#5a5d61', '#3f6b86', '#2f8fb0', '#c9c9c9' ];
const settings = {
	layers: { roads: true, lawns: true, grass: true, fences: true, trees: true },
	vol: { master: 0.8, sfx: 1, wind: 1, engine: 1 },
	areas: JSON.parse( JSON.stringify( AREA_DEFAULTS ) ),
	seat: { fwd: 0, up: 0 }, // м: сдвиг глаз в кресле (вперёд — ближе к ручкам)
	web: { range: 80, len: 80 }, // паутина: дальность выстрела и наибольшая длина нити, м
};
try {

	const saved = JSON.parse( store.get( 'settings', 'null' ) );
	if ( saved ) {

		Object.assign( settings.layers, saved.layers );
		Object.assign( settings.vol, saved.vol );
		for ( const t of Object.keys( settings.areas ) ) Object.assign( settings.areas[ t ], saved.areas?.[ t ] );
		Object.assign( settings.seat, saved.seat );
		Object.assign( settings.web, saved.web );

	}

} catch ( e ) { /* битые настройки — по умолчанию */ }

const $ = ( id ) => document.getElementById( id );
const ui = {
	menu: $( 'menu' ), status: $( 'status' ), enterVR: $( 'enter-vr' ), playPC: $( 'play-pc' ),
	hud: $( 'hud' ), cross: $( 'cross' ), attribution: $( 'attribution' ), comfort: $( 'comfort' ),
};

const MODE_HINTS = {
	vr: {
		odm: 'Хват — гарпун · рывок руки на себя — бросок · стик — газ · клик стика — рывок',
		spider: 'Курок — паутина · Хват — подтянуться · Хват у стены — ползти · A — прыжок',
		flight: 'Курок — лететь, куда указывает рука · A — форсаж · Хват у стены — лазать',
		bat: 'Хват у правого бедра — взять крюк · Курок — выстрел · Оба хвата или руки в стороны — плащ',
	},
	pc: {
		odm: 'ЛКМ/ПКМ — гарпуны · Shift — тянуть тросы · WASD — газ · C — рывок',
		spider: 'ЛКМ/ПКМ — паутина · Shift — подтянуться, у стены — ползти · Пробел — прыжок',
		flight: 'ЛКМ — лететь по прицелу · Пробел — форсаж · Shift у стены — лазать',
		bat: 'ЛКМ — крюк · Shift в воздухе — плащ, у стены — лазать · A/D — крен',
	},
};

const CABLE_STYLE = {
	odm: { color: 0x2b2b2b, tipColor: 0xc0c6cc, radius: 0.012 },
	spider: { color: 0xf4f4f4, tipColor: 0xffffff, radius: 0.02 },
	bat: { color: 0x111114, tipColor: 0x55555c, radius: 0.012 },
	flight: { color: 0x000000, tipColor: 0x000000, radius: 0.01 },
};

// ---------- Рендер ----------
const renderer = new THREE.WebGLRenderer( { antialias: true, powerPreference: 'high-performance' } );
renderer.setPixelRatio( Math.min( window.devicePixelRatio, 2 ) );
renderer.setSize( window.innerWidth, window.innerHeight );
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType( 'local-floor' );
renderer.xr.setFoveation( 0.6 );
$( 'app' ).appendChild( renderer.domElement );
const anisotropy = Math.min( 8, renderer.capabilities.getMaxAnisotropy() );

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera( 75, window.innerWidth / window.innerHeight, 0.05, 9000 );
const rig = new THREE.Group();
rig.add( camera );
scene.add( rig );

const sunDir = new THREE.Vector3( 0.45, 0.6, - 0.55 ).normalize();
scene.add( new THREE.HemisphereLight( 0xdfeeff, 0x6b6355, 1.25 ) );
const sun = new THREE.DirectionalLight( 0xfff1dc, 1.9 );
sun.position.copy( sunDir ).multiplyScalar( 100 );
scene.add( sun );
const sky = createSky( { sunDir } );
scene.add( sky );

window.addEventListener( 'resize', () => {

	camera.aspect = window.innerWidth / window.innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize( window.innerWidth, window.innerHeight );

} );

// ---------- Ввод, звук, интерфейс в мире ----------
const input = makeInput();
const edges = makeEdgeState();
const xrInput = new XRInput( renderer, rig, camera );
const desktop = new DesktopInput( renderer.domElement );
const audio = new GameAudio();
audio.setVolumes( settings.vol );
const hands = [ new HandModel( 0 ), new HandModel( 1 ) ];
for ( const h of hands ) scene.add( h.root );
const wrist = new WristPanel();
wrist.mesh.position.set( 0, 0, 0.002 );
hands[ 0 ].screenMount.add( wrist.mesh );
const belt = new Belt();
scene.add( belt.group );
const banner = new Banner();
const vignette = new Vignette();
camera.add( banner.mesh, vignette.mesh );
const cape = new Cape();
scene.add( cape.mesh );
const menu = new VRMenu();
scene.add( ...menu.objects );

const cables = [ new Cable(), new Cable() ];
for ( const c of cables ) scene.add( c.group );

// ---------- Мир и симуляция ----------
let world = null;
let sim = null;
let vehicles = null;
let seated = null; // транспорт, в котором сидим
const seatCalib = { head: new THREE.Vector3(), yaw: 0 };
let playing = false; // на ПК: идёт игра (мышь захвачена)
let yaw = 0;
const headLocal = new THREE.Vector3();
const prevHeadLocal = new THREE.Vector3();
let hadHead = false;
let snapReady = true;
let maskTriggers = false;
let nearVehicle = null;
let loading = false;
let seatDrift = 0; // сколько секунд голова не на высоте сиденья (сел/встал в комнате)
let pendingTurn = 0; // поворот вида на углу стены, который ещё не применили

// Строка состояния: идёт работа — фигура-индикатор, ошибка (текст с «⚠») — красная плашка
function setStatus( text ) {

	const error = text.startsWith( '⚠' );
	ui.status.textContent = error ? text.replace( /^⚠\s*/, '' ) : text.replace( /…$/, '' );
	ui.status.classList.toggle( 'error', error );
	ui.status.classList.toggle( 'busy', ! error && ( /…$|\d+%/.test( text ) ) );

}

// Выгрузить текущий мир (геометрию и текстуры), транспорт — тоже
function disposeWorld() {

	if ( ! world ) return;
	if ( seated ) exitVehicle();
	vehicles?.clear();
	scene.remove( world.group );
	world.dispose?.();
	world.group.traverse( ( o ) => {

		o.geometry?.dispose();
		const mats = Array.isArray( o.material ) ? o.material : o.material ? [ o.material ] : [];
		for ( const m of mats ) {

			for ( const v of Object.values( m ) ) if ( v && v.isTexture ) v.dispose();
			m.dispose();

		}

	} );
	world = null;

}

// Смена карты без перезагрузки страницы — VR-сессия не прерывается
async function switchWorld( id, force = false ) {

	if ( loading || ( id === worldId && ! force ) ) return;
	if ( menu.open ) closeMenu();
	worldId = id;
	const url = new URL( location.href );
	url.searchParams.set( 'world', id );
	history.replaceState( null, '', url );
	banner.show( 'Загружаю карту…', mapTitle( id ), 30 );
	await loadWorld();
	banner.show( world ? 'Готово' : 'Не загрузилось', world?.spawnName || ( world ? '' : ui.status.textContent ), 2.5 );

}

async function loadWorld() {

	loading = true;
	disposeWorld();
	sim = null;
	document.querySelectorAll( '#worlds .map-card' ).forEach( ( a ) => a.classList.toggle( 'active', a.dataset.world === worldId ) );
	try {

		if ( worldId === 'test' ) {

			world = createTestCity( { anisotropy } );

		} else {

			// карта из пакета .flymap, установленного в этом браузере
			const rec = await getMap( worldId ).catch( () => null );
			if ( ! rec ) throw new Error( `Карта «${worldId}» не установлена` );
			const pkg = await openFlymap( rec.blob );
			world = await createPackageWorld( pkg, {
				anisotropy,
				imageryMaxSize: params.get( 'q' ) === 'low' ? 2048 : 4096,
				onProgress: ( t ) => setStatus( t ),
			} );

		}

	} catch ( e ) {

		loading = false;
		if ( worldId === 'test' ) throw e;
		console.warn( e );
		// не вышло — открываем тестовый город, чтобы было где играть
		const msg = e.message;
		worldId = 'test';
		const url = new URL( location.href );
		url.searchParams.set( 'world', 'test' );
		history.replaceState( null, '', url );
		await loadWorld();
		setStatus( `⚠ ${msg}. Открыт тестовый город` );
		return;

	}

	scene.add( world.group );
	scene.fog = new THREE.Fog( world.fog.color, world.fog.near, world.fog.far );
	ui.attribution.textContent = world.attribution || '';

	sim = new Simulation( world.collision, CFG );
	sim.setSpawn( world.spawn );
	const startMode = params.get( 'mode' ) || store.get( 'mode', 'odm' );
	sim.setMode( MODE_ORDER.includes( startMode ) ? startMode : 'odm' );
	sim.respawn();
	yaw = world.spawnYaw || 0;
	sim.on( onSimEvent );
	vehicles = new VehicleManager( scene, world.collision, CFG, world.runways );
	if ( world.trees ) {

		world.trees.onFall = ( pos, speed ) => {

			const d = pos.distanceTo( input.head.pos );
			audio.crack( Math.min( 0.7, 0.3 + speed / 40 ) / Math.max( 1, d / 15 ) );

		};
		world.trees.onLand = ( pos ) => {

			const d = pos.distanceTo( input.head.pos );
			audio.thud( 0.6 / Math.max( 1, d / 15 ) );

		};

	}
	applySettings( false );
	hadHead = false;
	loading = false;
	applyModeVisuals( sim.modeName );
	highlightMode( sim.modeName );

	const extra = world.buildingCount ? `, ${world.buildingCount} зданий` : '';
	setStatus( `${world.name}${extra}${world.spawnName ? `, старт: ${world.spawnName}` : ''}` );
	world.imageryPromise?.then( () => setStatus( `${world.name}${extra}, спутник загружен` ) );
	ui.playPC.disabled = false;
	updateVRButton();
	// ручки для автотестов (tools/smoke.mjs, tools/scenario.mjs)
	window.__game = {
		sim, world, input, renderer, camera, scene, rig, desktop, cables, advance, vehicles, menu, hands, cape,
		menuAction, enterVehicle, exitVehicle, openMenu, closeMenu, switchWorld, wrist, belt, banner,
		installMapFromUrl: ( url ) => addMap( () => downloadMap( url ), 'Скачиваю карту' ),
		worldInfo: () => ( {
			id: worldId, name: world?.name, buildings: world?.buildingCount, attribution: world?.attribution,
			imagery: world?.imagery ? { ...world.imagery } : null,
			detail: world?.detail ? { chunks: world.detail.K, zoom: world.detail.zoom, loaded: world.detail.detailCount } : null,
		} ),
		get seated() {

			return seated;

		},
		setPlaying( v ) {

			playing = v;
			ui.menu.hidden = v;
			ui.hud.hidden = ! v;
			ui.cross.hidden = ! v;

		},
	};

}

// Ползунок M3: подпись значения над ним и заливка активной части дорожки
function paintRange( el ) {

	const p = ( el.value - el.min ) / ( el.max - el.min || 1 );
	el.style.setProperty( '--p', `calc(${( p * 100 ).toFixed( 1 )}% + ${( 2 - p * 4 ).toFixed( 1 )}px)` );

}

function sliderValue( el, text ) {

	const v = el.closest( '.slider' )?.querySelector( '.value' );
	if ( v ) v.textContent = text;

}

document.addEventListener( 'input', ( e ) => {

	if ( e.target.type === 'range' ) paintRange( e.target );

} );

function el( tag, cls, ...kids ) {

	const n = document.createElement( tag );
	n.className = cls;
	for ( const k of kids ) n.append( k );
	return n;

}

function applySettings( save = true ) {

	for ( const [ k, on ] of Object.entries( settings.layers ) ) world?.setLayer?.( k, on );
	for ( const [ t, st ] of Object.entries( settings.areas ) ) world?.setAreaStyle?.( t, st.c, st.o );
	audio.setVolumes( settings.vol );
	if ( sim ) {

		sim.modes.spider.range = settings.web.range;
		sim.modes.spider.maxLen = settings.web.len;

	}
	document.querySelectorAll( '#layers input[data-layer]' ).forEach( ( el ) => {

		el.checked = settings.layers[ el.dataset.layer ];

	} );
	document.querySelectorAll( '#volumes input[data-vol]' ).forEach( ( el ) => {

		el.value = Math.round( settings.vol[ el.dataset.vol ] * 100 );
		sliderValue( el, `${el.value}%` );

	} );
	document.querySelectorAll( '#areas [data-area]' ).forEach( ( el ) => {

		const st = settings.areas[ el.dataset.area ];
		if ( el.type === 'color' ) el.value = st.c;
		else el.value = Math.round( st.o * 100 );

	} );
	document.querySelectorAll( '#tuning input[data-tune]' ).forEach( ( el ) => {

		const t = TUNE[ el.dataset.tune ];
		el.value = t.get();
		sliderValue( el, t.fmt( t.get() ) );

	} );
	document.querySelectorAll( 'input[type=range]' ).forEach( paintRange );
	if ( save ) store.set( 'settings', JSON.stringify( settings ) );
	if ( menu.open ) menu.setState( menuState() );

}

function highlightMode( name ) {

	document.querySelectorAll( '#modes .seg' ).forEach( ( b ) => b.classList.toggle( 'active', b.dataset.mode === name ) );

}

function applyModeVisuals( name ) {

	for ( const h of hands ) h.setMode( seated ? 'vehicle' : name );
	for ( const c of cables ) c.setStyle( CABLE_STYLE[ name ] );

}

function onSimEvent( type, data ) {

	switch ( type ) {

		case 'mode': {

			applyModeVisuals( data.name );
			highlightMode( data.name );
			store.set( 'mode', data.name );
			const vr = renderer.xr.isPresenting;
			if ( ! seated ) banner.show( sim.mode.label, MODE_HINTS[ vr ? 'vr' : 'pc' ][ data.name ], 3.5 );
			break;

		}

		case 'fire':
			audio.burst( { freq: data.kind === 'web' ? 3200 : 2200, dur: 0.14, gain: 0.35 } );
			xrInput.haptic( data.hand, 0.3, 25 );
			break;
		case 'miss':
			audio.burst( { freq: 1400, dur: 0.2, gain: 0.2 } );
			break;
		case 'attach':
			audio.click( 650, 0.06, 0.45 );
			xrInput.haptic( data.hand, 0.8, 50 );
			break;
		case 'release':
			audio.click( 380, 0.03, 0.15 );
			break;
		case 'yank':
			audio.burst( { freq: 900, dur: 0.18, gain: 0.35, type: 'lowpass' } );
			xrInput.haptic( data.hand, 0.7, 40 );
			break;
		case 'boost':
			audio.burst( { freq: 2600, dur: 0.3, gain: 0.4, type: 'highpass' } );
			xrInput.haptic( 0, 0.5, 50 );
			xrInput.haptic( 1, 0.5, 50 );
			break;
		case 'launch':
			audio.burst( { freq: 700, dur: 0.35, gain: 0.45, type: 'lowpass' } );
			xrInput.haptic( 0, 0.5, 60 );
			xrInput.haptic( 1, 0.5, 60 );
			break;
		case 'glide-start':
			audio.burst( { freq: 420, dur: 0.5, gain: 0.5, type: 'lowpass' } ); // хлопок раскрытого плаща
			xrInput.haptic( 0, 0.7, 80 );
			xrInput.haptic( 1, 0.7, 80 );
			break;
		case 'mantle':
			audio.click( 160, 0.1, 0.35 );
			xrInput.haptic( 0, 0.5, 40 );
			xrInput.haptic( 1, 0.5, 40 );
			break;
		case 'crawl-start':
			audio.click( 200, 0.08, 0.3 + Math.min( 0.3, data.speed / 30 ) );
			xrInput.haptic( 0, 0.4 + Math.min( 0.6, data.speed / 20 ), 50 );
			xrInput.haptic( 1, 0.4 + Math.min( 0.6, data.speed / 20 ), 50 );
			break;
		case 'impact':
			if ( data.speed > 12 ) {

				xrInput.haptic( 0, Math.min( 1, data.speed / 30 ), 60 );
				xrInput.haptic( 1, Math.min( 1, data.speed / 30 ), 60 );
				audio.click( 120, 0.12, Math.min( 0.6, data.speed / 40 ) );

			}

			break;
		case 'respawn':
			banner.show( 'Респаун', world?.spawnName || '', 1.2 );
			break;

	}

}

// ---------- Внутриигровое меню ----------
function menuState() {

	return {
		mode: sim.modeName,
		seated: !! seated,
		comfort: vignette.enabled,
		vehicles: vehicles.list.length,
		world: worldId,
		worldTitle: mapTitle( worldId ),
		maps: [ { id: 'test', title: BUILTIN_MAPS.test }, ...installedMaps.map( ( m ) => ( { id: m.id, title: m.title } ) ) ],
		loading,
		layers: { ...settings.layers },
		vol: { ...settings.vol },
		areas: JSON.parse( JSON.stringify( settings.areas ) ),
		areaTypes: AREA_ORDER.filter( ( t ) => t === 'ground' ? !! world?.setAreaStyle : world?.areaTypes?.includes( t ) ),
		seat: { ...settings.seat },
		web: { ...settings.web },
		vr: renderer.xr.isPresenting,
		hint: seated ? VEHICLE_HINTS[ renderer.xr.isPresenting ? 'vr' : 'pc' ][ seated.kind ] : MODE_HINTS[ renderer.xr.isPresenting ? 'vr' : 'pc' ][ sim.modeName ],
	};

}

function openMenu() {

	// в осях rig (кресло транспорта или комната): голова и взгляд локально, «верх» — верх кабины
	rig.updateMatrixWorld( true );
	_v.set( 0, 0, - 1 ).applyQuaternion( camera.quaternion );
	menu.show( camera.position, Math.atan2( - _v.x, - _v.z ), menuState(), rig.matrixWorld );
	audio.click( 900, 0.04, 0.2 );

}

function closeMenu() {

	menu.hide();
	maskTriggers = true; // курок, которым нажали «Продолжить», не должен выстрелить
	audio.click( 700, 0.04, 0.15 );

}

function menuAction( id ) {

	const [ kind, arg ] = id.split( ':' );
	switch ( kind ) {

		case 'mode':
			sim.setMode( arg );
			break;
		case 'spawn': {

			const feet = sim.feetPosition( new THREE.Vector3() );
			const v = vehicles.spawn( arg, feet, input.head.yaw );
			enterVehicle( v );
			closeMenu();
			return;

		}

		case 'exit-vehicle':
			exitVehicle();
			closeMenu();
			return;
		case 'recenter':
			calibrateSeat();
			closeMenu();
			return;
		case 'respawn':
			if ( seated ) exitVehicle();
			sim.respawn();
			closeMenu();
			return;
		case 'comfort':
			vignette.enabled = ! vignette.enabled;
			ui.comfort.checked = vignette.enabled;
			store.set( 'comfort', vignette.enabled ? '1' : '0' );
			break;
		case 'layer':
			settings.layers[ arg ] = ! settings.layers[ arg ];
			applySettings();
			break;
		case 'vol': {

			const [ , ch, dir ] = id.split( ':' );
			settings.vol[ ch ] = Math.round( THREE.MathUtils.clamp( settings.vol[ ch ] + ( dir === '+' ? 0.1 : - 0.1 ), 0, 1 ) * 10 ) / 10;
			applySettings();
			audio.click( 700, 0.05, 0.3 ); // слышно, какая стала громкость
			break;

		}

		case 'area': {

			const parts = id.split( ':' );
			const t = parts[ 1 ], op = parts.slice( 2 ).join( ':' ); // c+ | c- | o:+ | o:-
			const st = settings.areas[ t ];
			if ( op === 'c+' || op === 'c-' ) {

				const i = AREA_PALETTE.indexOf( st.c.toLowerCase() );
				const n = AREA_PALETTE.length;
				st.c = AREA_PALETTE[ i < 0 ? 0 : ( i + ( op === 'c+' ? 1 : n - 1 ) ) % n ];

			} else st.o = Math.round( THREE.MathUtils.clamp( st.o + ( op === 'o:+' ? 0.1 : - 0.1 ), 0, 1 ) * 10 ) / 10;
			applySettings();
			break;

		}

		case 'area-reset':
			settings.areas = JSON.parse( JSON.stringify( AREA_DEFAULTS ) );
			applySettings();
			break;
		case 'seat': {

			const [ , k, dir ] = id.split( ':' );
			settings.seat[ k ] = Math.round( THREE.MathUtils.clamp( settings.seat[ k ] + ( dir === '+' ? 0.05 : - 0.05 ), - 0.4, 0.4 ) * 100 ) / 100;
			applySettings();
			break;

		}

		case 'web': {

			// web:range:± — дальность 30–200 м, web:len:± — длина нити 10–150 м
			const [ , k, dir ] = id.split( ':' );
			const [ lo, hi ] = k === 'range' ? [ 30, 200 ] : [ 10, 150 ];
			settings.web[ k ] = THREE.MathUtils.clamp( settings.web[ k ] + ( dir === '+' ? 10 : - 10 ), lo, hi );
			applySettings();
			break;

		}
		case 'clear-vehicles':
			if ( seated ) exitVehicle();
			vehicles.clear();
			break;
		case 'map':
			switchWorld( arg );
			return;
		case 'exit-vr':
			closeMenu();
			renderer.xr.getSession()?.end();
			return;
		case 'exit-pc':
			closeMenu();
			document.exitPointerLock?.();
			return;
		case 'close':
			closeMenu();
			return;

	}

	menu.setState( menuState() );

}

// ---------- Транспорт ----------
function calibrateSeat() {

	seatCalib.head.copy( camera.position );
	const d = new THREE.Vector3( 0, 0, - 1 ).applyQuaternion( camera.quaternion );
	seatCalib.yaw = Math.atan2( - d.x, - d.z );

}

function enterVehicle( v ) {

	if ( seated ) exitVehicle();
	sim.crawl.stop( sim, 'vehicle' );
	sim.mode.exit( sim );
	sim.mode.enter( sim );
	seated = v;
	v.enter();
	if ( renderer.xr.isPresenting ) calibrateSeat();
	else {

		desktop.yaw = 0;
		desktop.pitch = - 0.12;

	}

	xrInput.resetMotion();
	applyModeVisuals( sim.modeName );
	v.onGrab = ( side ) => xrInput.haptic( side, 0.3, 30 );
	v.onButton = ( b ) => {

		if ( b === v.wingsButton ) v.toggleWings();
		xrInput.haptic( 1, 0.4, 30 );

	};
	v.onWings = ( on ) => {

		banner.show( on ? 'Крылья выпущены' : 'Крылья сложены', on ? 'Разгоняйся и тяни штурвал на себя' : 'Снова машина', 2 );
		audio.burst( { freq: 300, dur: 0.6, gain: 0.3, type: 'lowpass' } );

	};
	v.onFlaps = ( f ) => {

		banner.show( `Закрылки ${Math.round( f * 30 )}°`, f ? 'Взлёт — 10°, посадка — 20–30°' : 'Убраны', 1.5 );
		audio.click( 500, 0.12, 0.25 );

	};
	seatDrift = 0;
	if ( v.kind === 'plane' && v.runway ) banner.show( `${v.label}: впереди ${Math.round( v.runway )} м прямой`, 'РУД (чёрная тяга) от себя до упора · на 50 узлах штурвал плавно на себя · закрылки 10° — X', 7 );
	else banner.show( v.label, VEHICLE_HINTS[ renderer.xr.isPresenting ? 'vr' : 'pc' ][ v.kind ], 4 );
	audio.click( 300, 0.08, 0.3 );

}

function exitVehicle() {

	const v = seated;
	if ( ! v ) return;
	// куда смотрит голова сейчас — туда и будем смотреть, выйдя наружу
	const headYawWorld = input.head.yaw;
	v.exit();
	seated = null;
	audio.engine( null );
	const p = sim.player;
	const out = v.worldPoint( v.exitPoint, new THREE.Vector3() );
	const hit = world.collision.raycast( out.clone().setY( out.y + 1.5 ), new THREE.Vector3( 0, - 1, 0 ), 4 );
	if ( hit ) p.pos.copy( hit.point ).setY( hit.point.y + CFG.feetBelowCenter + 0.05 );
	else p.pos.copy( out );
	p.vel.copy( v.phys.vel );
	sim.collide();
	if ( renderer.xr.isPresenting ) {

		const d = new THREE.Vector3( 0, 0, - 1 ).applyQuaternion( camera.quaternion );
		yaw = headYawWorld - Math.atan2( - d.x, - d.z );

	} else {

		desktop.yaw = headYawWorld;
		desktop.pitch = 0;
		yaw = desktop.yaw;

	}

	hadHead = false;
	xrInput.resetMotion();
	applyModeVisuals( sim.modeName );
	banner.show( sim.mode.label, MODE_HINTS[ renderer.xr.isPresenting ? 'vr' : 'pc' ][ sim.modeName ], 2.5 );

}

// ---------- Карты: встроенный тестовый город + установленные пакеты .flymap ----------
const BUILTIN_MAPS = { test: 'Тестовый город' };
let installedMaps = [];
const mapTitle = ( id ) => BUILTIN_MAPS[ id ] || installedMaps.find( ( m ) => m.id === id )?.title || id;
const mbText = ( n ) => n >= 1073741824 ? `${( n / 1073741824 ).toFixed( 1 ).replace( '.', ',' )} ГБ` : n >= 1048576 ? `${( n / 1048576 ).toFixed( n >= 104857600 ? 0 : 1 ).replace( '.', ',' )} МБ` : `${Math.max( 1, Math.round( n / 1024 ) )} КБ`;

async function refreshMaps() {

	installedMaps = await listMaps();
	const box = $( 'worlds' );
	box.querySelectorAll( '.map-card.installed' ).forEach( ( a ) => a.remove() );
	for ( const m of installedMaps ) {

		const a = document.createElement( 'a' );
		a.className = 'map-card installed';
		a.dataset.world = m.id;
		a.href = `?world=${encodeURIComponent( m.id )}`;
		const tile = el( 'span', 'tile', el( 'span', 'icon', 'public' ) );
		const text = el( 'span', 'text', el( 'span', 'title', m.title ), el( 'span', 'meta', [ m.description, mbText( m.size ) ].filter( Boolean ).join( ', ' ) ) );
		const del = el( 'button', 'icon-btn danger', el( 'span', 'icon', 'delete' ) );
		del.title = 'Удалить карту из браузера';
		del.addEventListener( 'click', async ( e ) => {

			e.preventDefault();
			e.stopPropagation();
			if ( ! confirm( `Удалить карту «${m.title}» из этого браузера?` ) ) return;
			await deleteMap( m.id );
			if ( worldId === m.id ) switchWorld( 'test' );
			await refreshMaps();

		} );
		a.append( tile, text, del );
		a.addEventListener( 'click', ( e ) => {

			e.preventDefault();
			switchWorld( m.id );

		} );
		box.append( a );

	}

	box.querySelectorAll( '.map-card' ).forEach( ( a ) => a.classList.toggle( 'active', a.dataset.world === worldId ) );
	// место в браузере под карты
	const st = await storageInfo();
	if ( st && st.quota ) {

		$( 'map-storage' ).textContent = `Занято ${mbText( st.used )} из ${mbText( st.quota )}`;
		$( 'map-storage-bar' ).style.width = `${Math.max( 1, Math.min( 100, ( st.used / st.quota ) * 100 ) ).toFixed( 1 )}%`;
		$( 'map-storage' ).parentElement.hidden = false;

	}
	if ( menu.open ) menu.setState( menuState() );

}

// Проверить и установить пакет; ошибки — в строку статуса
async function addMap( getBlob, label ) {

	try {

		setStatus( `${label}…` );
		const blob = await getBlob();
		setStatus( 'Проверяю карту…' );
		const m = await installMap( blob );
		await refreshMaps();
		setStatus( `Карта «${m.title}» добавлена` );
		return m;

	} catch ( e ) {

		console.error( e );
		setStatus( '⚠ Карта не добавилась: ' + e.message );
		return null;

	}

}

$( 'map-file' ).addEventListener( 'change', async ( e ) => {

	const f = e.target.files[ 0 ];
	e.target.value = '';
	if ( ! f ) return;
	const m = await addMap( async () => f, `Читаю ${f.name}` );
	if ( m ) switchWorld( m.id, true );

} );
$( 'map-url-go' ).addEventListener( 'click', async () => {

	const url = $( 'map-url' ).value.trim();
	if ( ! url ) return;
	const m = await addMap( () => downloadMap( url, ( f ) => setStatus( `Скачиваю карту: ${Math.round( f * 100 )}%` ) ), 'Скачиваю карту' );
	if ( m ) switchWorld( m.id, true );

} );

// ---------- Меню на странице ----------
document.querySelectorAll( '#modes .seg' ).forEach( ( b ) => b.addEventListener( 'click', () => {

	store.set( 'mode', b.dataset.mode );
	highlightMode( b.dataset.mode );
	sim?.setMode( b.dataset.mode );

} ) );

document.querySelectorAll( '#worlds a.map-card[data-world]' ).forEach( ( a ) => a.addEventListener( 'click', ( e ) => {

	e.preventDefault();
	switchWorld( a.dataset.world );

} ) );

document.querySelectorAll( '#layers input[data-layer]' ).forEach( ( el ) => el.addEventListener( 'change', () => {

	settings.layers[ el.dataset.layer ] = el.checked;
	applySettings();

} ) );
document.querySelectorAll( '#volumes input[data-vol]' ).forEach( ( el ) => el.addEventListener( 'input', () => {

	settings.vol[ el.dataset.vol ] = el.value / 100;
	applySettings();

} ) );
// Полигоны по типам: цвет + плотность (на странице — любой цвет, в VR — из палитры)
{

	const box = $( 'areas' );
	for ( const t of AREA_ORDER ) {

		const name = document.createElement( 'span' );
		name.textContent = AREA_LABELS[ t ];
		const color = document.createElement( 'input' );
		color.type = 'color';
		color.dataset.area = t;
		const op = document.createElement( 'input' );
		op.type = 'range';
		op.min = 0;
		op.max = 100;
		op.step = 5;
		op.dataset.area = t;
		op.title = t === 'ground' ? 'Сила оттенка' : 'Плотность (0 — скрыть)';
		color.addEventListener( 'input', () => {

			settings.areas[ t ].c = color.value;
			applySettings();

		} );
		op.addEventListener( 'input', () => {

			settings.areas[ t ].o = op.value / 100;
			applySettings();

		} );
		box.append( name, color, op );

	}

}

document.querySelectorAll( '#tuning input[data-tune]' ).forEach( ( el ) => el.addEventListener( 'input', () => {

	TUNE[ el.dataset.tune ].set( + el.value );
	applySettings();

} ) );
applySettings( false );

ui.comfort.checked = store.get( 'comfort', '1' ) === '1';
vignette.enabled = ui.comfort.checked;
ui.comfort.addEventListener( 'change', () => {

	vignette.enabled = ui.comfort.checked;
	store.set( 'comfort', ui.comfort.checked ? '1' : '0' );

} );

let vrSupported = false;
function updateVRButton() {

	ui.enterVR.disabled = ! ( vrSupported && sim );
	if ( ! vrSupported ) ui.enterVR.title = 'Открой эту страницу в браузере Quest 3';

}

navigator.xr?.isSessionSupported( 'immersive-vr' ).then( ( ok ) => {

	vrSupported = ok;
	updateVRButton();

} ).catch( () => {} );
if ( ! navigator.xr ) ui.enterVR.querySelector( '.label' ).textContent = 'VR недоступен';

ui.enterVR.addEventListener( 'click', async () => {

	try {

		audio.start();
		const session = await navigator.xr.requestSession( 'immersive-vr', { optionalFeatures: [ 'local-floor', 'bounded-floor', 'hand-tracking' ] } );
		await renderer.xr.setSession( session );
		ui.menu.hidden = true;
		hadHead = false;
		banner.show( sim.mode.label, MODE_HINTS.vr[ sim.modeName ] + ' · Запястье — меню', 5 );
		session.addEventListener( 'end', () => {

			ui.menu.hidden = false;
			hadHead = false;
			if ( menu.open ) menu.hide();

		} );

	} catch ( e ) {

		setStatus( '⚠ Не удалось войти в VR: ' + e.message );

	}

} );

ui.playPC.addEventListener( 'click', () => {

	audio.start();
	if ( ! seated ) desktop.yaw = yaw;
	desktop.lock();

} );

desktop.onLockChange = ( locked ) => {

	playing = locked;
	ui.menu.hidden = locked;
	ui.hud.hidden = ! locked;
	ui.cross.hidden = ! locked;
	if ( ! locked && menu.open ) menu.hide();
	if ( locked && sim ) banner.show( sim.mode.label, MODE_HINTS.pc[ sim.modeName ] + ' · Tab — меню', 3 );

};
desktop.onKey = ( code ) => {

	const n = [ 'Digit1', 'Digit2', 'Digit3', 'Digit4' ].indexOf( code );
	if ( n >= 0 ) sim?.setMode( MODE_ORDER[ n ] );
	if ( code === 'KeyH' && ( seated?.kind === 'car' || seated?.kind === 'flycar' ) ) audio.horn();

};

// ---------- Кадр ----------
const timer = new THREE.Timer();
timer.connect?.( document );
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _yAxis = new THREE.Vector3( 0, 1, 0 );
const _one = new THREE.Vector3( 1, 1, 1 );
const _tip = new THREE.Vector3();
const _tip2 = new THREE.Vector3();
let hudTimer = 0;
let ledTimer = 0;

function readHeadXR() {

	// поза головы в пространстве rig (обновлена XR-менеджером на прошлом кадре)
	headLocal.copy( camera.position );
	camera.getWorldDirection( _v );
	input.head.fwd.copy( _v );
	input.head.yaw = Math.atan2( - _v.x, - _v.z );
	input.head.pitch = Math.asin( THREE.MathUtils.clamp( _v.y, - 1, 1 ) );
	camera.getWorldPosition( input.head.pos );

}

function placeRig( vr ) {

	if ( seated ) {

		// rig = транспорт · сиденье · (поворот и сдвиг, чтобы голова оказалась на месте глаз).
		// Сдвиг из настроек: «ближе к ручкам» — глаза вперёд, «выше» — вверх.
		_v.copy( seated.seatEye );
		if ( vr ) _v.add( _v2.set( 0, settings.seat.up, - settings.seat.fwd ) );
		_m.compose( _v, _q.identity(), _one );
		_m.premultiply( seated.group.matrixWorld );
		if ( vr ) {

			// Сел или встал в комнате — через секунду глаза снова на месте глаз в кресле
			const dy = camera.position.y - seatCalib.head.y;
			seatDrift = Math.abs( dy ) > 0.22 ? seatDrift + 1 / 72 : 0;
			if ( seatDrift > 1 ) seatCalib.head.y += dy * 0.08;
			_m2.makeRotationY( - seatCalib.yaw );
			_m.multiply( _m2 );
			_m2.makeTranslation( - seatCalib.head.x, - seatCalib.head.y, - seatCalib.head.z );
			_m.multiply( _m2 );

		} else {

			camera.position.set( 0, 0, 0 );
			camera.rotation.set( desktop.pitch, desktop.yaw, 0, 'YXZ' );

		}

		_m.decompose( rig.position, rig.quaternion, _v );
		rig.scale.set( 1, 1, 1 );
		rig.updateMatrixWorld( true );
		return;

	}

	const p = sim.player.pos;
	rig.quaternion.setFromAxisAngle( _yAxis, yaw );
	if ( vr ) {

		_v.set( headLocal.x, 0, headLocal.z ).applyAxisAngle( _yAxis, yaw );
		rig.position.set( p.x - _v.x, p.y - CFG.feetBelowCenter + sim.player.viewDrop, p.z - _v.z );

	} else {

		rig.position.set( p.x, p.y - CFG.feetBelowCenter + sim.player.viewDrop, p.z );
		camera.position.set( 0, CFG.feetBelowCenter + CFG.eyeAboveCenter, 0 );
		camera.rotation.set( desktop.pitch, 0, 0, 'YXZ' );

	}

	rig.updateMatrixWorld( true );

}

function handOrigin( i, out ) {

	if ( renderer.xr.isPresenting ) {

		const g = xrInput.gripFor( i );
		if ( g ) return g.getWorldPosition( out );

	}

	return out.copy( input.hands[ i ].pos );

}

function cableOrigin( i, out ) {

	// Разведчик: тросы выходят из лебёдок на поясе; паутина и крюк — из дула гаджета в руке
	if ( sim.modeName === 'odm' && belt.group.visible ) return belt.launcher( i, out );
	if ( sim.modeName === 'odm' ) {

		const p = sim.player.pos;
		return out.set( i === 0 ? - 0.2 : 0.2, - 0.2, 0 ).applyAxisAngle( _yAxis, input.head.yaw ).add( p );

	}

	if ( hands[ i ].root.visible ) return hands[ i ].muzzleWorld( out );
	return handOrigin( i, out );

}

const _tipPos = new THREE.Vector3();
function updateCables() {

	const hooks = seated ? [] : sim.mode.hooks || [];
	for ( let i = 0; i < 2; i ++ ) {

		let hook = hooks[ i ];
		let hand = i;
		if ( sim.modeName === 'bat' && ! seated ) {

			hook = i === 0 ? sim.mode.hook : null;
			hand = sim.mode.hookHand;

		}

		if ( ! hook || ! hook.visible ) {

			cables[ i ].update( null, null, false );
			continue;

		}

		cableOrigin( hand, _v2 );
		// наконечник летит из дула к цели (а не из центра тела)
		_tipPos.copy( _v2 ).lerp( hook.anchor, hook.tipFraction );
		cables[ i ].update( _v2, _tipPos, true );

	}

}

function updateHands( dt ) {

	const vr = renderer.xr.isPresenting;
	for ( let s = 0; s < 2; s ++ ) {

		const h = hands[ s ];
		const hi = input.hands[ s ];
		if ( vr ) {

			const g = xrInput.gripFor( s ), c = xrInput.controllerFor( s );
			h.root.visible = !! ( g && c && hi.connected );
			if ( ! h.root.visible ) continue;
			g.getWorldPosition( h.root.position );
			c.getWorldQuaternion( h.root.quaternion );

		} else {

			h.root.visible = playing && ! menu.open;
			if ( ! h.root.visible ) continue;
			h.root.position.copy( hi.pos );
			camera.getWorldQuaternion( h.root.quaternion );

		}

		h.update( dt, hi );

	}

	// Ночной страж: крюкомёт в руке или на поясе
	const bat = ! seated && sim.modeName === 'bat' ? sim.mode : null;
	for ( let s = 0; s < 2; s ++ ) hands[ s ].setGunHeld( !! bat && bat.gunHand === s );
	belt.update( dt, input.head.pos, input.head.yaw, seated || ! vr ? 'none' : sim.modeName, !! bat && bat.gunHand < 0, !! bat?.handNearHolster );

	// Экран на запястье: выбор персонажа и кнопка меню (жмём указательным пальцем правой руки)
	if ( vr && hands[ 0 ].root.visible && hands[ 1 ].root.visible ) {

		const id = wrist.update( dt, hands[ 1 ].tip.getWorldPosition( _tip ), input.head.pos );
		if ( id ) {

			xrInput.haptic( 1, 0.5, 30 );
			audio.click( 900, 0.04, 0.25 );
			if ( id === 'menu' ) {

				if ( menu.open ) closeMenu();
				else openMenu();

			} else if ( id.startsWith( 'mode:' ) ) sim.setMode( id.slice( 5 ) );

		}

	}

	// Индикатор на правой манжете: зелёный — гарпун/паутина/крюк достанет до цели
	ledTimer -= dt;
	if ( ledTimer <= 0 ) {

		ledTimer = 0.1;
		const range = ! seated && ( sim.mode.range ?? sim.mode.c?.range );
		if ( ! range ) hands[ 1 ].setIndicator( seated ? 0x7fdcff : 0x334455 );
		else {

			const R = input.hands[ 1 ];
			const hit = world.collision.raycast( R.aimOrigin, R.aim, range );
			hands[ 1 ].setIndicator( hit ? 0x46e07a : 0xd0442a );

		}

		const gas = sim.player.gas;
		hands[ 0 ].setIndicator( sim.modeName === 'odm' && ! seated ? ( gas > 0.25 ? 0x46e07a : 0xffa040 ) : 0x334455 );

	}

}

// Деревья валятся: телом или транспортом на скорости, клинками Разведчика — взмахом
const TREE_HIT = { car: 1.3, flycar: 1.3, heli: 3.5, plane: 5, ufo: 3.4 };
const _bladeA = new THREE.Vector3(), _bladeB = new THREE.Vector3(), _bladeV = new THREE.Vector3();
function updateTrees() {

	const trees = world?.trees;
	if ( ! trees || ! ( renderer.xr.isPresenting || playing ) ) return;
	if ( seated ) {

		const p = seated.phys;
		const r = seated.kind === 'flycar' && p.mode === 'fly' ? 3.4 : TREE_HIT[ seated.kind ];
		const damp = trees.hit( p.pos, p.vel, r, { trunkSpeed: 3, crownSpeed: 5 } );
		if ( damp < 1 ) {

			p.vel.multiplyScalar( 0.5 + damp * 0.5 );
			xrInput.haptic( 0, 0.6, 60 );
			xrInput.haptic( 1, 0.6, 60 );

		}

		return;

	}

	const p = sim.player;
	const damp = trees.hit( p.pos, p.vel, CFG.bodyR, { trunkSpeed: 7, crownSpeed: 14 } );
	if ( damp < 1 ) {

		p.vel.multiplyScalar( damp );
		xrInput.haptic( 0, 0.6, 50 );
		xrInput.haptic( 1, 0.6, 50 );

	}

	// Разведчик: взмах клинком по стволу (скорость клинка = рука + полёт)
	if ( sim.modeName === 'odm' && renderer.xr.isPresenting ) {

		for ( let s = 0; s < 2; s ++ ) {

			if ( ! hands[ s ].root.visible || ! hands[ s ].bladeSegment( _bladeA, _bladeB ) ) continue;
			_bladeV.copy( input.hands[ s ].vel ).add( p.vel );
			if ( trees.slash( _bladeA, _bladeB, _bladeV ) ) xrInput.haptic( s, 1, 80 );

		}

	}

}

let capeBuzz = 0;
function updateCape( dt ) {

	const open = ! seated && sim.modeName === 'bat' && sim.mode.gliding;
	const speed = sim.player.vel.length();
	audio.cape( open && ( renderer.xr.isPresenting || playing ), speed );
	// лёгкая дрожь в руках, пока плащ держит поток
	capeBuzz -= dt;
	if ( open && capeBuzz <= 0 ) {

		capeBuzz = 0.25;
		const a = Math.min( 0.35, 0.06 + speed / 120 );
		xrInput.haptic( 0, a, 60 );
		xrInput.haptic( 1, a, 60 );

	}

	cape.update( dt, {
		open,
		headPos: input.head.pos,
		yaw: input.head.yaw,
		hands: [ handOrigin( 0, _v ), handOrigin( 1, _v2 ) ],
		vel: sim.player.vel,
	} );

}

function updateHud( dt ) {

	hudTimer -= dt;
	if ( hudTimer > 0 ) return;
	hudTimer = 0.1;
	const p = sim.player;
	let info;
	if ( seated ) {

		info = {
			mode: seated.label,
			speed: Math.round( seated.phys.speed * 3.6 ),
			alt: Math.max( 0, Math.round( seated.altM ?? 0 ) ),
			state: renderer.xr.isPresenting ? 'B — выйти · меню на запястье' : '',
		};

	} else {

		const st = sim.mode.status?.( sim ) || {};
		const ground = world.collision.ground ? world.collision.ground.at( p.pos.x, p.pos.z ) : 0;
		info = {
			mode: sim.mode.label,
			speed: Math.round( p.vel.length() * 3.6 ),
			alt: Math.max( 0, Math.round( p.pos.y - CFG.feetBelowCenter - ground ) ),
			gas: st.gas,
			state: nearVehicle ? `B — сесть: ${nearVehicle.label}` : st.state || '',
		};

	}

	if ( renderer.xr.isPresenting ) {

		info.hint = seated ? 'B — выйти' : '';
		wrist.setInfo( info, sim.modeName );

	}
	else if ( playing ) {

		const hint = seated ? VEHICLE_HINTS.pc[ seated.kind ] : MODE_HINTS.pc[ sim.modeName ];
		const esc = ( t ) => String( t ).replace( /[&<>]/g, ( ch ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;' } )[ ch ] );
		const keys = [ ...parseHints( hint ), { key: 'Tab', text: 'меню' } ].map( ( h ) => `<div>${h.key ? `<kbd>${esc( h.key )}</kbd>` : ''}${esc( h.text )}</div>` ).join( '' );
		ui.hud.innerHTML = `<div class="top"><span class="mode">${esc( info.mode )}</span><span class="alt"><span class="icon">height</span>${info.alt} м</span></div>` +
			`<div class="speed"><b>${info.speed}</b><span>км/ч</span></div>` +
			( info.gas !== undefined ? `<div class="gas${info.gas < 0.25 ? ' low' : ''}"><i style="width:${Math.round( info.gas * 100 )}%"></i></div>` : '' ) +
			( info.state ? ( ( st ) => `<div class="state">${st.key ? `<kbd>${esc( st.key )}</kbd>` : ''}${esc( st.text )}</div>` )( parseHints( info.state )[ 0 ] ) : '' ) +
			`<div class="keys">${keys}</div>`;
		// подсветка прицела, если есть куда зацепиться
		const range = ! seated && ( sim.mode.range ?? sim.mode.c?.range );
		const hit = range ? world.collision.raycast( input.head.pos, input.head.fwd, range ) : null;
		ui.cross.classList.toggle( 'hit', !! hit );

	}

}

function readInput( vr, dt ) {

	if ( vr ) {

		readHeadXR();
		xrInput.read( input, dt );

	} else {

		const fv = window.__game?.forceView; // для автотестов-скриншотов
		if ( fv ) {

			desktop.yaw = fv.yaw;
			desktop.pitch = fv.pitch;

		}

		desktop.profile = ! menu.open && ! seated && sim.modeName === 'odm' ? 'odm' : 'default';
		// камера должна смотреть туда же, куда целимся в этом кадре
		if ( seated ) placeRig( false );
		else {

			rig.quaternion.setFromAxisAngle( _yAxis, desktop.yaw );
			camera.rotation.set( desktop.pitch, 0, 0, 'YXZ' );
			rig.updateMatrixWorld( true );

		}

		desktop.read( input, camera );
		if ( ! seated ) yaw = desktop.yaw;

	}

	if ( maskTriggers ) {

		// после закрытия меню курки молчат, пока их не отпустят
		if ( input.hands.every( ( h ) => h.trigger < 0.2 ) ) maskTriggers = false;
		else for ( const h of input.hands ) h.trigger = 0;

	}

	updateEdges( input, edges );

}

function update( dt ) {

	const vr = renderer.xr.isPresenting;
	if ( ! sim ) return;
	const active = vr || playing;

	readInput( vr, dt );
	sim.modes.bat.autoDraw = ! vr; // в шлеме крюкомёт берём с пояса, на ПК он всегда в руке

	if ( active && input.menuDown ) {

		if ( menu.open ) closeMenu();
		else openMenu();

	}

	if ( menu.open ) {

		const id = menu.update( input );
		if ( id ) menuAction( id );
		// игра на паузе: мир стоит, руки и меню живут
		if ( vr ) hadHead = false;
		placeRig( vr );
		updateHands( dt );
		updateCables();
		audio.update( 0, false );
		audio.engine( null );
		audio.cape( false );
		return;

	}

	let exitedNow = false;
	if ( seated ) {

		if ( active && input.bDown ) {

			exitVehicle();
			exitedNow = true; // эта же B не должна посадить обратно

		} else {

			if ( vr ) {

				seated.updateGrabs( input );
				seated.updatePokes( [ hands[ 0 ].tip.getWorldPosition( _tip ), hands[ 1 ].tip.getWorldPosition( _tip2 ) ], dt );

			}
			if ( active ) seated.readControls( input, dt, vr ? null : desktop.keys );
			else seated.idleControls( dt );
			if ( vr && input.aDown && seated.kind === 'car' ) audio.horn();
			if ( vr && input.xDown && seated.kind === 'flycar' ) audio.horn();
			seated.step( world.collision, dt );
			seated.altM = seated.altitude( world.collision );
			seated.sync( dt );
			if ( seated.phys.impact > 6 ) {

				xrInput.haptic( 0, Math.min( 1, seated.phys.impact / 15 ), 60 );
				xrInput.haptic( 1, Math.min( 1, seated.phys.impact / 15 ), 60 );
				audio.click( 110, 0.15, Math.min( 0.6, seated.phys.impact / 25 ) );

			}

			// тело игрока едет вместе с транспортом
			seated.worldPoint( seated.seatEye, sim.player.pos );
			sim.player.vel.copy( seated.phys.vel );

		}

	}

	if ( ! seated ) {

		let snap = 0;
		if ( vr ) {

			// Шаг в комнате переносим на тело (с учётом поворота rig)
			if ( hadHead ) {

				_v.set( headLocal.x - prevHeadLocal.x, 0, headLocal.z - prevHeadLocal.z ).applyAxisAngle( _yAxis, yaw );
				if ( _v.lengthSq() < 1 ) sim.player.pos.add( _v );

			}

			prevHeadLocal.copy( headLocal );
			hadHead = true;
			// Правый стик: поворот рывком (у Разведчика на тросе он занят облётом)
			const busy = sim.modeName === 'odm' && sim.mode.hooks.some( ( h ) => h.attached );
			const sx = input.look.x;
			if ( ! busy && Math.abs( sx ) > 0.7 && snapReady ) {

				snap = sx > 0 ? - Math.PI / 6 : Math.PI / 6;
				snapReady = false;
				yaw += snap;
				xrInput.resetMotion();

			} else if ( Math.abs( sx ) < 0.3 ) snapReady = true;

		}

		nearVehicle = active ? vehicles.nearest( sim.player.pos ) : null;
		for ( const v of vehicles.list ) v.prompt.visible = v === nearVehicle;

		if ( nearVehicle && input.bDown && ! exitedNow ) {

			enterVehicle( nearVehicle );

		} else if ( active ) {

			sim.step( input, dt );

		}

		// На стене обогнули угол — плавно поворачиваем вид вместе со стеной
		pendingTurn += sim.crawl.takeTurn();
		if ( ! sim.crawl.active ) pendingTurn *= Math.exp( - dt * 10 );
		if ( Math.abs( pendingTurn ) > 1e-4 ) {

			const t = THREE.MathUtils.clamp( pendingTurn, - 2.5 * dt, 2.5 * dt );
			pendingTurn -= t;
			if ( vr ) {

				yaw += t;
				xrInput.rotateMotion( t );

			} else {

				desktop.yaw += t;
				yaw = desktop.yaw;

			}

		}

		vignette.update( dt, sim.player.vel.length(), sim.player.lastAcc.length(), snap !== 0 );

	} else {

		nearVehicle = null;
		vignette.update( dt, seated.phys.speed * 0.6, 0, false );

	}

	vehicles.updateIdle( dt, seated );
	updateTrees();
	placeRig( vr );
	updateHands( dt );
	updateCape( dt );
	updateCables();
	updateHud( dt );
	// мир вокруг камеры: трава подгружается, поваленные деревья падают и встают
	camera.getWorldPosition( _v );
	world?.update?.( _v, dt );

	if ( seated ) {

		const p = seated.phys;
		const k = seated.kind;
		const plane = k === 'plane' || ( k === 'flycar' && p.mode === 'fly' );
		const rpm = k === 'heli' ? p.rotor : k === 'plane' ? p.rpm / 2750 : plane ? 0.3 + 0.7 * p.air.throttle : Math.min( 1, p.speed / ( k === 'ufo' ? 60 : 40 ) );
		const load = k === 'heli' ? ( seated.ctl.collective || 0 ) : k === 'ufo' ? ( seated.ctl.boost ? 1 : 0.3 ) : ( seated.ctl.throttle || 0 );
		audio.engine( active ? ( k === 'flycar' ? ( plane ? 'plane' : 'car' ) : k ) : null, rpm, load );
		audio.update( active ? p.speed * 0.5 : 0, false );

	} else {

		const speed = sim.player.vel.length();
		const gasOn = sim.modeName === 'odm' && ( sim.mode.thrusting || sim.mode.reeling.some( Boolean ) || sim.mode.converge );
		audio.update( active ? speed : 0, gasOn && active );

	}

}

function render( dt ) {

	camera.getWorldPosition( _v );
	banner.update( dt );
	sky.position.copy( _v );
	renderer.render( scene, camera );

}

function frame( time ) {

	timer.update( time );
	const dt = Math.min( timer.getDelta(), 1 / 20 );
	if ( window.__game?.manual ) {

		render( 0 );
		return;

	}

	update( dt );
	render( dt );

}

// Для автотестов: n кадров по dt без реального времени
function advance( n, dt = 1 / 72 ) {

	for ( let i = 0; i < n; i ++ ) {

		update( dt );
		banner.update( dt );

	}

	hudTimer = 0;
	updateHud( 0 );

}

// Шрифт и иконки Material подгружаются асинхронно — меню и запястье перерисуются, когда будут готовы
onFonts( () => {

	menu.draw( true );
	wrist.lastKey = '';
	wrist.draw();

} );

renderer.setAnimationLoop( frame );
startup();

async function startup() {

	await refreshMaps();
	if ( ! installedMaps.length ) $( 'map-add' ).open = true; // карт ещё нет — сразу видно, как добавить
	// ?map=<ссылка на .flymap> — скачать, установить и открыть (удобно для шлема и автотестов)
	const mapUrl = params.get( 'map' );
	if ( mapUrl ) {

		const m = await addMap( () => downloadMap( mapUrl, ( f ) => setStatus( `Скачиваю карту: ${Math.round( f * 100 )}%` ) ), 'Скачиваю карту' );
		const url = new URL( location.href );
		url.searchParams.delete( 'map' );
		if ( m ) {

			worldId = m.id;
			url.searchParams.set( 'world', m.id );

		}

		history.replaceState( null, '', url );

	}

	await loadWorld();

}
