import * as THREE from 'three';
import { CFG } from './config.ts';
import { Simulation, type SimEventArgs } from './physics/sim.ts';
import { makeInput, makeEdgeState, updateEdges, type Input } from './physics/input.ts';
import { XRInput } from './app/xrInput.ts';
import { Rumble } from './app/rumble.ts';
import { DesktopInput } from './app/desktopInput.ts';
import { Journal } from './app/journal.ts';
import { createSky } from './render/sky.ts';
import { Cable } from './render/cables.ts';
import { HandModel, VEHICLE_LOOK } from './render/handModel.ts';
import { Cape } from './render/cape.ts';
import { Banner } from './render/hud.ts';
import { WristPanel } from './render/wristPanel.ts';
import { Belt } from './render/belt.ts';
import { Vignette } from './render/vignette.ts';
import { GameAudio } from './audio.ts';
import { createTestCity } from './world/testCity.ts';
import { createPackageWorld } from './world/osmWorld.ts';
import { openFlymap } from './world/flymap/package.ts';
import { listMaps, getMap, installMap, deleteMap, downloadMap, storageInfo } from './world/flymap/store.ts';
import { ModManager } from './mods/manager.ts';
import { formatKeyLabel } from './mods/api.ts';
import { downloadMod } from './mods/store.ts';
import type { ModManifest } from './mods/format.ts';
import { parseGitHubRepo, repoGitHubUrl, type RepoItem } from './repos/format.ts';
import { addRepo, downloadRepoItem, loadRepos, refreshRepo, removeRepo, type SavedRepo } from './repos/store.ts';
import { VehicleManager } from './vehicles/manager.ts';
import type { Vehicle, VehicleFx } from './vehicles/vehicles.ts';
import { BUILTIN_MODS } from './builtin/index.ts';
import { spawnsOf, type HeroDef, type HeroFrame, type HeroGear, type VehicleDef } from './content/types.ts';
import type { GameWorld } from './world/world.ts';
import type { MapSummary } from './world/flymap/store.ts';
import type { WristInfo } from './render/wristPanel.ts';
import type { MenuState } from './render/vrMenu.ts';
import type { Manifest } from './world/flymap/format.ts';
import { AREA_TYPES } from './world/landcover.ts';
import { VRMenu, AREA_LABELS } from './render/vrMenu.ts';
import { ActionWheel } from './render/actionWheel.ts';
import { WristRadar } from './render/wristRadar.ts';
import { VRMapPanel } from './render/vrMapPanel.ts';
import { PCMapUI } from './render/pcMapUi.ts';
import { WaypointBeacon } from './render/waypointBeacon.ts';
import { MapAtlas, RADAR_RANGES, compassHeading, type MapMarker, type MapSnapshot, type MapWaypoint } from './render/worldMap.ts';
import { parseHints, onFonts } from './ui/m3.ts';
import { Multiplayer } from './net/multiplayer.ts';
import type { PoseFrame } from './net/protocol.ts';

// Ручки для автотестов и скриншотов (tools/*.ts): объект собирает loadWorld(), внутри — всё подряд.
// До первой загрузки мира его нет: игра читает его через ?., а инструменты сначала ждут __game.sim.
interface GameDebug {
	sim: Simulation;
	world: GameWorld;
	vehicles: VehicleManager;
	readonly seated: Vehicle | null;
	input: Input;
	renderer: THREE.WebGLRenderer;
	camera: THREE.PerspectiveCamera;
	scene: THREE.Scene;
	rig: THREE.Group;
	desktop: DesktopInput;
	cables: Cable[];
	hands: HandModel[];
	cape: Cape;
	menu: VRMenu;
	wheel: ActionWheel;
	wrist: WristPanel;
	wristRadar: WristRadar;
	vrMap: VRMapPanel;
	pcMap: PCMapUI;
	readonly mapAtlas: MapAtlas | null;
	belt: Belt;
	banner: Banner;
	mp: Multiplayer;
	advance: typeof advance;
	menuAction: typeof menuAction;
	enterVehicle: typeof enterVehicle;
	exitVehicle: typeof exitVehicle;
	openMenu: typeof openMenu;
	closeMenu: typeof closeMenu;
	openMap: typeof openMap;
	closeMap: typeof closeMap;
	setWaypoint: typeof setWaypoint;
	clearWaypoint: typeof clearWaypoint;
	teleportTo: typeof teleportTo;
	switchWorld: typeof switchWorld;
	installMapFromUrl( url: string ): Promise<Manifest | null>;
	mods: {
		list(): ReturnType<ModManager['list']>;
		actions(): ReturnType<ModManager['actions']>;
		runAction( id: string ): boolean;
		installFromUrl( url: string ): Promise<ModManifest | null>;
		setEnabled( id: string, on: boolean ): Promise<boolean>;
	};
	repos: {
		list(): SavedRepo[];
		add( input: string ): Promise<SavedRepo>;
		remove( slug: string ): SavedRepo[];
		refresh( slug: string ): Promise<SavedRepo>;
	};
	worldInfo(): {
		id: string; name?: string; buildings?: number; attribution?: string;
		imagery: { source: string | null; zoom: number | null } | null;
		detail: { chunks: number; zoom: number; loaded: number } | null;
	};
	setPlaying( v: boolean ): void;
	manual?: boolean; // кадры рисует сам тест (advance + render)
	forceView?: { yaw: number; pitch: number } | null; // куда смотреть на ПК
}
declare global {
	interface Window { __game: GameDebug }
}

const params = new URLSearchParams( location.search );
let worldId = params.get( 'world' ) || 'test';
const store = {

	// d — что вернуть, если ничего не сохранено
	get<D extends string | null = null>( k: string, d: D = null as D ): string | D {

		try {

			// ключи 'flyvr.*' — со времён старого названия: не меняем, иначе пропадут сохранённые настройки
			return localStorage.getItem( 'flyvr.' + k ) ?? d;

		} catch ( e ) {

			return d;

		}

	},
	set( k: string, v: string ) {

		try {

			localStorage.setItem( 'flyvr.' + k, v );

		} catch ( e ) { /* приватный режим */ }

	},

};

// Настройки (сохраняются в браузере): слои мира, громкость, полигоны по типам, сиденье, клинки
const hex = ( c: number ) => '#' + c.toString( 16 ).padStart( 6, '0' );
const AREA_DEFAULTS: Record<string, { c: string; o: number }> = { ground: { c: '#6a9a40', o: 0 } };
for ( const [ t, st ] of Object.entries( AREA_TYPES ) ) AREA_DEFAULTS[ t ] = { c: hex( st.color ), o: 1 };
// Ползунки «тонкой настройки» на странице: как читать/писать значение и как подписать
const TUNE: Record<string, { get: () => number; set: ( v: number ) => void; fmt: ( v: number ) => string }> = {
	fwd: { get: () => Math.round( settings.seat.fwd * 100 ), set: ( v ) => ( settings.seat.fwd = v / 100 ), fmt: ( v ) => `${v} см` },
	up: { get: () => Math.round( settings.seat.up * 100 ), set: ( v ) => ( settings.seat.up = v / 100 ), fmt: ( v ) => `${v} см` },
	webRange: { get: () => settings.web.range, set: ( v ) => ( settings.web.range = v ), fmt: ( v ) => `${v} м` },
	webLen: { get: () => settings.web.len, set: ( v ) => ( settings.web.len = v ), fmt: ( v ) => `${v} м` },
};
const AREA_ORDER = [ 'grass', 'wood', 'pitch', 'tartan', 'playground', 'parking', 'water', 'ground' ];
const AREA_PALETTE = [ '#6f9a4a', '#86b852', '#5fa33a', '#7fc464', '#3f7a2c', '#4d6b38', '#9ac46a', '#b7a07a',
	'#a9564a', '#c9b37a', '#5a5d61', '#3f6b86', '#2f8fb0', '#c9c9c9' ];
// Настройки: ключи приходят из data-атрибутов и id кнопок меню, поэтому словари
const settings: {
	layers: Record<string, boolean>;
	vol: Record<string, number>;
	areas: Record<string, { c: string; o: number }>;
	seat: Record<string, number> & { fwd: number; up: number };
	web: Record<string, number> & { range: number; len: number };
} = {
	layers: { roads: true, lawns: true, grass: true, fences: true, trees: true, imagery: true, nearDetail: true, radar: true },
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

const $ = <T extends HTMLElement = HTMLElement>( id: string ) => document.getElementById( id ) as T;
const ui = {
	menu: $( 'menu' ), status: $( 'status' ), enterVR: $<HTMLButtonElement>( 'enter-vr' ), playPC: $<HTMLButtonElement>( 'play-pc' ),
	hud: $( 'hud' ), cross: $( 'cross' ), radar: $( 'radar' ), mapOverlay: $( 'map-overlay' ), attribution: $( 'attribution' ), comfort: $<HTMLInputElement>( 'comfort' ),
	modAdd: $<HTMLDetailsElement>( 'mod-add' ), modUrl: $<HTMLInputElement>( 'mod-url' ),
	repoSection: $( 'repos-section' ), repoSlug: $<HTMLInputElement>( 'repo-slug' ),
	repoAddGo: $<HTMLButtonElement>( 'repo-add-go' ), repos: $( 'repos' ),
	journalOn: $<HTMLInputElement>( 'journal-on' ), journalStatus: $( 'journal-status' ),
	journalDownload: $<HTMLButtonElement>( 'journal-download' ), journalClear: $<HTMLButtonElement>( 'journal-clear' ),
};

const DEFAULT_CABLE = { color: 0x2b2b2b, tipColor: 0xc0c6cc, radius: 0.012 };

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
const rumble = new Rumble( ( side, v, ms ) => xrInput.haptic( side, v, ms ) );
const desktop = new DesktopInput( renderer.domElement );
const audio = new GameAudio();
audio.setVolumes( settings.vol );
const hands = [ new HandModel( 0 ), new HandModel( 1 ) ];
for ( const h of hands ) scene.add( h.root );
const wrist = new WristPanel();
wrist.mesh.position.set( 0, 0, 0.002 );
hands[ 0 ].screenMount.add( wrist.mesh );
const wristRadar = new WristRadar();
wristRadar.mesh.position.set( 0, 0, 0.002 );
wristRadar.mesh.visible = false;
hands[ 1 ].screenMount.add( wristRadar.mesh );
const belt = new Belt();
scene.add( belt.group );
const beacon = new WaypointBeacon();
scene.add( beacon.group );
const banner = new Banner();
const journal = new Journal();
const vignette = new Vignette();
camera.add( banner.mesh, vignette.mesh );
const cape = new Cape();
scene.add( cape.mesh );
const menu = new VRMenu();
scene.add( ...menu.objects );
const vrMap = new VRMapPanel();
scene.add( ...vrMap.objects );
const actionWheel = new ActionWheel();
rig.add( actionWheel.mesh );

const cables = [ new Cable(), new Cable() ];
for ( const c of cables ) scene.add( c.group );

// ---------- Мир и симуляция ----------
// Мир, симуляция и транспорт появляются в loadWorld(); до первой загрузки — null
let world: GameWorld | null = null;
let sim: Simulation | null = null;
let vehicles: VehicleManager | null = null;
let seated: Vehicle | null = null; // транспорт, в котором сидим
let seatVy = 0;
const seatCalib = { head: new THREE.Vector3(), yaw: 0 };
let playing = false; // на ПК: идёт игра (мышь захвачена)
let yaw = 0;
const headLocal = new THREE.Vector3();
const prevHeadLocal = new THREE.Vector3();
let hadHead = false;
let snapReady = true;
let maskTriggers = false;
let maskSticks = false;
let nearVehicle: Vehicle | null = null;
let loading = false;
let seatDrift = 0; // сколько секунд голова не на высоте сиденья (сел/встал в комнате)
let pendingTurn = 0; // поворот вида на углу стены, который ещё не применили
let mapAtlas: MapAtlas | null = null;
let waypoint: MapWaypoint | null = null;
let waypointSurfaceY = 0;
let pcMapOpen = false;
let relockTimer: ReturnType<typeof setTimeout> | null = null;
let radarRangeIdx = 0;
const modMarkers = new Map<string, MapMarker>();

const pcMap = new PCMapUI( {
	onSetWaypoint( x, z ) {

		setWaypoint( x, z );
		audio.click( 680, 0.04, 0.2 );
		if ( mapAtlas && sim ) pcMap.drawFull( mapAtlas, buildMapSnapshot() );

	},
	onClearWaypoint() {

		clearWaypoint();
		audio.click( 520, 0.04, 0.15 );
		if ( mapAtlas && sim ) pcMap.drawFull( mapAtlas, buildMapSnapshot() );

	},
	onTeleport( x, z ) {

		closePcMap( true );
		teleportTo( x, z );

	},
	onClose() {

		closePcMap( true );

	},
} );

const modManager = new ModManager( {
	scene,
	renderer,
	camera,
	menu,
	audio,
	banner,
	CFG,
	getWorld: () => world,
	getSim: () => sim,
	getVehicles: () => vehicles,
	getSeated: () => seated,
	getLookDirection: ( out ) => {

		if ( sim ) return out.copy( input.head.fwd );
		return camera.getWorldDirection( out );

	},
	getGame: () => window.__game,
	prefs: { get: ( k ) => store.get( k ), set: ( k, v ) => store.set( k, v ) },
	map: {
		addMarker( marker ) {

			modMarkers.set( marker.id, marker );
			return () => {

				if ( modMarkers.get( marker.id ) === marker ) modMarkers.delete( marker.id );

			};

		},
	},
	onModsChange: () => {

		refreshMods();
		hudTimer = 0;
		if ( menu.open ) menu.setState( menuState() );

	},
}, BUILTIN_MODS );

const mp = new Multiplayer( {
	scene,
	camera,
	menu,
	store: { get: ( k ) => store.get( k ), set: ( k, v ) => store.set( k, v ) },
	hero: ( id ) => modManager.heroes.get( id ),
	skins: () => modManager.skins.list(),
	createVehicle: ( kind ) => {

		const def = modManager.vehicles.get( kind );
		if ( ! def ) return null;
		const v = def.create( CFG );
		v.kind = def.id;
		v.label = def.label;
		return v;

	},
	banner: ( title, subtitle, seconds ) => banner.show( title, subtitle, seconds ),
	capture: captureNetPose,
	local: () => sim && world && ! loading ? { map: worldId, hero: sim.modeName, vehicle: seated?.kind ?? null } : null,
	mapTitle: ( id ) => mapTitle( id ),
	hasMap: ( id ) => id in BUILTIN_MAPS || installedMaps.some( ( m ) => m.id === id ),
	switchWorld: ( id ) => switchWorld( id ),
	teleport: ( x, z ) => teleportTo( x, z ),
	pageVisible: () => ! ui.menu.hidden && ! renderer.xr.isPresenting,
	changed: () => {

		if ( menu.open && sim ) menu.setState( menuState() );

	},
} );
modManager.skins.onChange( () => mp.renderSkinUi() );

function hero( id: string ): HeroDef {

	const h = modManager.heroes.get( id );
	if ( ! h ) throw new Error( `нет героя «${id}»` );
	return h;

}

function vehicleDef( kind: string ): VehicleDef {

	const d = modManager.vehicles.get( kind );
	if ( ! d ) throw new Error( `нет транспорта «${kind}»` );
	return d;

}

const side = () => renderer.xr.isPresenting ? 'vr' : 'pc';
const heroHint = ( pc = ! renderer.xr.isPresenting ) => hero( sim!.modeName ).hints[ pc ? 'pc' : 'vr' ];
const vehicleHint = ( v: Vehicle, pc = ! renderer.xr.isPresenting ) => vehicleDef( v.kind ).hints[ pc ? 'pc' : 'vr' ];

const vehicleFx: VehicleFx = {
	banner: ( title, subtitle, seconds ) => banner.show( title, subtitle, seconds ),
	click: ( freq, dur, gain ) => audio.click( freq, dur, gain ),
	burst: ( opts ) => audio.burst( opts ),
	kick: ( s, v ) => rumble.kick( s, v ),
	both: ( v ) => rumble.both( v ),
};

const NO_GEAR: HeroGear = { belt: null, holsterGun: false, holsterGlow: false, gunHand: - 1, cape: false, gas: false, leftLed: null };
const gear: HeroGear = { ...NO_GEAR };
let frameDt = 0;
const heroCtx = (): HeroFrame => ( {
	dt: frameDt,
	vr: renderer.xr.isPresenting,
	seated: !! seated,
	sim: sim!,
	mode: sim!.mode,
	input,
	world: world!,
	hands,
	belt,
	haptic: ( s, v, ms ) => xrInput.haptic( s, v, ms ),
} );

function syncHeroes() {

	const list = modManager.heroes.list();
	if ( sim ) {

		for ( const id of [ ...sim.order ] ) if ( ! modManager.heroes.has( id ) ) sim.removeHero( id );
		for ( const h of list ) if ( ! sim.modes[ h.id ] ) {

			sim.addHero( h );
			h.settings?.( sim.modes[ h.id ], settings );

		}

		sim.order = list.map( ( h ) => h.id ).filter( ( id ) => sim!.modes[ id ] );

	}

	renderHeroes();
	wrist.setHeroes( list );
	if ( menu.open && sim ) menu.setState( menuState() );

}

function syncVehicles() {

	if ( vehicles ) {

		const kinds = new Set( vehicles.list.map( ( v ) => v.kind ) );
		for ( const k of kinds ) if ( ! modManager.vehicles.has( k ) ) {

			if ( seated?.kind === k ) exitVehicle();
			vehicles.removeKind( k );

		}

	}

	if ( menu.open && sim ) menu.setState( menuState() );

}

modManager.heroes.onChange( syncHeroes );
modManager.vehicles.onChange( syncVehicles );

// Строка состояния: идёт работа — фигура-индикатор, ошибка (текст с «⚠») — красная плашка
function setStatus( text: string ) {

	const error = text.startsWith( '⚠' );
	ui.status.textContent = error ? text.replace( /^⚠\s*/, '' ) : text.replace( /…$/, '' );
	ui.status.classList.toggle( 'error', error );
	ui.status.classList.toggle( 'busy', ! error && ( /…$|\d+%/.test( text ) ) );

}

// Выгрузить текущий мир (геометрию и текстуры), транспорт — тоже
function disposeWorld() {

	if ( actionWheel.open ) actionWheel.cancel();
	if ( vrMap.open ) vrMap.hide();
	if ( pcMapOpen ) closePcMap( false );
	clearWaypoint();
	mapAtlas = null;
	pcMap.clearCache();
	vrMap.clearCache();
	wristRadar.clearCache();
	maskSticks = false;
	if ( ! world ) return;
	modManager.notifyWorldUnload();
	if ( seated ) exitVehicle();
	vehicles?.clear();
	scene.remove( world.group );
	world.dispose?.();
	world.group.traverse( ( o ) => {

		const geo = ( o as THREE.Mesh ).geometry;
		if ( geo && ! geo.userData?.shared ) geo.dispose();
		const mats = Array.isArray( ( o as THREE.Mesh ).material ) ? ( o as THREE.Mesh ).material as THREE.Material[] : ( o as THREE.Mesh ).material ? [ ( o as THREE.Mesh ).material as THREE.Material ] : [];
		for ( const m of mats ) {

			if ( m.userData?.shared ) continue;
			for ( const v of Object.values( m ) ) if ( v && v.isTexture ) v.dispose();
			m.dispose();

		}

	} );
	world = null;

}

// Смена карты без перезагрузки страницы — VR-сессия не прерывается
async function switchWorld( id: string, force = false ) {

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
	document.querySelectorAll<HTMLElement>( '#worlds .map-card' ).forEach( ( a ) => a.classList.toggle( 'active', a.dataset.world === worldId ) );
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
				nearDetail: settings.layers.nearDetail,
				onProgress: ( t ) => setStatus( t ),
			} );

		}

	} catch ( e ) {

		loading = false;
		if ( worldId === 'test' ) throw e;
		console.warn( e );
		// не вышло — открываем тестовый город, чтобы было где играть
		const msg = ( e as Error ).message;
		worldId = 'test';
		const url = new URL( location.href );
		url.searchParams.set( 'world', 'test' );
		history.replaceState( null, '', url );
		await loadWorld();
		setStatus( `⚠ ${msg}. Открыт тестовый город` );
		return;

	}

	scene.add( world.group );
	journal.add( `карта: ${worldId}${worldSummary()}` );
	scene.fog = new THREE.Fog( world.fog.color, world.fog.near, world.fog.far );
	ui.attribution.textContent = world.attribution || '';

	sim = new Simulation( world.collision, CFG, modManager.heroes.list() );
	sim.setSpawn( world.spawn );
	const startMode = params.get( 'mode' ) || store.get( 'mode', 'odm' );
	sim.setMode( modManager.heroes.has( startMode ) ? startMode : sim.order[ 0 ] );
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
	mapAtlas = world.mapData ? new MapAtlas( world.mapData ) : null;
	const atlas = mapAtlas;
	world.mapData?.onSatelliteReady?.( () => {

		if ( mapAtlas !== atlas ) return;
		pcMap.redrawAll();
		vrMap.redrawIfCached();
		wristRadar.redrawIfCached();

	} );
	hadHead = false;
	loading = false;
	applyModeVisuals( sim.modeName );
	highlightMode( sim.modeName );

	const loadedWorld = world;
	const extra = world.buildingCount ? `, ${world.buildingCount} зданий` : '';
	setStatus( `${world.name}${extra}${world.spawnName ? `, старт: ${world.spawnName}` : ''}` );
	world.imageryPromise?.then( ( tex ) => {

		if ( tex && world === loadedWorld ) setStatus( `${loadedWorld.name}${extra}, спутник загружен` );

	} );
	ui.playPC.disabled = false;
	updateVRButton();
	// ручки для автотестов (tools/smoke.ts, tools/scenario.ts)
	window.__game = {
		sim, world, input, renderer, camera, scene, rig, desktop, cables, advance, vehicles, menu, wheel: actionWheel, hands, cape,
		menuAction, enterVehicle, exitVehicle, openMenu, closeMenu, openMap, closeMap, setWaypoint, clearWaypoint, teleportTo, switchWorld,
		wrist, wristRadar, vrMap, pcMap, belt, banner, mp,
		get mapAtlas() {

			return mapAtlas;

		},
		installMapFromUrl: ( url: string ) => addMap( () => downloadMap( url ), 'Скачиваю карту' ),
		mods: {
			list: () => modManager.list(),
			actions: () => modManager.actions(),
			runAction: ( id: string ) => modManager.runAction( id ),
			installFromUrl: ( url: string ) => addMod( () => downloadMod( url ), 'Скачиваю мод' ),
			setEnabled: ( id: string, on: boolean ) => modManager.setEnabled( id, on ),
		},
		repos: {
			list: () => loadRepos(),
			add: async ( input: string ) => {

				const r = await addRepo( input );
				refreshRepos();
				return r;

			},
			remove: ( slug: string ) => {

				const r = removeRepo( slug );
				refreshRepos();
				return r;

			},
			refresh: async ( slug: string ) => {

				const r = await refreshRepo( slug );
				refreshRepos();
				return r;

			},
		},
		worldInfo: () => ( {
			id: worldId, name: world?.name, buildings: world?.buildingCount, attribution: world?.attribution,
			imagery: world?.imagery ? { ...world.imagery } : null,
			detail: world?.detail ? { chunks: world.detail.K, zoom: world.detail.zoom, loaded: world.detail.detailCount } : null,
		} ),
		get seated() {

			return seated;

		},
		setPlaying( v: boolean ) {

			playing = v;
			if ( v && pcMapOpen ) closePcMap( false );
			ui.menu.hidden = v;
			ui.hud.hidden = ! v;
			ui.cross.hidden = ! v;
			syncRadarVisibility();
			if ( v && mapAtlas && settings.layers.radar !== false ) {

				pcMap.updateRadar( 0, mapAtlas, buildMapSnapshot(), RADAR_RANGES[ radarRangeIdx ], settings.layers.imagery !== false ? 'satellite' : 'scheme', true );

			}

		},
	};
	modManager.notifyWorldLoad( world );

}

// Ползунок M3: подпись значения над ним и заливка активной части дорожки
function paintRange( el: HTMLInputElement ) {

	const p = ( + el.value - + el.min ) / ( + el.max - + el.min || 1 );
	el.style.setProperty( '--p', `calc(${( p * 100 ).toFixed( 1 )}% + ${( 2 - p * 4 ).toFixed( 1 )}px)` );

}

function sliderValue( el: HTMLElement, text: string ) {

	const v = el.closest( '.slider' )?.querySelector( '.value' );
	if ( v ) v.textContent = text;

}

document.addEventListener( 'input', ( e ) => {

	if ( ( e.target as HTMLInputElement ).type === 'range' ) paintRange( e.target as HTMLInputElement );

} );

function el( tag: string, cls: string, ...kids: ( Node | string )[] ) {

	const n = document.createElement( tag );
	n.className = cls;
	for ( const k of kids ) n.append( k );
	return n;

}

function applySettings( save = true ) {

	for ( const [ k, on ] of Object.entries( settings.layers ) ) world?.setLayer?.( k, on );
	for ( const [ t, st ] of Object.entries( settings.areas ) ) world?.setAreaStyle?.( t, st.c, st.o );
	audio.setVolumes( settings.vol );
	if ( sim ) for ( const h of modManager.heroes.list() ) if ( sim.modes[ h.id ] ) h.settings?.( sim.modes[ h.id ], settings );
	document.querySelectorAll<HTMLInputElement>( '#layers input[data-layer]' ).forEach( ( el ) => {

		el.checked = settings.layers[ el.dataset.layer! ];

	} );
	document.querySelectorAll<HTMLInputElement>( '#volumes input[data-vol]' ).forEach( ( el ) => {

		el.value = String( Math.round( settings.vol[ el.dataset.vol! ] * 100 ) );
		sliderValue( el, `${el.value}%` );

	} );
	document.querySelectorAll<HTMLInputElement>( '#areas [data-area]' ).forEach( ( el ) => {

		const st = settings.areas[ el.dataset.area! ];
		if ( el.type === 'color' ) el.value = st.c;
		else el.value = String( Math.round( st.o * 100 ) );

	} );
	document.querySelectorAll<HTMLInputElement>( '#tuning input[data-tune]' ).forEach( ( el ) => {

		const t = TUNE[ el.dataset.tune! ];
		el.value = String( t.get() );
		sliderValue( el, t.fmt( t.get() ) );

	} );
	document.querySelectorAll<HTMLInputElement>( 'input[type=range]' ).forEach( paintRange );
	if ( save ) store.set( 'settings', JSON.stringify( settings ) );
	syncRadarVisibility();
	if ( menu.open ) menu.setState( menuState() );

}

function highlightMode( name: string ) {

	document.querySelectorAll<HTMLElement>( '#modes .seg' ).forEach( ( b ) => b.classList.toggle( 'active', b.dataset.mode === name ) );

}

function applyModeVisuals( name: string ) {

	const h = hero( name );
	for ( const hand of hands ) hand.setLook( seated ? VEHICLE_LOOK : h.look );
	for ( const c of cables ) c.setStyle( h.cable ?? DEFAULT_CABLE );

}

function onSimEvent( ...[ type, data ]: SimEventArgs ) {

	switch ( type ) {

		case 'mode': {

			applyModeVisuals( data.name );
			highlightMode( data.name );
			store.set( 'mode', data.name );
			journal.add( `герой: ${data.name}` );
			if ( ! seated ) banner.show( sim!.mode.label, hero( data.name ).hints[ side() ], 3.5 );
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
function menuState(): MenuState {

	return {
		mode: sim!.modeName,
		seated: !! seated,
		comfort: vignette.enabled,
		vehicles: vehicles!.list.length,
		world: worldId,
		worldTitle: mapTitle( worldId ),
		maps: [ { id: 'test', title: BUILTIN_MAPS.test }, ...installedMaps.map( ( m ) => ( { id: m.id, title: m.title } ) ) ],
		heroes: modManager.heroes.list().map( ( h ) => ( { id: h.id, name: h.name, icon: h.icon } ) ),
		spawns: modManager.vehicles.list().flatMap( spawnsOf ),
		modActions: modManager.actions().map( ( a ) => ( { id: a.fullId, label: a.label, icon: a.icon, key: a.key } ) ),
		mods: modManager.list().filter( ( m ) => ! m.builtin ).map( ( m ) => ( { id: m.id, title: m.title, enabled: m.enabled } ) ),
		safeMode: modManager.safeMode,
		loading,
		layers: { ...settings.layers },
		vol: { ...settings.vol },
		areas: JSON.parse( JSON.stringify( settings.areas ) ),
		areaTypes: AREA_ORDER.filter( ( t ) => t === 'ground' ? !! world?.setAreaStyle : world?.areaTypes?.includes( t ) ),
		seat: { ...settings.seat },
		web: { ...settings.web },
		vr: renderer.xr.isPresenting,
		hint: seated ? vehicleHint( seated ) : heroHint(),
		...mp.menuState(),
	};

}

const _snapFwd = new THREE.Vector3();

function syncRadarVisibility() {

	const show = playing && ! pcMapOpen && ! menu.open && ! renderer.xr.isPresenting && !! mapAtlas && settings.layers.radar !== false;
	ui.radar.hidden = ! show;

}

function setWaypoint( x: number, z: number, label?: string ) {

	if ( world?.bounds ) {

		x = THREE.MathUtils.clamp( x, world.bounds.minX, world.bounds.maxX );
		z = THREE.MathUtils.clamp( z, world.bounds.minZ, world.bounds.maxZ );

	}

	waypoint = { x, z, label };
	waypointSurfaceY = world?.surfaceHeightAt ? world.surfaceHeightAt( x, z ) : ( world?.collision.ground?.at( x, z ) ?? 0 );

}

function clearWaypoint() {

	waypoint = null;
	waypointSurfaceY = 0;
	beacon.update( 0, null, input.head.pos, 0 );

}

function cycleRadarRange() {

	radarRangeIdx = ( radarRangeIdx + 1 ) % RADAR_RANGES.length;
	const r = RADAR_RANGES[ radarRangeIdx ];
	wristRadar.manualRange = r;
	if ( playing && ! pcMapOpen && ! menu.open && mapAtlas && sim && settings.layers.radar !== false ) {

		pcMap.updateRadar( 0, mapAtlas, buildMapSnapshot(), r, settings.layers.imagery !== false ? 'satellite' : 'scheme', true );

	}

}

function buildMapSnapshot(): MapSnapshot {

	const p = seated ? seated.phys.pos : sim!.player.pos;
	const speed = seated ? seated.phys.speed : sim!.player.vel.length();
	const ground = world?.collision.ground ? world.collision.ground.at( p.x, p.z ) : 0;
	const alt = seated ? Math.max( 0, Math.round( seated.altM ?? 0 ) ) : Math.max( 0, Math.round( p.y - CFG.feetBelowCenter - ground ) );
	const vs = vehicles ? vehicles.list.map( ( v ) => {

		_snapFwd.set( 0, 0, - 1 ).applyQuaternion( v.phys.quat );
		return {
			x: v.phys.pos.x,
			z: v.phys.pos.z,
			yaw: Math.atan2( - _snapFwd.x, - _snapFwd.z ),
			kind: v.kind,
			label: v.label,
			seated: v === seated,
		};

	} ) : [];

	return {
		x: p.x,
		z: p.z,
		alt,
		speed,
		heading: compassHeading( input.head.fwd.x, input.head.fwd.z ),
		spawn: world ? { x: world.spawn.x, z: world.spawn.z } : { x: 0, z: 0 },
		vehicles: vs,
		waypoint: waypoint ? { ...waypoint } : null,
		markers: [ ...modMarkers.values(), ...mp.markers() ],
	};

}

function teleportTo( x: number, z: number ) {

	if ( ! sim || ! world ) return;
	if ( world.bounds ) {

		const pad = Math.min( 2, ( world.bounds.maxX - world.bounds.minX ) * 0.1 );
		x = THREE.MathUtils.clamp( x, world.bounds.minX + pad, world.bounds.maxX - pad );
		z = THREE.MathUtils.clamp( z, world.bounds.minZ + pad, world.bounds.maxZ - pad );

	}

	if ( seated ) exitVehicle();
	let y = world.surfaceHeightAt ? world.surfaceHeightAt( x, z ) : ( world.collision.ground?.at( x, z ) ?? 0 );
	sim.player.pos.set( x, y + CFG.feetBelowCenter + 0.15, z );
	sim.player.vel.set( 0, 0, 0 );
	sim.player.viewDrop = 0;
	sim.crawl.stop( sim, 'teleport' );
	sim.mode.exit( sim );
	sim.mode.enter( sim );
	hadHead = false;
	xrInput.resetMotion();
	world.update( sim.player.pos, 0 );
	world.ensureCollisionAt?.( x, z );
	const y2 = world.surfaceHeightAt ? world.surfaceHeightAt( x, z ) : y;
	if ( y2 > y ) {

		y = y2;
		sim.player.pos.y = y + CFG.feetBelowCenter + 0.15;

	}

	sim.collide();
	if ( waypoint && Math.hypot( waypoint.x - x, waypoint.z - z ) <= 10 ) clearWaypoint();
	else if ( waypoint && world.surfaceHeightAt ) waypointSurfaceY = world.surfaceHeightAt( waypoint.x, waypoint.z );

	audio.click( 880, 0.06, 0.3 );
	banner.show( 'Телепорт', `${Math.round( x )}, ${Math.round( z )} · ${Math.round( y )} м`, 2 );

}

function openVrMap() {

	if ( ! sim || ! mapAtlas ) return;
	if ( menu.open ) menu.hide();
	rig.updateMatrixWorld( true );
	_v.set( 0, 0, - 1 ).applyQuaternion( camera.quaternion );
	vrMap.show( camera.position, Math.atan2( - _v.x, - _v.z ), rig.matrixWorld, mapAtlas, buildMapSnapshot(), world?.name || 'Карта' );
	audio.click( 900, 0.04, 0.2 );

}

function closeVrMap() {

	if ( ! vrMap.open ) return;
	vrMap.hide();
	maskTriggers = true;
	audio.click( 700, 0.04, 0.15 );

}

function openPcMap() {

	if ( ! sim || ! mapAtlas || renderer.xr.isPresenting || pcMapOpen ) return;
	if ( relockTimer !== null ) {

		clearTimeout( relockTimer );
		relockTimer = null;

	}

	if ( menu.open ) menu.hide();
	pcMapOpen = true;
	playing = false;
	ui.menu.hidden = true;
	ui.hud.hidden = true;
	ui.cross.hidden = true;
	ui.radar.hidden = true;
	ui.mapOverlay.hidden = false;
	pcMap.open( mapAtlas, buildMapSnapshot(), world?.name || 'Карта' );
	document.exitPointerLock?.();
	audio.click( 900, 0.04, 0.2 );

}

function closePcMap( relock = true, showStartMenu = false ) {

	if ( relockTimer !== null ) {

		clearTimeout( relockTimer );
		relockTimer = null;

	}

	if ( ! pcMapOpen ) return;
	pcMapOpen = false;
	pcMap.close();
	ui.mapOverlay.hidden = true;
	audio.click( 700, 0.04, 0.15 );
	if ( ! relock ) {

		playing = false;
		if ( showStartMenu ) ui.menu.hidden = false;
		ui.hud.hidden = true;
		ui.cross.hidden = true;
		syncRadarVisibility();
		return;

	}

	try {

		const res = renderer.domElement.requestPointerLock?.() as unknown as Promise<void> | undefined;
		if ( res && typeof res.catch === 'function' ) {

			res.catch( () => {

				if ( ! pcMapOpen && ! desktop.locked && ! renderer.xr.isPresenting && ! menu.open ) ui.menu.hidden = false;

			} );

		}

	} catch {

		ui.menu.hidden = false;

	}

	relockTimer = setTimeout( () => {

		relockTimer = null;
		if ( ! pcMapOpen && ! desktop.locked && ! renderer.xr.isPresenting && ! menu.open ) ui.menu.hidden = false;

	}, 150 );

}

function openMap() {

	if ( renderer.xr.isPresenting ) openVrMap();
	else openPcMap();

}

function closeMap( relock = true ) {

	if ( renderer.xr.isPresenting ) closeVrMap();
	else closePcMap( relock );

}

function openMenu( page = 'main' ) {

	if ( vrMap.open ) vrMap.hide();
	if ( pcMapOpen ) closePcMap( false, false );
	// в осях rig (кресло транспорта или комната): голова и взгляд локально, «верх» — верх кабины
	rig.updateMatrixWorld( true );
	_v.set( 0, 0, - 1 ).applyQuaternion( camera.quaternion );
	menu.show( camera.position, Math.atan2( - _v.x, - _v.z ), menuState(), rig.matrixWorld, page );
	syncRadarVisibility();
	audio.click( 900, 0.04, 0.2 );

}

function closeMenu() {

	menu.hide();
	maskTriggers = true; // курок, которым нажали «Продолжить», не должен выстрелить
	syncRadarVisibility();
	audio.click( 700, 0.04, 0.15 );

}

function menuAction( id: string ) {

	const [ kind, arg ] = id.split( ':' );
	switch ( kind ) {

		case 'mode':
			sim!.setMode( arg );
			break;
		case 'spawn': {

			const def = modManager.vehicles.list().find( ( d ) => spawnsOf( d ).some( ( q ) => q.id === arg ) );
			if ( ! def ) throw new Error( `нет транспорта «${arg}»` );
			const feet = sim!.feetPosition( new THREE.Vector3() );
			const v = vehicles!.spawn( def, arg, feet, input.head.yaw );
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
			sim!.respawn();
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
			vehicles!.clear();
			break;
		case 'map':
			switchWorld( arg );
			return;
		case 'open-map':
			closeMenu();
			openMap();
			return;
		case 'modact':
			modManager.runAction( id.slice( 7 ) );
			closeMenu();
			return;
		case 'modtoggle': {

			if ( modManager.safeMode ) return;
			const modId = id.slice( 10 );
			const cur = modManager.list().find( ( m ) => m.id === modId );
			if ( cur ) modManager.setEnabled( modId, ! cur.enabled ).then( () => {

				if ( menu.open ) menu.setState( menuState() );

			}, ( e: Error ) => banner.show( 'Мод не выключен', e.message, 3 ) );
			return;

		}
		case 'exit-vr':
			closeMenu();
			renderer.xr.getSession()?.end();
			return;
		case 'exit-pc':
			closeMenu();
			document.exitPointerLock?.();
			return;
		case 'net':
		case 'skin':
			if ( mp.menuAction( id ) ) {

				if ( menu.open ) closeMenu();
				return;

			}

			break;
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

function enterVehicle( v: Vehicle ) {

	if ( seated ) exitVehicle();
	sim!.crawl.stop( sim!, 'vehicle' );
	sim!.mode.exit( sim! );
	sim!.mode.enter( sim! );
	seated = v;
	v.enter();
	journal.add( `сел: ${v.kind}` );
	if ( renderer.xr.isPresenting ) calibrateSeat();
	else {

		desktop.yaw = 0;
		desktop.pitch = - 0.12;

	}

	xrInput.resetMotion();
	applyModeVisuals( sim!.modeName );
	v.fx = vehicleFx;
	seatVy = v.phys.vel.y;
	seatDrift = 0;
	banner.show( ...v.enterBanner( vehicleHint( v ) ) );
	audio.click( 300, 0.08, 0.3 );

}

function exitVehicle() {

	const v = seated;
	if ( ! v ) return;
	// куда смотрит голова сейчас — туда и будем смотреть, выйдя наружу
	const headYawWorld = input.head.yaw;
	v.exit();
	seated = null;
	journal.add( `вышел: ${v.kind}` );
	audio.engine( null );
	const p = sim!.player;
	const out = v.worldPoint( v.exitPoint, new THREE.Vector3() );
	const hit = world!.collision.raycast( out.clone().setY( out.y + 1.5 ), new THREE.Vector3( 0, - 1, 0 ), 4 );
	if ( hit ) p.pos.copy( hit.point ).setY( hit.point.y + CFG.feetBelowCenter + 0.05 );
	else p.pos.copy( out );
	p.vel.copy( v.phys.vel );
	sim!.collide();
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
	applyModeVisuals( sim!.modeName );
	banner.show( sim!.mode.label, heroHint(), 2.5 );

}

// ---------- Карты: встроенный тестовый город + установленные пакеты .flymap ----------
const BUILTIN_MAPS: Record<string, string> = { test: 'Тестовый город' };
let installedMaps: MapSummary[] = [];
const mapTitle = ( id: string ) => BUILTIN_MAPS[ id ] || installedMaps.find( ( m ) => m.id === id )?.title || id;
const mbText = ( n: number ) => n >= 1073741824 ? `${( n / 1073741824 ).toFixed( 1 ).replace( '.', ',' )} ГБ` : n >= 1048576 ? `${( n / 1048576 ).toFixed( n >= 104857600 ? 0 : 1 ).replace( '.', ',' )} МБ` : `${Math.max( 1, Math.round( n / 1024 ) )} КБ`;

async function refreshMaps() {

	installedMaps = await listMaps();
	const box = $( 'worlds' );
	box.querySelectorAll<HTMLElement>( '.map-card.installed' ).forEach( ( a ) => a.remove() );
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

	box.querySelectorAll<HTMLElement>( '.map-card' ).forEach( ( a ) => a.classList.toggle( 'active', a.dataset.world === worldId ) );
	// место в браузере под карты
	const st = await storageInfo();
	if ( st && st.quota ) {

		$( 'map-storage' ).textContent = `Занято ${mbText( st.used )} из ${mbText( st.quota )}`;
		$( 'map-storage-bar' ).style.width = `${Math.max( 1, Math.min( 100, ( st.used / st.quota ) * 100 ) ).toFixed( 1 )}%`;
		$( 'map-storage' ).parentElement!.hidden = false;

	}
	if ( menu.open ) menu.setState( menuState() );
	refreshRepos();

}

// Проверить и установить пакет; ошибки — в строку статуса
async function addMap( getBlob: () => Promise<Blob>, label: string ): Promise<Manifest | null> {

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
		setStatus( '⚠ Карта не добавилась: ' + ( e as Error ).message );
		return null;

	}

}

$( 'map-file' ).addEventListener( 'change', async ( e ) => {

	const f = ( e.target as HTMLInputElement ).files![ 0 ];
	( e.target as HTMLInputElement ).value = '';
	if ( ! f ) return;
	const m = await addMap( async () => f, `Читаю ${f.name}` );
	if ( m ) switchWorld( m.id, true );

} );
$( 'map-url-go' ).addEventListener( 'click', async () => {

	const url = $<HTMLInputElement>( 'map-url' ).value.trim();
	if ( ! url ) return;
	const m = await addMap( () => downloadMap( url, ( f ) => setStatus( `Скачиваю карту: ${Math.round( f * 100 )}%` ) ), 'Скачиваю карту' );
	if ( m ) switchWorld( m.id, true );

} );

// ---------- Моды .flymod ----------
function modCard( m: ReturnType<ModManager[ 'list' ]>[ number ] ) {

	const card = document.createElement( 'div' );
	card.className = 'map-card' + ( m.enabled ? ' active' : ' mod-off' );
	card.dataset.mod = m.id;
	const tile = el( 'span', 'tile', el( 'span', 'icon', m.icon ) );
	const metaParts = [ m.description, m.builtin ? '' : m.author, m.modVersion ? `v${m.modVersion}` : '', m.size ? mbText( m.size ) : '', m.error ? `⚠ ${m.error}` : '' ].filter( Boolean );
	const text = el( 'span', 'text', el( 'span', 'title', m.title ), el( 'span', 'meta', metaParts.join( ' · ' ) ) );

	const sw = document.createElement( 'label' );
	sw.className = 'switch';
	const chk = document.createElement( 'input' );
	chk.type = 'checkbox';
	chk.checked = m.enabled;
	const last = m.enabled && ! modManager.canDisable( m.id );
	chk.disabled = last || ( ! m.builtin && modManager.safeMode );
	chk.title = last ? 'Последний мод с героями: без героя играть нельзя' : m.enabled ? 'Выключить мод' : 'Включить мод';
	chk.addEventListener( 'change', async () => {

		try {

			await modManager.setEnabled( m.id, chk.checked );

		} catch ( e ) {

			setStatus( '⚠ ' + ( e as Error ).message );

		}

		refreshMods();

	} );
	sw.append( chk, el( 'span', 'track' ), el( 'span', 'handle', el( 'span', 'icon', 'check' ) ) );
	card.append( tile, text, sw );
	if ( m.builtin ) return card;

	const del = el( 'button', 'icon-btn danger', el( 'span', 'icon', 'delete' ) );
	del.title = 'Удалить мод из браузера';
	del.addEventListener( 'click', async ( e ) => {

		e.preventDefault();
		e.stopPropagation();
		if ( ! confirm( `Удалить мод «${m.title}» из этого браузера?` ) ) return;
		try {

			await modManager.uninstall( m.id );

		} catch ( err ) {

			setStatus( '⚠ ' + ( err as Error ).message );

		}

		refreshMods();

	} );
	card.append( del );
	return card;

}

function refreshMods() {

	const box = document.getElementById( 'mods' );
	const builtinBox = document.getElementById( 'mods-builtin-list' );
	if ( ! box || ! builtinBox ) return;
	const all = modManager.list();
	builtinBox.replaceChildren( ...all.filter( ( m ) => m.builtin ).map( modCard ) );
	const list = all.filter( ( m ) => ! m.builtin );
	box.innerHTML = '';
	if ( ! list.length ) {

		const empty = el( 'div', 'map-card mod-off',
			el( 'span', 'tile', el( 'span', 'icon', 'hub' ) ),
			el( 'span', 'text', el( 'span', 'title', 'Модов нет' ), el( 'span', 'meta', 'Добавь файл .flymod или ссылку ниже' ) ),
		);
		box.append( empty );

	} else {

		for ( const m of list ) box.append( modCard( m ) );

	}

	refreshRepos();

}

async function addMod( getBlob: () => Promise<Blob>, label: string ): Promise<ModManifest | null> {

	try {

		setStatus( `${label}…` );
		const blob = await getBlob();
		setStatus( 'Проверяю мод…' );
		const m = await modManager.installBlob( blob, { enabled: true } );
		refreshMods();
		setStatus( `Мод «${m.title}» добавлен` );
		return m;

	} catch ( e ) {

		console.error( e );
		setStatus( '⚠ Мод не добавился: ' + ( e as Error ).message );
		return null;

	}

}

document.getElementById( 'mod-file' )?.addEventListener( 'change', async ( e ) => {

	const f = ( e.target as HTMLInputElement ).files![ 0 ];
	( e.target as HTMLInputElement ).value = '';
	if ( ! f ) return;
	await addMod( async () => f, `Читаю ${f.name}` );

} );
document.getElementById( 'mod-url-go' )?.addEventListener( 'click', async () => {

	const url = ui.modUrl.value.trim();
	if ( ! url ) return;
	await addMod( () => downloadMod( url, ( f ) => setStatus( `Скачиваю мод: ${Math.round( f * 100 )}%` ) ), 'Скачиваю мод' );

} );

// ---------- Репозитории карт и модов на GitHub ----------
const repoDownloading = new Map<string, number>();
const repoRefreshing = new Set<string>();
const repoItemKey = ( slug: string, item: RepoItem ) => `${slug.toLowerCase()}:${item.type}:${item.id}`;

function countWord( n: number, one: string, few: string, many: string ) {

	const mod100 = n % 100;
	const mod10 = n % 10;
	if ( mod100 >= 11 && mod100 <= 19 ) return `${n} ${many}`;
	if ( mod10 === 1 ) return `${n} ${one}`;
	if ( mod10 >= 2 && mod10 <= 4 ) return `${n} ${few}`;
	return `${n} ${many}`;

}

function formatRepoDate( ts: number ) {

	return new Date( ts ).toLocaleString( 'ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } );

}

async function installRepoItem( slug: string, item: RepoItem ) {

	const key = repoItemKey( slug, item );
	if ( repoDownloading.has( key ) ) return;
	repoDownloading.set( key, 0 );
	refreshRepos();

	try {

		setStatus( `Скачиваю «${item.title}»…` );
		const blob = await downloadRepoItem( slug, item, ( f ) => {

			repoDownloading.set( key, f );
			const pct = Math.round( f * 100 );
			setStatus( `Скачиваю «${item.title}»: ${pct}%` );
			const btn = ui.repos.querySelector<HTMLButtonElement>( `button[data-repo-item="${CSS.escape( key )}"]` );
			if ( btn ) btn.textContent = `${pct}%`;

		} );

		if ( item.type === 'map' ) {

			setStatus( 'Проверяю карту…' );
			const m = await installMap( blob, { sha256: item.sha256, sourceRepo: slug, expectedId: item.id } );
			repoDownloading.delete( key );
			await refreshMaps();
			setStatus( `Карта «${m.title}» установлена` );

		} else {

			setStatus( 'Проверяю мод…' );
			const m = await modManager.installBlob( blob, { enabled: true, sha256: item.sha256, sourceRepo: slug, expectedId: item.id } );
			repoDownloading.delete( key );
			refreshMods();
			setStatus( `Мод «${m.title}» установлен` );

		}

	} catch ( e ) {

		repoDownloading.delete( key );
		refreshRepos();
		console.error( e );
		setStatus( '⚠ Не удалось установить: ' + ( e as Error ).message );

	}

}

function refreshRepos() {

	const box = ui.repos;
	if ( ! box ) return;
	const repos = loadRepos();
	box.innerHTML = '';

	if ( ! repos.length ) {

		box.append( el( 'div', 'repo-empty',
			el( 'span', 'icon', 'public' ),
			'Репозитории не подключены · Введи username/repo на GitHub выше',
		) );
		return;

	}

	const modsList = modManager.list();

	for ( const repo of repos ) {

		const card = el( 'div', 'repo-box' );
		const manifest = repo.manifest;
		const items = manifest?.items || [];
		const mapsCount = items.filter( ( it ) => it.type === 'map' ).length;
		const modsCount = items.filter( ( it ) => it.type === 'mod' ).length;

		const metaParts = [ repo.slug ];
		if ( manifest ) {

			const counts: string[] = [];
			if ( mapsCount ) counts.push( countWord( mapsCount, 'карта', 'карты', 'карт' ) );
			if ( modsCount ) counts.push( countWord( modsCount, 'мод', 'мода', 'модов' ) );
			if ( ! counts.length ) counts.push( 'пусто' );
			metaParts.push( counts.join( ' · ' ) );

		}

		if ( repo.fetchedAt ) metaParts.push( formatRepoDate( repo.fetchedAt ) );

		const titleEl = el( 'span', 'title', manifest?.title || repo.slug );
		const metaEl = el( 'span', 'meta', metaParts.join( ' · ' ) );
		const textEl = el( 'span', 'text', titleEl, metaEl );

		const ghLink = document.createElement( 'a' );
		ghLink.className = 'icon-btn';
		ghLink.href = repoGitHubUrl( repo.slug );
		ghLink.target = '_blank';
		ghLink.rel = 'noopener';
		ghLink.title = 'Открыть на GitHub';
		ghLink.append( el( 'span', 'icon', 'public' ) );

		const refreshBtn = el( 'button', 'icon-btn', el( 'span', 'icon', 'restart_alt' ) ) as HTMLButtonElement;
		refreshBtn.title = 'Обновить каталог';
		refreshBtn.disabled = repoRefreshing.has( repo.slug.toLowerCase() );
		refreshBtn.addEventListener( 'click', async () => {

			const slugKey = repo.slug.toLowerCase();
			if ( repoRefreshing.has( slugKey ) ) return;
			repoRefreshing.add( slugKey );
			refreshRepos();
			setStatus( `Обновляю каталог ${repo.slug}…` );
			try {

				const updated = await refreshRepo( repo.slug );
				setStatus( updated.error ? `⚠ ${updated.error}` : `Каталог ${repo.slug} обновлён` );

			} catch ( e ) {

				setStatus( '⚠ ' + ( e as Error ).message );

			} finally {

				repoRefreshing.delete( slugKey );
				refreshRepos();

			}

		} );

		const delBtn = el( 'button', 'icon-btn danger', el( 'span', 'icon', 'delete' ) ) as HTMLButtonElement;
		delBtn.title = 'Удалить репозиторий';
		delBtn.addEventListener( 'click', () => {

			if ( ! confirm( `Удалить репозиторий ${repo.slug} из списка?` ) ) return;
			removeRepo( repo.slug );
			refreshRepos();

		} );

		const actionsEl = el( 'div', 'repo-actions', ghLink, refreshBtn, delBtn );
		card.append( el( 'div', 'repo-head', textEl, actionsEl ) );

		if ( repo.error ) {

			card.append( el( 'p', 'repo-error', el( 'span', 'icon', 'warning' ), repo.error ) );

		}

		if ( manifest ) {

			if ( modsCount > 0 ) {

				card.append( el( 'p', 'mod-warn',
					el( 'span', 'icon', 'warning' ),
					'Моды выполняют JavaScript — проверяй исходники на GitHub перед установкой',
				) );

			}

			const listEl = el( 'div', 'map-list' );
			if ( ! items.length ) {

				listEl.append( el( 'div', 'map-card mod-off',
					el( 'span', 'tile', el( 'span', 'icon', 'info' ) ),
					el( 'span', 'text', el( 'span', 'title', 'Каталог пуст' ), el( 'span', 'meta', 'В этом репозитории пока нет карт и модов' ) ),
				) );

			} else {

				for ( const item of items ) {

					const isMap = item.type === 'map';
					const installed = isMap
						? installedMaps.find( ( m ) => m.id === item.id )
						: modsList.find( ( m ) => ! m.builtin && m.id === item.id );
					const needsUpdate = !! ( installed?.sha256 && installed.sha256 !== item.sha256 );
					const isInstalled = !! installed && ! needsUpdate;

					const metaItem = [
						isMap ? 'Карта' : 'Мод',
						item.description,
						item.author,
						item.modVersion ? `v${item.modVersion}` : '',
						mbText( item.size ),
					].filter( Boolean ).join( ' · ' );

					const key = repoItemKey( repo.slug, item );
					const pct = repoDownloading.get( key );
					const btn = document.createElement( 'button' );
					btn.dataset.repoItem = key;

					if ( pct !== undefined ) {

						btn.className = needsUpdate ? 'btn tertiary' : 'btn filled';
						btn.textContent = `${Math.round( pct * 100 )}%`;
						btn.disabled = true;

					} else if ( needsUpdate ) {

						btn.className = 'btn tertiary';
						btn.textContent = 'Обновить';
						btn.addEventListener( 'click', () => installRepoItem( repo.slug, item ) );

					} else if ( isInstalled ) {

						btn.className = 'btn tonal';
						btn.append( el( 'span', 'icon', 'check_circle' ), 'Установлено' );
						btn.disabled = true;

					} else {

						btn.className = 'btn filled';
						btn.textContent = 'Установить';
						btn.addEventListener( 'click', () => installRepoItem( repo.slug, item ) );

					}

					listEl.append( el( 'div', 'map-card',
						el( 'span', 'tile', el( 'span', 'icon', isMap ? 'map' : 'hub' ) ),
						el( 'span', 'text', el( 'span', 'title', item.title ), el( 'span', 'meta', metaItem ) ),
						btn,
					) );

				}

			}

			card.append( listEl );

		}

		box.append( card );

	}

}

async function handleAddRepoInput() {

	const raw = ui.repoSlug.value.trim();
	if ( ! raw ) return;
	ui.repoAddGo.disabled = true;
	try {

		setStatus( `Подключаю репозиторий…` );
		const entry = await addRepo( raw );
		ui.repoSlug.value = '';
		refreshRepos();
		setStatus( `Репозиторий ${entry.slug} добавлен` );

	} catch ( e ) {

		console.error( e );
		setStatus( '⚠ ' + ( e as Error ).message );

	} finally {

		ui.repoAddGo.disabled = false;

	}

}

ui.repoAddGo.addEventListener( 'click', handleAddRepoInput );
ui.repoSlug.addEventListener( 'keydown', ( e ) => {

	if ( e.key === 'Enter' ) {

		e.preventDefault();
		handleAddRepoInput();

	}

} );

// ---------- Меню на странице ----------
function renderHeroes() {

	const box = $( 'modes' );
	box.innerHTML = '';
	for ( const h of modManager.heroes.list() ) {

		const b = el( 'button', 'seg', el( 'span', 'icon', h.icon ), h.name, el( 'small', '', h.tagline ) );
		b.dataset.mode = h.id;
		b.addEventListener( 'click', () => {

			store.set( 'mode', h.id );
			highlightMode( h.id );
			sim?.setMode( h.id );

		} );
		box.append( b );

	}

	highlightMode( sim?.modeName ?? params.get( 'mode' ) ?? store.get( 'mode', 'odm' ) );

}

document.querySelectorAll<HTMLElement>( '#worlds a.map-card[data-world]' ).forEach( ( a ) => a.addEventListener( 'click', ( e ) => {

	e.preventDefault();
	switchWorld( a.dataset.world! );

} ) );

document.querySelectorAll<HTMLInputElement>( '#layers input[data-layer]' ).forEach( ( el ) => el.addEventListener( 'change', () => {

	settings.layers[ el.dataset.layer! ] = el.checked;
	applySettings();

} ) );
document.querySelectorAll<HTMLInputElement>( '#volumes input[data-vol]' ).forEach( ( el ) => el.addEventListener( 'input', () => {

	settings.vol[ el.dataset.vol! ] = + el.value / 100;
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
		op.min = '0';
		op.max = '100';
		op.step = '5';
		op.dataset.area = t;
		op.title = t === 'ground' ? 'Сила оттенка' : 'Плотность (0 — скрыть)';
		color.addEventListener( 'input', () => {

			settings.areas[ t ].c = color.value;
			applySettings();

		} );
		op.addEventListener( 'input', () => {

			settings.areas[ t ].o = + op.value / 100;
			applySettings();

		} );
		box.append( name, color, op );

	}

}

document.querySelectorAll<HTMLInputElement>( '#tuning input[data-tune]' ).forEach( ( el ) => el.addEventListener( 'input', () => {

	TUNE[ el.dataset.tune! ].set( + el.value );
	applySettings();

} ) );
applySettings( false );

ui.comfort.checked = store.get( 'comfort', '1' ) === '1';
vignette.enabled = ui.comfort.checked;
ui.comfort.addEventListener( 'change', () => {

	vignette.enabled = ui.comfort.checked;
	store.set( 'comfort', ui.comfort.checked ? '1' : '0' );

} );

function worldSummary() {

	if ( ! world ) return '';
	const counts = ( [ [ 'домов', world.buildingCount ], [ 'деревьев', world.treeCount ], [ 'дорог', world.roadCount ] ] as const )
		.filter( ( [ , v ] ) => v !== undefined ).map( ( [ k, v ] ) => `${k} ${v}` );
	return ` «${world.name}»${counts.length ? ', ' + counts.join( ', ' ) : ''}`;

}

function journalHeader() {

	return [
		`Skystreet ${location.origin}${location.pathname}${location.search}`,
		`браузер: ${navigator.userAgent}`,
		`экран: ${innerWidth}×${innerHeight}, плотность ${devicePixelRatio}`,
		`карта: ${worldId}${worldSummary()}`,
		`герой: ${sim?.modeName ?? '-'}${seated ? `, в транспорте ${seated.kind}` : ''}`,
		`моды: ${modManager.list().filter( ( m ) => ! m.builtin || ! m.enabled ).map( ( m ) => `${m.id}${m.enabled ? '' : ' (выкл)'}` ).join( ', ' ) || 'только встроенные'}`,
		`слои: ${Object.entries( world?.layers ?? {} ).map( ( [ k, o ] ) => `${k} ${o.visible ? 'вкл' : 'выкл'}` ).join( ', ' )}`,
	];

}

function setJournal( on: boolean ) {

	if ( on ) journal.start( renderer.getContext(), journalHeader() );
	else journal.stop();
	ui.journalOn.checked = on;
	store.set( 'journal', on ? '1' : '0' );
	showJournal();

}

function showJournal() {

	const n = journal.lines.length + journal.dropped;
	ui.journalStatus.textContent = journal.on
		? `Идёт запись: ${n} строк. Играй, потом выйди из VR и скачай файл`
		: n ? `Запись остановлена: ${n} строк. Скачай файл и пришли разработчику` : 'Долгие кадры, ошибки и события игры. Включи, поиграй, потом скачай файл';
	ui.journalDownload.disabled = ! journal.lines.length;
	ui.journalClear.disabled = ! journal.lines.length;

}

ui.journalOn.addEventListener( 'change', () => setJournal( ui.journalOn.checked ) );
ui.journalDownload.addEventListener( 'click', () => {

	journal.add( 'файл журнала скачан' );
	const a = document.createElement( 'a' );
	a.href = URL.createObjectURL( new Blob( [ journal.text() ], { type: 'text/plain;charset=utf-8' } ) );
	a.download = journal.fileName();
	document.body.append( a );
	a.click();
	a.remove();
	setTimeout( () => URL.revokeObjectURL( a.href ), 10000 );
	showJournal();

} );
ui.journalClear.addEventListener( 'click', () => {

	journal.clear();
	if ( journal.on ) journal.add( '--- журнал очищен, запись продолжается ---' );
	showJournal();

} );
setInterval( () => {

	if ( ! ui.menu.hidden ) showJournal();

}, 1000 );
setJournal( store.get( 'journal' ) === '1' );

let vrSupported = false;
function updateVRButton() {

	ui.enterVR.disabled = ! ( vrSupported && sim );
	if ( ! vrSupported ) ui.enterVR.title = 'Открой эту страницу в браузере Quest 3';

}

navigator.xr?.isSessionSupported( 'immersive-vr' ).then( ( ok ) => {

	vrSupported = ok;
	updateVRButton();

} ).catch( () => {} );
if ( ! navigator.xr ) ui.enterVR.querySelector( '.label' )!.textContent = 'VR недоступен';

ui.enterVR.addEventListener( 'click', async () => {

	try {

		audio.start();
		const session = await navigator.xr!.requestSession( 'immersive-vr', { optionalFeatures: [ 'local-floor', 'bounded-floor', 'hand-tracking' ] } );
		await renderer.xr.setSession( session );
		journal.add( `VR: сессия началась, ${session.frameRate ?? '?'} Гц` );
		ui.menu.hidden = true;
		hadHead = false;
		banner.show( sim!.mode.label, heroHint( false ) + ' · Запястье — меню', 5 );
		session.addEventListener( 'end', () => {

			journal.add( 'VR: сессия закончилась' );
			ui.menu.hidden = false;
			hadHead = false;
			if ( menu.open ) menu.hide();
			if ( vrMap.open ) vrMap.hide();
			if ( actionWheel.open ) actionWheel.cancel();
			maskSticks = false;
			syncRadarVisibility();

		} );

	} catch ( e ) {

		setStatus( '⚠ Не удалось войти в VR: ' + ( e as Error ).message );

	}

} );

ui.playPC.addEventListener( 'click', () => {

	audio.start();
	if ( ! seated ) desktop.yaw = yaw;
	desktop.lock();

} );

desktop.onLockChange = ( locked ) => {

	if ( relockTimer !== null ) {

		clearTimeout( relockTimer );
		relockTimer = null;

	}

	playing = locked;
	if ( pcMapOpen ) {

		ui.menu.hidden = true;
		ui.hud.hidden = true;
		ui.cross.hidden = true;
		ui.radar.hidden = true;
		return;

	}

	ui.menu.hidden = locked;
	ui.hud.hidden = ! locked;
	ui.cross.hidden = ! locked;
	if ( ! locked && menu.open ) menu.hide();
	if ( ! locked && actionWheel.open ) actionWheel.cancel();
	if ( ! locked ) maskSticks = false;
	syncRadarVisibility();
	if ( locked && sim ) banner.show( sim.mode.label, heroHint( true ) + ' · Tab — меню · M — карта', 3 );

};
desktop.onKey = ( code ) => {

	if ( ! menu.open && ! pcMapOpen ) {

		if ( code === 'KeyM' ) {

			openPcMap();
			return true;

		}

		if ( code === 'KeyZ' ) {

			cycleRadarRange();
			return true;

		}

	}

	const n = /^Digit[1-9]$/.test( code ) ? + code.slice( 5 ) - 1 : - 1;
	const h = modManager.heroes.list()[ n ];
	if ( h ) sim?.setMode( h.id );
	if ( code === 'KeyH' && seated?.horn ) audio.horn();
	if ( ! menu.open && ! pcMapOpen ) modManager.runKey( code );

};
window.addEventListener( 'keydown', ( e ) => {

	if ( ! pcMapOpen || e.repeat ) return;
	if ( e.code === 'KeyM' || e.code === 'Escape' ) {

		e.preventDefault();
		closePcMap( true );

	}

} );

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

function placeRig( vr: boolean ) {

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

	const p = sim!.player.pos;
	rig.quaternion.setFromAxisAngle( _yAxis, yaw );
	if ( vr ) {

		_v.set( headLocal.x, 0, headLocal.z ).applyAxisAngle( _yAxis, yaw );
		rig.position.set( p.x - _v.x, p.y - CFG.feetBelowCenter + sim!.player.viewDrop, p.z - _v.z );

	} else {

		rig.position.set( p.x, p.y - CFG.feetBelowCenter + sim!.player.viewDrop, p.z );
		camera.position.set( 0, CFG.feetBelowCenter + CFG.eyeAboveCenter, 0 );
		camera.rotation.set( desktop.pitch, 0, 0, 'YXZ' );

	}

	rig.updateMatrixWorld( true );

}

function handOrigin( i: number, out: THREE.Vector3 ) {

	if ( renderer.xr.isPresenting ) {

		const g = xrInput.gripFor( i );
		if ( g ) return g.getWorldPosition( out );

	}

	return out.copy( input.hands[ i ].pos );

}

function cableOrigin( i: number, out: THREE.Vector3 ) {

	const o = hero( sim!.modeName ).cableOrigin?.( heroCtx(), i, out );
	if ( o ) return o;
	if ( hands[ i ].root.visible ) return hands[ i ].muzzleWorld( out );
	return handOrigin( i, out );

}

function cablePairs() {

	return seated ? [] : hero( sim!.modeName ).cables?.( sim!.mode ) ?? ( sim!.mode.hooks || [] ).map( ( hook, hand ) => ( { hook, hand } ) );

}

function captureNetPose( out: PoseFrame ) {

	if ( ! sim || ! world || loading ) return false;
	camera.getWorldPosition( out.head );
	camera.getWorldQuaternion( out.headQ );
	out.vr = renderer.xr.isPresenting;
	out.seated = !! seated;
	out.vel.copy( seated ? seated.phys.vel : sim.player.vel );
	for ( let s = 0; s < 2; s ++ ) {

		const h = hands[ s ], hp = out.hands[ s ], hi = input.hands[ s ];
		hp.visible = h.root.visible;
		hp.pos.copy( h.root.position );
		hp.quat.copy( h.root.quaternion );
		hp.trigger = hi.trigger;
		hp.grip = hi.grip;
		hp.index = hi.indexTouch;
		hp.thumb = hi.thumbTouch;

	}

	out.cape = gear.cape && ! seated;
	out.gunHand = seated ? - 1 : gear.gunHand;
	if ( seated ) {

		out.vehiclePos.copy( seated.phys.pos );
		out.vehicleQ.copy( seated.phys.quat );

	}

	const pairs = cablePairs();
	for ( let i = 0; i < 2; i ++ ) {

		const c = out.cables[ i ], pair = pairs[ i ];
		c.visible = !! pair?.hook?.visible;
		if ( ! c.visible ) continue;
		c.hand = pair.hand;
		c.anchor.copy( pair.hook.anchor );
		c.tip = pair.hook.tipFraction;

	}

	return true;

}

const _tipPos = new THREE.Vector3();
function updateCables() {

	const pairs = cablePairs();
	for ( let i = 0; i < 2; i ++ ) {

		const hook = pairs[ i ]?.hook;
		if ( ! hook || ! hook.visible ) {

			cables[ i ].update( null, null, false );
			continue;

		}

		cableOrigin( pairs[ i ].hand, _v2 );
		// наконечник летит из дула к цели (а не из центра тела)
		_tipPos.copy( _v2 ).lerp( hook.anchor, hook.tipFraction );
		cables[ i ].update( _v2, _tipPos, true );

	}

}

function updateHands( dt: number ) {

	const vr = renderer.xr.isPresenting;
	for ( let s = 0; s < 2; s ++ ) {

		const h = hands[ s ];
		const hi = input.hands[ s ];
		if ( vr ) {

			const g = xrInput.gripFor( s ), c = xrInput.controllerFor( s );
			h.root.visible = !! ( g && c && hi.connected );
			if ( ! h.root.visible ) continue;
			g!.getWorldPosition( h.root.position );
			c!.getWorldQuaternion( h.root.quaternion );

		} else {

			h.root.visible = playing && ! menu.open;
			if ( ! h.root.visible ) continue;
			h.root.position.copy( hi.pos );
			camera.getWorldQuaternion( h.root.quaternion );

		}

		h.update( dt, hi );

	}

	Object.assign( gear, NO_GEAR );
	if ( ! seated ) hero( sim!.modeName ).gear?.( heroCtx(), gear );
	for ( let s = 0; s < 2; s ++ ) hands[ s ].setGunHeld( gear.gunHand === s );
	belt.update( dt, input.head.pos, input.head.yaw, ! vr || ! gear.belt ? 'none' : gear.belt, gear.holsterGun, gear.holsterGlow );

	// Экран на запястье: выбор персонажа и кнопка меню (жмём указательным пальцем правой руки)
	if ( vr && hands[ 0 ].root.visible && hands[ 1 ].root.visible ) {

		const id = wrist.update( dt, hands[ 1 ].tip.getWorldPosition( _tip ), input.head.pos );
		if ( id ) {

			xrInput.haptic( 1, 0.5, 30 );
			audio.click( 900, 0.04, 0.25 );
			if ( id === 'menu' ) {

				if ( menu.open ) closeMenu();
				else openMenu();

			} else if ( id === 'heroes' ) openMenu( 'heroes' );
			else if ( id.startsWith( 'mode:' ) ) sim!.setMode( id.slice( 5 ) );

		}

	}

	// Радар на правом запястье в VR (жмём указательным пальцем левой руки)
	const showWristRadar = vr && !! mapAtlas && settings.layers.radar !== false && hands[ 1 ].root.visible;
	wristRadar.mesh.visible = showWristRadar;
	if ( showWristRadar ) {

		wristRadar.style = settings.layers.imagery !== false && mapAtlas!.hasSatellite() ? 'satellite' : 'scheme';
		const leftTip = hands[ 0 ].root.visible ? hands[ 0 ].tip.getWorldPosition( _tip ) : null;
		const act = wristRadar.update( dt, leftTip, input.head.pos, mapAtlas!, buildMapSnapshot );
		if ( act === 'zoom' ) {

			xrInput.haptic( 0, 0.4, 25 );
			audio.click( 780, 0.03, 0.2 );
			cycleRadarRange();

		} else if ( act === 'map' ) {

			xrInput.haptic( 0, 0.5, 30 );
			audio.click( 900, 0.04, 0.25 );
			if ( vrMap.open ) closeVrMap();
			else openVrMap();

		}

	}

	// Индикатор на правой манжете: зелёный — гарпун/паутина/крюк достанет до цели
	ledTimer -= dt;
	if ( ledTimer <= 0 ) {

		ledTimer = 0.1;
		const range = ! seated && ( ( sim!.mode as { range?: number } ).range ?? ( sim!.mode as { c?: { range?: number } } ).c?.range );
		if ( ! range ) hands[ 1 ].setIndicator( seated ? 0x7fdcff : 0x334455 );
		else {

			const R = input.hands[ 1 ];
			const hit = world!.collision.raycast( R.aimOrigin, R.aim, range );
			hands[ 1 ].setIndicator( hit ? 0x46e07a : 0xd0442a );

		}

		hands[ 0 ].setIndicator( gear.leftLed ?? 0x334455 );

	}

}

// Деревья валятся: телом или транспортом на скорости, клинками Разведчика — взмахом
function updateTrees() {

	const trees = world?.trees;
	if ( ! trees || ! ( renderer.xr.isPresenting || playing ) ) return;
	if ( seated ) {

		const p = seated.phys;
		const r = seated.treeRadius();
		const damp = trees.hit( p.pos, p.vel, r, { trunkSpeed: 3, crownSpeed: 5 } );
		if ( damp < 1 ) {

			p.vel.multiplyScalar( 0.5 + damp * 0.5 );
			rumble.both( 0.6 );

		}

		return;

	}

	const p = sim!.player;
	const damp = trees.hit( p.pos, p.vel, CFG.bodyR, { trunkSpeed: 7, crownSpeed: 14 } );
	if ( damp < 1 ) {

		p.vel.multiplyScalar( damp );
		xrInput.haptic( 0, 0.6, 50 );
		xrInput.haptic( 1, 0.6, 50 );

	}

}

let capeBuzz = 0;
function updateCape( dt: number ) {

	const open = gear.cape;
	const speed = sim!.player.vel.length();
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
		vel: sim!.player.vel,
	} );

}

function updateHud( dt: number ) {

	hudTimer -= dt;
	if ( hudTimer > 0 ) return;
	hudTimer = 0.1;
	const p = sim!.player;
	let info: WristInfo;
	if ( seated ) {

		info = {
			mode: seated.label,
			speed: Math.round( seated.phys.speed * 3.6 ),
			alt: Math.max( 0, Math.round( seated.altM ?? 0 ) ),
			state: renderer.xr.isPresenting ? 'B — выйти · меню на запястье' : '',
		};

	} else {

		const st: { state?: string; gas?: number } = sim!.mode.status?.( sim! ) || {};
		const ground = world!.collision.ground ? world!.collision.ground.at( p.pos.x, p.pos.z ) : 0;
		info = {
			mode: sim!.mode.label,
			speed: Math.round( p.vel.length() * 3.6 ),
			alt: Math.max( 0, Math.round( p.pos.y - CFG.feetBelowCenter - ground ) ),
			gas: st.gas,
			state: nearVehicle ? `B — сесть: ${nearVehicle.label}` : st.state || '',
		};

	}

	if ( renderer.xr.isPresenting ) {

		const hasModActions = modManager.actions().length > 0;
		info.hint = [ seated ? 'B — выйти' : '', hasModActions ? 'Y — действия' : '' ].filter( Boolean ).join( ' · ' );
		wrist.setInfo( info, sim!.modeName );

	}
	else if ( playing ) {

		const hint = seated ? vehicleHint( seated, true ) : heroHint( true );
		const esc = ( t: unknown ) => String( t ).replace( /[&<>]/g, ( ch ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;' } as Record<string, string> )[ ch ] );
		const modHints = modManager.actions()
			.filter( ( a ) => !! a.key )
			.map( ( a ) => ( { key: formatKeyLabel( a.key! ), text: a.label } ) );
		const keys = [ ...parseHints( hint ), { key: 'Tab', text: 'меню' }, { key: 'M', text: 'карта' }, { key: 'Z', text: 'масштаб радара' }, ...modHints ]
			.map( ( h ) => `<div>${h.key ? `<kbd>${esc( h.key )}</kbd>` : ''}${esc( h.text )}</div>` ).join( '' );
		ui.hud.innerHTML = `<div class="top"><span class="mode">${esc( info.mode )}</span><span class="alt"><span class="icon">height</span>${info.alt} м</span></div>` +
			`<div class="speed"><b>${info.speed}</b><span>км/ч</span></div>` +
			( info.gas !== undefined ? `<div class="gas${info.gas < 0.25 ? ' low' : ''}"><i style="width:${Math.round( info.gas * 100 )}%"></i></div>` : '' ) +
			( info.state ? ( ( st ) => `<div class="state">${st.key ? `<kbd>${esc( st.key )}</kbd>` : ''}${esc( st.text )}</div>` )( parseHints( info.state )[ 0 ] ) : '' ) +
			`<div class="keys">${keys}</div>`;
		// подсветка прицела, если есть куда зацепиться
		const range = ! seated && ( ( sim!.mode as { range?: number } ).range ?? ( sim!.mode as { c?: { range?: number } } ).c?.range );
		const hit = range ? world!.collision.raycast( input.head.pos, input.head.fwd, range ) : null;
		ui.cross.classList.toggle( 'hit', !! hit );

	}

}

function readInput( vr: boolean, dt: number ) {

	if ( vr ) {

		readHeadXR();
		xrInput.read( input, dt );

	} else {

		const fv = window.__game?.forceView; // для автотестов-скриншотов
		if ( fv ) {

			desktop.yaw = fv.yaw;
			desktop.pitch = fv.pitch;

		}

		desktop.profile = ! menu.open && ! seated && hero( sim!.modeName ).desktop === 'odm' ? 'odm' : 'default';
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

function update( dt: number ) {

	const vr = renderer.xr.isPresenting;
	if ( ! sim ) return;
	const active = vr || playing;

	frameDt = dt;
	readInput( vr, dt );
	for ( const h of modManager.heroes.list() ) if ( sim.modes[ h.id ] ) h.prepare?.( sim.modes[ h.id ], vr );

	if ( active && input.menuDown ) {

		if ( vrMap.open ) closeVrMap();
		else if ( menu.open ) closeMenu();
		else openMenu();

	}

	if ( menu.open ) {

		if ( actionWheel.open ) actionWheel.cancel();
		const id = menu.update( input );
		if ( id ) menuAction( id );
		if ( ! sim ) return;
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

	if ( vrMap.open ) {

		if ( actionWheel.open ) actionWheel.cancel();
		const act = mapAtlas ? vrMap.update( dt, input, mapAtlas, buildMapSnapshot ) : null;
		if ( act ) {

			if ( act.action === 'teleport' ) {

				closeVrMap();
				teleportTo( act.x, act.z );

			} else if ( act.action === 'set-waypoint' ) {

				setWaypoint( act.x, act.z );
				audio.click( 680, 0.04, 0.2 );

			} else if ( act.action === 'clear-waypoint' ) {

				clearWaypoint();
				audio.click( 520, 0.04, 0.15 );

			} else if ( act.action === 'close' ) {

				closeVrMap();

			}

		}

		if ( ! sim ) return;
		if ( vr ) hadHead = false;
		placeRig( vr );
		updateHands( dt );
		updateCables();
		audio.update( 0, false );
		audio.engine( null );
		audio.cape( false );
		return;

	}

	if ( pcMapOpen ) {

		if ( actionWheel.open ) actionWheel.cancel();
		if ( mapAtlas ) pcMap.updateFullTick( dt, mapAtlas, buildMapSnapshot );
		if ( vr ) hadHead = false;
		placeRig( vr );
		updateHands( dt );
		updateCables();
		audio.update( 0, false );
		audio.engine( null );
		audio.cape( false );
		return;

	}

	if ( active ) {

		const actions = modManager.actions();
		if ( input.y && actions.length > 0 ) {

			if ( ! actionWheel.open ) {

				actionWheel.openFor( actions, camera.position, camera.quaternion );

			}

			const useLook = input.look.lengthSq() >= input.move.lengthSq();
			const sx = useLook ? input.look.x : input.move.x;
			const sy = useLook ? input.look.y : input.move.y;
			const { changed, selected } = actionWheel.updateStick( sx, sy );
			if ( changed && selected >= 0 ) {

				audio.click( 540, 0.025, 0.12 );
				if ( vr ) xrInput.haptic( 1, 0.25, 25 );

			}

			// Пока колесо открыто, стик выбирает сектор, не двигая и не поворачивая игрока
			input.look.set( 0, 0 );
			input.move.set( 0, 0 );
			input.turn = 0;

		} else if ( actionWheel.open ) {

			const chosen = actionWheel.close();
			maskSticks = true;
			if ( chosen ) {

				audio.click( 720, 0.035, 0.16 );
				if ( vr ) xrInput.haptic( 1, 0.45, 40 );
				modManager.runAction( chosen.fullId );

			}

		}

	} else if ( actionWheel.open ) {

		actionWheel.cancel();
		maskSticks = false;

	}

	if ( maskSticks && ! actionWheel.open ) {

		// после закрытия колеса стики молчат, пока их не вернут в центр
		if ( input.look.length() < 0.25 && input.move.length() < 0.25 ) maskSticks = false;
		else {

			input.look.set( 0, 0 );
			input.move.set( 0, 0 );
			input.turn = 0;

		}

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
			if ( vr && input.aDown && seated.horn === 'a' ) audio.horn();
			if ( vr && input.xDown && seated.horn === 'x' ) audio.horn();
			seated.step( world!.collision, dt );
			seated.altM = seated.altitude( world!.collision );
			seated.sync( dt );
			if ( seated.phys.impact > 1.5 ) rumble.both( Math.min( 1, 0.2 + seated.phys.impact / 10 ) );
			if ( seated.phys.impact > 6 ) audio.click( 110, 0.15, Math.min( 0.6, seated.phys.impact / 25 ) );
			const lift = ( seated.phys.vel.y - seatVy ) / Math.max( dt, 1e-3 ) + CFG.gravity;
			if ( lift > 25 ) rumble.both( Math.min( 0.9, 0.15 + ( lift - 25 ) / 120 ) );
			seatVy = seated.phys.vel.y;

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
			const busy = hero( sim.modeName ).turnLocked?.( sim.mode ) ?? false;
			const sx = input.look.x;
			if ( ! busy && Math.abs( sx ) > 0.7 && snapReady ) {

				snap = sx > 0 ? - Math.PI / 6 : Math.PI / 6;
				snapReady = false;
				yaw += snap;
				xrInput.resetMotion();

			} else if ( Math.abs( sx ) < 0.3 ) snapReady = true;

		}

		nearVehicle = active ? vehicles!.nearest( sim.player.pos ) : null;
		for ( const v of vehicles!.list ) v.prompt.visible = v === nearVehicle;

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

	vehicles!.updateIdle( dt, seated );
	const shake = seated && vr && active ? seated.rumble() : 0;
	rumble.update( dt, [ 0, 1 ].map( ( s ) => shake && shake + seated!.handRumble( s ) ) );
	updateTrees();
	if ( ! seated && active ) hero( sim.modeName ).frame?.( heroCtx() );
	placeRig( vr );
	updateHands( dt );
	updateCape( dt );
	updateCables();
	updateHud( dt );
	const pPos = seated ? seated.phys.pos : sim.player.pos;
	if ( waypoint && active && Math.hypot( pPos.x - waypoint.x, pPos.z - waypoint.z ) <= 25 ) {

		clearWaypoint();
		audio.click( 880, 0.06, 0.3 );
		banner.show( 'Цель достигнута', '', 1.8 );

	}

	beacon.update( dt, waypoint, pPos, waypointSurfaceY );
	if ( mapAtlas && ! vr && playing && ! pcMapOpen && ! menu.open && settings.layers.radar !== false ) {

		pcMap.updateRadar( dt, mapAtlas, buildMapSnapshot, RADAR_RANGES[ radarRangeIdx ], settings.layers.imagery !== false ? 'satellite' : 'scheme' );

	}

	// мир вокруг камеры: трава подгружается, поваленные деревья падают и встают
	camera.getWorldPosition( _v );
	world?.update?.( _v, dt );
	modManager.update( dt );

	if ( seated ) {

		const e = seated.engine();
		audio.engine( active ? e.sound : null, e.rpm, e.load );
		audio.update( active ? seated.phys.speed * 0.5 : 0, false );

	} else {

		const speed = sim.player.vel.length();
		audio.update( active ? speed : 0, gear.gas && active );

	}

}

function render( dt: number ) {

	camera.getWorldPosition( _v );
	banner.update( dt );
	sky.position.copy( _v );
	renderer.render( scene, camera );

}

function frameContext() {

	if ( ! sim ) return '-';
	const p = seated ? seated.phys.pos : sim.player.pos;
	const speed = Math.round( ( seated ? seated.phys.speed : sim.player.vel.length() ) * 3.6 );
	const ground = world?.collision.ground ? world.collision.ground.at( p.x, p.z ) : 0;
	return `${seated ? seated.kind : sim.modeName} ${speed} км/ч, ${( p.y - ground ).toFixed( 0 )} м над землёй`;

}

function frame( time: number ) {

	journal.beginFrame( time, renderer.xr.isPresenting ? renderer.xr.getSession()?.frameRate ?? null : null, frameContext );
	timer.update( time );
	const dt = Math.min( timer.getDelta(), 1 / 20 );
	if ( window.__game?.manual ) {

		render( 0 );
		return;

	}

	const t0 = performance.now();
	update( dt );
	mp.update( dt );
	const t1 = performance.now();
	render( dt );
	journal.endFrame( t1 - t0, performance.now() - t1 );

}

// Для автотестов: n кадров по dt без реального времени
function advance( n: number, dt = 1 / 72 ) {

	for ( let i = 0; i < n; i ++ ) {

		update( dt );
		mp.update( dt );
		banner.update( dt );

	}

	if ( ! sim ) return;
	hudTimer = 0;
	updateHud( 0 );

}

// Шрифт и иконки Material подгружаются асинхронно — меню и запястье перерисуются, когда будут готовы
onFonts( () => {

	menu.draw( true );
	wrist.lastKey = '';
	wrist.draw();
	wristRadar.redrawIfCached();
	vrMap.redrawIfCached();
	pcMap.redrawAll();
	if ( actionWheel.open ) actionWheel.draw( true );

} );

renderer.setAnimationLoop( frame );
startup();

async function startup() {

	await refreshMaps();
	if ( ! installedMaps.length ) $<HTMLDetailsElement>( 'map-add' ).open = true; // карт ещё нет — сразу видно, как добавить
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

	const safeMode = params.get( 'safemode' ) === '1';
	const modUrl = params.get( 'mod' );
	const repoParam = params.get( 'repo' );
	if ( modUrl || repoParam ) {

		const url = new URL( location.href );
		url.searchParams.delete( 'mod' );
		url.searchParams.delete( 'repo' );
		history.replaceState( null, '', url );

	}

	await modManager.startup( { safeMode } );
	refreshMods();
	mp.bindPage();

	const parsedRepoParam = repoParam ? parseGitHubRepo( repoParam ) : null;
	const savedBefore = loadRepos();
	if ( savedBefore.length ) {

		// Мягко обновляем подключённые каталоги в фоне, не задерживая загрузку мира
		void Promise.allSettled(
			savedBefore
				.filter( ( r ) => ! parsedRepoParam || r.slug.toLowerCase() !== parsedRepoParam.slug.toLowerCase() )
				.map( ( r ) => refreshRepo( r.slug ) ),
		).then( () => refreshRepos() );

	}

	await loadWorld();
	mp.start( params );

	if ( modUrl && ! safeMode ) {

		ui.modUrl.value = modUrl;
		ui.modAdd.open = true;
		setStatus( 'Ссылка на мод подставлена — проверь источник и нажми «Скачать»' );
		( ui.modAdd.closest( '.section' ) ?? ui.modAdd ).scrollIntoView( { behavior: 'smooth', block: 'center' } );

	}

	if ( repoParam !== null ) {

		ui.repoSection.scrollIntoView( { behavior: 'smooth', block: 'center' } );
		if ( ! parsedRepoParam ) {

			setStatus( '⚠ Некорректный параметр repo — нужен формат username/repo на GitHub' );

		} else {

			try {

				setStatus( `Подключаю каталог ${parsedRepoParam.slug}…` );
				const added = await addRepo( parsedRepoParam.slug );
				refreshRepos();
				setStatus( `Каталог ${added.slug} подключён` );

			} catch ( e ) {

				console.error( e );
				setStatus( '⚠ ' + ( e as Error ).message );

			}

		}

	}

}
