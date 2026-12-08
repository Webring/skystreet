import * as THREE from 'three';
import { colors, alpha, font, icon, shape, parseHints, drawHints, type Colors } from '../ui/m3.ts';
import type { Input } from '../physics/input.ts';
import type { NetMenuState, SkinMenuState } from '../net/multiplayer.ts';
import { COLOR_SLOTS } from '../skins/skins.ts';

// Элемент меню в пикселях canvas: кнопка (id), полоска значения (bar), подпись (text: true) или образец цвета (swatch)
interface MenuItem {
	id?: string;
	label?: string;
	icon?: string;
	x: number;
	y: number;
	w: number;
	h: number;
	active?: boolean;
	disabled?: boolean;
	primary?: boolean;
	bar?: boolean;
	text?: string | boolean;
	value?: number | null;
	swatch?: string;
	spacer?: boolean;
}
type RowItem = Omit<MenuItem, 'x' | 'y' | 'w' | 'h'>;

// Что показывает меню (собирает main.ts)
export interface MenuState {
	vr?: boolean;
	mode?: string;
	seated?: boolean;
	comfort?: boolean;
	vehicles?: number;
	hint?: string;
	world?: string;
	worldTitle?: string;
	loading?: boolean;
	maps?: { id: string; title: string }[];
	heroes?: { id: string; name: string; icon: string }[];
	spawns?: { id: string; label: string; icon: string }[];
	modActions?: { id: string; label: string; icon?: string; key?: string }[];
	mods?: { id: string; title: string; enabled: boolean }[];
	safeMode?: boolean;
	layers?: Record<string, boolean>;
	vol?: Record<string, number>;
	seat?: { fwd: number; up: number };
	web?: { range: number; len: number };
	areaTypes?: string[];
	areas?: Record<string, { c: string; o: number }>;
	net?: NetMenuState;
	skin?: SkinMenuState;
}

const W = 1024, H = 760;
const _plane = new THREE.Plane();
const _ray = new THREE.Ray();
const _hit = new THREE.Vector3();
const _local = new THREE.Vector3();
const _n = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();

// Иконки Material Symbols у кнопок меню
const ICON_OF: Record<string, string> = {
	'exit-vehicle': 'logout', recenter: 'airline_seat_recline_normal',
	respawn: 'restart_alt', comfort: 'visibility', 'clear-vehicles': 'delete_sweep', 'page:settings': 'settings', 'page:maps': 'public', 'open-map': 'map', 'page:mods': 'hub',
	'exit-vr': 'logout', 'exit-pc': 'logout', close: 'play_arrow', 'page:main': 'arrow_back', 'page:areas': 'palette', 'area-reset': 'restart_alt',
	'layer:roads': 'add_road', 'layer:lawns': 'park', 'layer:grass': 'grass', 'layer:fences': 'fence', 'layer:trees': 'forest', 'layer:imagery': 'public', 'layer:nearDetail': 'domain', 'layer:radar': 'my_location',
	'map:test': 'location_city', 'page:heroes': 'expand_more', 'page:vehicles': 'expand_more',
	'page:players': 'group', 'page:skin': 'checkroom',
};
const PAGE_TITLE: Record<string, string> = { main: 'Меню', settings: 'Настройки', areas: 'Полигоны', maps: 'Карта', mods: 'Моды', heroes: 'Герои', vehicles: 'Транспорт', players: 'Мультиплеер', skin: 'Скин' };
const HERO_ROW = 5;
const SPAWN_ROWS = 8;

// Шрифт под ширину: длинная подпись становится мельче, а не сплющивается
function fit( c: CanvasRenderingContext2D, text: string, maxW: number, px: number, weight: number ) {

	let size = px;
	font( c, size, weight );
	while ( size > 18 && c.measureText( text ).width > maxW ) font( c, -- size, weight );

}

export const AREA_LABELS: Record<string, string> = {
	grass: 'Газоны, парки', wood: 'Лес', pitch: 'Спортплощадки', tartan: 'Тартан, корты',
	playground: 'Детские площадки', parking: 'Парковки', water: 'Вода', ground: 'Земля (спутник)',
};

// Меню внутри мира: открывается на Y (или M/Tab на ПК), кликаешь лучом из руки курком.
// Пока меню открыто, игра на паузе.
export class VRMenu {

	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	tex: THREE.CanvasTexture;
	width: number;
	height: number;
	panel: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
	group: THREE.Group;
	pointers: { line: THREE.Mesh; dot: THREE.Mesh }[];
	pointerGroup: THREE.Group;
	open: boolean;
	page: string;
	buttons: MenuItem[];
	hover: MenuItem | null;
	state: MenuState;
	lastKey: string;
	heroFs!: number; // размер подписи героев (считается в draw)

	constructor() {

		this.canvas = document.createElement( 'canvas' );
		this.canvas.width = W;
		this.canvas.height = H;
		this.ctx = this.canvas.getContext( '2d' )!;
		this.tex = new THREE.CanvasTexture( this.canvas );
		this.tex.colorSpace = THREE.SRGBColorSpace;
		this.tex.anisotropy = 4;
		this.width = 0.96;
		this.height = this.width * H / W;
		this.panel = new THREE.Mesh(
			new THREE.PlaneGeometry( this.width, this.height ),
			new THREE.MeshBasicMaterial( { map: this.tex, transparent: true, depthTest: false, fog: false } ),
		);
		this.panel.renderOrder = 20;
		this.group = new THREE.Group();
		this.group.add( this.panel );
		this.group.visible = false;

		// луч-указка и точка курсора для каждой руки
		this.pointers = [ 0, 1 ].map( () => {

			const line = new THREE.Mesh(
				new THREE.CylinderGeometry( 0.002, 0.002, 1, 5, 1, true ).translate( 0, 0.5, 0 ).rotateX( Math.PI / 2 ),
				new THREE.MeshBasicMaterial( { color: 0xffb59a, transparent: true, opacity: 0.7, depthTest: false, fog: false } ),
			);
			line.renderOrder = 21;
			const dot = new THREE.Mesh(
				new THREE.CircleGeometry( 0.008, 16 ),
				new THREE.MeshBasicMaterial( { color: 0xffffff, depthTest: false, fog: false } ),
			);
			dot.renderOrder = 22;
			line.visible = dot.visible = false;
			return { line, dot };

		} );
		this.pointerGroup = new THREE.Group();
		for ( const p of this.pointers ) this.pointerGroup.add( p.line, p.dot );
		this.pointerGroup.visible = false;

		this.open = false;
		this.page = 'main';
		this.buttons = [];
		this.hover = null;
		this.state = {};
		this.lastKey = '';

	}

	get objects() {

		return [ this.group, this.pointerGroup ];

	}

	// Поставить панель перед глазами (в мировых координатах)
	// Поставить панель перед глазами. headPos/headYaw — в системе frame (матрица rig: кабина транспорта
	// или комната игрока). Так в перевёрнутом самолёте меню не вверх ногами, а ровно перед лицом.
	show( headPos: THREE.Vector3, headYaw: number, state: MenuState, frame: THREE.Matrix4 | null = null, page = 'main' ) {

		this.open = true;
		this.page = page;
		this.group.visible = this.pointerGroup.visible = true;
		const fx = - Math.sin( headYaw ), fz = - Math.cos( headYaw );
		this.group.position.set( headPos.x + fx * 0.8, headPos.y - 0.12, headPos.z + fz * 0.8 );
		this.group.rotation.set( - 0.12, headYaw, 0, 'YXZ' );
		this.group.scale.set( 1, 1, 1 );
		if ( frame ) {

			this.group.updateMatrix();
			_m.multiplyMatrices( frame, this.group.matrix ).decompose( this.group.position, this.group.quaternion, _s );

		}

		this.group.updateMatrixWorld( true );
		this.setState( state, true );

	}

	hide() {

		this.open = false;
		this.group.visible = this.pointerGroup.visible = false;
		this.hover = null;

	}

	setState( state: MenuState, force = false ) {

		this.state = state;
		this.layout();
		this.draw( force );

	}

	layout() {

		const s = this.state;
		const B: MenuItem[] = [];
		const row = ( y: number, items: RowItem[], h = 74, x0 = 40, x1 = W - 40 ) => {

			const gap = 14, w = ( x1 - x0 - gap * ( items.length - 1 ) ) / items.length;
			items.forEach( ( it, i ) => B.push( { ...it, x: x0 + i * ( w + gap ), y, w, h } ) );

		};

		// Ступенька: «−» [подпись: значение] «+»
		const stepper = ( id: string, label: string, text: string, x0: number, x1: number, y: number, value: number | null = null, h = 62 ) => {

			B.push( { id: `${id}:-`, label: '−', x: x0, y, w: 70, h } );
			B.push( { id: `${id}:+`, label: '+', x: x1 - 70, y, w: 70, h } );
			B.push( { bar: true, label, text, value, x: x0 + 80, y, w: x1 - x0 - 160, h } );

		};

		if ( this.page === 'settings' ) {

			const L = s.layers || {};
			row( 112, [
				{ id: 'layer:roads', label: 'Дороги', active: L.roads },
				{ id: 'layer:lawns', label: 'Газоны', active: L.lawns },
				{ id: 'layer:grass', label: 'Трава 3D', active: L.grass },
				{ id: 'layer:fences', label: 'Заборы', active: L.fences },
				{ id: 'layer:trees', label: 'Деревья', active: L.trees },
				{ id: 'layer:imagery', label: 'Спутник', active: L.imagery },
			], 64 );
			const vols = [ [ 'master', 'Общая' ], [ 'sfx', 'Эффекты' ], [ 'wind', 'Ветер, газ' ], [ 'engine', 'Моторы' ] ];
			vols.forEach( ( [ k, label ], i ) => {

				const v = s.vol?.[ k ] ?? 1;
				const x0 = i % 2 ? 522 : 40, x1 = i % 2 ? W - 40 : 502;
				stepper( `vol:${k}`, label, `${Math.round( v * 100 )}%`, x0, x1, 222 + Math.floor( i / 2 ) * 72, v );

			} );
			const seat = s.seat || { fwd: 0, up: 0 };
			const cm = ( v: number ) => `${v > 0 ? '+' : ''}${Math.round( v * 100 )} см`;
			stepper( 'seat:fwd', 'Ближе к ручкам', cm( seat.fwd ), 40, 502, 404 );
			stepper( 'seat:up', 'Выше', cm( seat.up ), 522, W - 40, 404 );
			const web = s.web || { range: 80, len: 80 };
			stepper( 'web:range', 'Дальность паутины', `${web.range} м`, 40, 502, 478 );
			stepper( 'web:len', 'Длина нити', `${web.len} м`, 522, W - 40, 478 );
			row( 552, [ { id: 'page:areas', label: 'Полигоны и цвета' }, { id: 'layer:nearDetail', label: 'Детализация вблизи', active: L.nearDetail !== false }, { id: 'layer:radar', label: 'Радар', active: L.radar !== false } ], 62 );
			row( 640, [ { id: 'page:main', label: 'Назад' }, { id: 'close', label: 'Продолжить', primary: true } ], 78 );
			this.buttons = B;
			return;

		}

		if ( this.page === 'players' ) {

			const n = s.net;
			const on = !! n && n.state !== 'off' && n.state !== 'error';
			row( 124, [ { id: 'net:toggle', label: on ? 'Отключиться' : 'Подключиться', icon: on ? 'link_off' : 'link', primary: ! on } ], 66 );
			( n?.players || [] ).slice( 0, 6 ).forEach( ( p, i ) => {

				const y = 214 + i * 70, h = 60;
				B.push( { swatch: p.color, x: 40, y: y + 14, w: 32, h: 32, disabled: true } );
				B.push( { text: true, label: `${p.name} · ${p.detail}`, x: 88, y, w: 600, h } );
				B.push( { id: `net:goto:${p.id}`, label: 'К игроку', icon: 'near_me', x: 704, y, w: 280, h, disabled: ! p.here } );

			} );
			row( 650, [ { id: 'page:main', label: 'Назад' }, { id: 'close', label: 'Продолжить', primary: true } ], 72 );
			this.buttons = B;
			return;

		}

		if ( this.page === 'skin' ) {

			const k = s.skin;
			const presets = ( k?.presets || [] ).slice( 0, 8 );
			for ( let i = 0; i < presets.length; i += 4 ) {

				const items: RowItem[] = presets.slice( i, i + 4 ).map( ( p ) => ( { id: 'skin:preset:' + p.id, label: p.name, active: p.active } ) );
				while ( items.length < 4 ) items.push( { spacer: true } );
				row( 124 + ( i / 4 ) * 70, items, 60 );

			}

			stepper( 'skin:helmet', 'Шлем', k?.helmet ?? '', 40, 502, 290 );
			stepper( 'skin:suit', 'Костюм', k?.suit ?? '', 522, W - 40, 290 );
			COLOR_SLOTS.forEach( ( slot, i ) => {

				const y = 392 + i * 70, h = 60;
				B.push( { text: true, label: slot, x: 40, y, w: 180, h } );
				B.push( { id: `skin:color:${i}:-`, label: '‹', x: 230, y, w: 70, h } );
				B.push( { swatch: k?.colors[ i ] ?? '#888888', x: 310, y, w: 200, h, disabled: true } );
				B.push( { id: `skin:color:${i}:+`, label: '›', x: 520, y, w: 70, h } );

			} );
			row( 650, [ { id: 'page:main', label: 'Назад' }, { id: 'close', label: 'Продолжить', primary: true } ], 72 );
			this.buttons = B.filter( ( b ) => ! b.spacer );
			return;

		}

		if ( this.page === 'maps' ) {

			// тестовый город + установленные пакеты .flymap, по два в ряд
			const maps = ( s.maps || [] ).slice( 0, 14 ); // до 14 карт: 7 рядов над кнопками «Назад/Продолжить»
			for ( let i = 0; i < maps.length; i += 2 ) row( 124 + ( i / 2 ) * 72, maps.slice( i, i + 2 ).map( ( m ): RowItem => ( {
				id: 'map:' + m.id, label: m.title, active: s.world === m.id, disabled: s.loading,
			} ) ).concat( i + 1 >= maps.length && maps.length % 2 ? [ { spacer: true } ] : [] ), 62 );
			row( 650, [ { id: 'page:main', label: 'Назад' }, { id: 'close', label: 'Продолжить', primary: true } ], 72 );
			this.buttons = B.filter( ( b ) => ! b.spacer );
			return;

		}

		const pairs = ( items: RowItem[] ) => {

			const list = items.slice( 0, 14 );
			for ( let i = 0; i < list.length; i += 2 ) row( 124 + ( i / 2 ) * 72, list.slice( i, i + 2 ).concat( i + 1 >= list.length && list.length % 2 ? [ { spacer: true } ] : [] ), 62 );
			row( 650, [ { id: 'page:main', label: 'Назад' }, { id: 'close', label: 'Продолжить', primary: true } ], 72 );
			this.buttons = B.filter( ( b ) => ! b.spacer );

		};

		const heroItem = ( h: { id: string; name: string; icon: string } ): RowItem => ( { id: 'mode:' + h.id, label: h.name, icon: h.icon, active: s.mode === h.id } );
		const spawnItem = ( v: { id: string; label: string; icon: string } ): RowItem => ( { id: 'spawn:' + v.id, label: v.label, icon: v.icon } );

		if ( this.page === 'heroes' ) {

			pairs( ( s.heroes || [] ).map( heroItem ) );
			return;

		}

		if ( this.page === 'vehicles' ) {

			pairs( ( s.spawns || [] ).map( spawnItem ) );
			return;

		}

		if ( this.page === 'mods' ) {

			const acts = ( s.modActions || [] ).slice( 0, 6 );
			for ( let i = 0; i < acts.length; i += 2 ) row( 124 + ( i / 2 ) * 72, acts.slice( i, i + 2 ).map( ( a ): RowItem => ( {
				id: 'modact:' + a.id, label: a.label, icon: a.icon || 'play_arrow',
			} ) ).concat( i + 1 >= acts.length && acts.length % 2 ? [ { spacer: true } ] : [] ), 62 );
			const modsStartY = acts.length ? 124 + Math.ceil( acts.length / 2 ) * 72 + 44 : 124;
			const maxRows = Math.max( 0, Math.floor( ( 636 - modsStartY ) / 72 ) );
			const mods = ( s.mods || [] ).slice( 0, maxRows * 2 );
			for ( let i = 0; i < mods.length; i += 2 ) row( modsStartY + ( i / 2 ) * 72, mods.slice( i, i + 2 ).map( ( m ): RowItem => ( {
				id: 'modtoggle:' + m.id, label: m.title, active: m.enabled, disabled: s.safeMode, icon: m.enabled ? 'check_circle' : 'hub',
			} ) ).concat( i + 1 >= mods.length && mods.length % 2 ? [ { spacer: true } ] : [] ), 62 );
			row( 650, [ { id: 'page:main', label: 'Назад' }, { id: 'close', label: 'Продолжить', primary: true } ], 72 );
			this.buttons = B.filter( ( b ) => ! b.spacer );
			return;

		}

		if ( this.page === 'areas' ) {

			const types = s.areaTypes || [];
			types.forEach( ( t, i ) => {

				const st = s.areas?.[ t ] || { c: '#888888', o: 1 };
				const y = 112 + i * 64, h = 56;
				B.push( { text: true, label: AREA_LABELS[ t ] || t, x: 40, y, w: 270, h } );
				B.push( { id: `area:${t}:c-`, label: '‹', x: 318, y, w: 60, h } );
				B.push( { swatch: st.c, x: 386, y, w: 92, h, disabled: true } );
				B.push( { id: `area:${t}:c+`, label: '›', x: 486, y, w: 60, h } );
				stepper( `area:${t}:o`, t === 'ground' ? 'Оттенок' : 'Плотность', `${Math.round( st.o * 100 )}%`, 566, W - 40, y, st.o, h );

			} );
			row( 650, [ { id: 'page:settings', label: 'Назад' }, { id: 'area-reset', label: 'Сбросить цвета' }, { id: 'close', label: 'Продолжить', primary: true } ], 72 );
			this.buttons = B;
			return;

		}

		// Режимы (персонажи) в VR выбираются на запястье, здесь — только на ПК
		const heroes = s.heroes || [];
		if ( ! s.vr ) row( 104, heroes.length > HERO_ROW
			? [ ...heroes.slice( 0, HERO_ROW - 1 ).map( heroItem ), { id: 'page:heroes', label: 'Ещё', active: heroes.slice( HERO_ROW - 1 ).some( ( h ) => h.id === s.mode ) } ]
			: heroes.map( heroItem ), 60 );
		if ( s.seated ) {

			row( 232, [
				{ id: 'exit-vehicle', label: 'Выйти из транспорта' },
				{ id: 'recenter', label: 'Пересесть ровно' },
			], 62 );

		} else {

			const spawns = s.spawns || [];
			const items: RowItem[] = spawns.length > SPAWN_ROWS
				? [ ...spawns.slice( 0, SPAWN_ROWS - 1 ).map( spawnItem ), { id: 'page:vehicles', label: 'Весь транспорт' } ]
				: spawns.map( spawnItem );
			const first = Math.ceil( items.length / 2 );
			if ( items.length ) row( 232, items.slice( 0, first ), 62 );
			if ( items.length > first ) row( 304, items.slice( first ), 62 );

		}

		row( 408, [
			{ id: 'respawn', label: 'Респаун' },
			{ id: 'comfort', label: 'Виньетка', active: s.comfort },
			{ id: 'clear-vehicles', label: 'Убрать транспорт', disabled: ! s.vehicles },
			{ id: 'page:settings', label: 'Настройки' },
		], 62 );
		row( 512, [
			{ id: 'open-map', label: 'Карта' },
			{ id: 'page:maps', label: `Мир: ${s.worldTitle || s.world}`, disabled: s.loading },
			{ id: 'page:mods', label: 'Моды' },
			{ id: s.vr ? 'exit-vr' : 'exit-pc', label: s.vr ? 'Выйти из VR' : 'В главное меню' },
		], 62 );
		const online = s.net?.state === 'online';
		row( 626, [
			{ id: 'page:players', label: online ? `Игроки: ${( s.net?.players.length ?? 0 ) + 1}` : 'Мультиплеер', active: online },
			{ id: 'page:skin', label: 'Скин' },
			{ id: 'close', label: 'Продолжить', primary: true },
		], 78 );
		this.buttons = B;

	}

	draw( force = false ) {

		const key = JSON.stringify( [ this.state, this.hover?.id, this.page ] );
		if ( ! force && key === this.lastKey ) return;
		this.lastKey = key;
		const c = this.ctx, s = this.state, m = colors();
		c.clearRect( 0, 0, W, H );
		// панель: контейнер поверхности, крупное скругление, без обводки
		c.fillStyle = m.surfaceContainer;
		shape( c, 0, 0, W, H, 64 );
		c.fill();

		c.textBaseline = 'middle';
		c.textAlign = 'left';
		font( c, this.page === 'main' ? 46 : 40, 800, 'semi-expanded' );
		c.fillStyle = m.onSurface;
		c.fillText( PAGE_TITLE[ this.page ] || 'Меню', 44, this.page === 'main' ? 56 : 50 );
		// справа — как управлять меню, клавишами-плашками
		const how = parseHints( s.vr ? 'Курок — нажать · Запястье — закрыть' : 'ЛКМ — нажать · Tab — закрыть' );
		drawHints( c, how, W / 2, 36, W / 2 - 44, { size: 20, gap: 10, align: 'right' } );

		// подписи групп
		const label = ( t: string, y: number ) => {

			font( c, 22, 700 );
			c.fillStyle = m.onSurfaceVariant;
			c.textAlign = 'left';
			c.fillText( t, 44, y, W - 88 );

		};

		if ( this.page === 'settings' ) {

			label( 'Что показывать', 98 );
			label( 'Громкость', 206 );
			label( 'Сиденье в транспорте и паутина', 388 );

		} else if ( this.page === 'maps' ) {

			label( s.loading ? 'Карта загружается' : 'Новые карты добавляются на странице игры', 96 );

		} else if ( this.page === 'heroes' ) {

			label( s.vr ? 'Герой выбирается и на запястье' : 'Клавиши 1-9 выбирают героя по порядку', 96 );

		} else if ( this.page === 'vehicles' ) {

			label( 'Транспорт появится рядом, сразу садишься', 96 );

		} else if ( this.page === 'mods' ) {

			const acts = ( s.modActions || [] ).slice( 0, 6 );
			if ( acts.length ) {

				label( 'Действия модов', 96 );
				const modsStartY = 124 + Math.ceil( acts.length / 2 ) * 72 + 44;
				if ( ( s.mods || [] ).length ) label( 'Установленные моды', modsStartY - 26 );

			} else {

				label( ( s.mods || [] ).length ? 'Установленные моды (добавляются на странице игры)' : 'Моды не установлены', 96 );

			}

		} else if ( this.page === 'areas' ) {

			label( 'Цвет: стрелки, плотность: − и +, 0% скрывает. «Земля» красит снимок', 96 );

		} else if ( this.page === 'players' ) {

			label( s.net?.text ?? 'Не подключено', 96 );
			if ( ! s.net?.players.length ) label( s.net?.state === 'online' ? 'Пока никого: позови друзей ссылкой со страницы игры' : 'Сервер, комнату и ник задай на странице игры', 240 );

		} else if ( this.page === 'skin' ) {

			label( `Ник: ${s.skin?.name ?? ''} · меняется на странице игры`, 96 );
			label( 'Цвета: стрелки листают палитру, любой цвет можно выбрать на странице игры', 374 );

		} else {

			if ( ! s.vr ) label( 'Герой', 90 );
			if ( s.hint ) drawHints( c, parseHints( s.hint ), 44, s.vr ? 120 : 166, W - 88, { size: 19, gap: 10 } );
			label( s.seated ? 'Транспорт' : 'Транспорт появится рядом, сразу садишься', 216 );
			label( 'Игра', 392 );
			label( s.loading ? 'Карта загружается' : 'Карта меняется без выхода из VR', 496 );

		}

		// кнопки героев — один размер подписи на всю строку
		const heroes = this.buttons.filter( ( b ) => b.id?.startsWith( 'mode:' ) );
		this.heroFs = 26;
		font( c, this.heroFs, 700 );
		while ( this.heroFs > 18 && heroes.some( ( b ) => c.measureText( b.label! ).width > b.w - 90 ) ) font( c, -- this.heroFs, 700 );
		for ( const b of this.buttons ) this.drawButton( c, b, m );
		this.tex.needsUpdate = true;

	}

	drawButton( c: CanvasRenderingContext2D, b: MenuItem, m: Colors ) {

		const hover = this.hover === b && ! b.disabled;
		const full = b.h / 2;

		if ( b.bar ) {

			// середина группы «− значение +»: подпись, значение и полоска прогресса
			c.fillStyle = m.surfaceContainerHighest;
			shape( c, b.x, b.y, b.w, b.h, 12 );
			c.fill();
			fit( c, b.label!, b.w * 0.62, 24, 600 );
			c.fillStyle = m.onSurface;
			c.textAlign = 'left';
			c.fillText( b.label!, b.x + 18, b.y + b.h / 2 - ( b.value != null ? 5 : 0 ) );
			font( c, 24, 800 );
			c.fillStyle = m.primary;
			c.textAlign = 'right';
			c.fillText( ( b.text ?? '' ) as string, b.x + b.w - 18, b.y + b.h / 2 - ( b.value != null ? 5 : 0 ) );
			if ( b.value != null ) {

				const tw = b.w - 36, v = THREE.MathUtils.clamp( b.value, 0, 1 );
				c.fillStyle = m.secondaryContainer;
				shape( c, b.x + 18, b.y + b.h - 16, tw, 6, 3 );
				c.fill();
				c.fillStyle = m.primary;
				shape( c, b.x + 18, b.y + b.h - 16, Math.max( 6, tw * v ), 6, 3 );
				c.fill();

			}

			c.textAlign = 'left';
			return;

		}

		if ( b.text ) {

			font( c, 26, 600 );
			c.fillStyle = m.onSurface;
			c.textAlign = 'left';
			c.fillText( b.label!, b.x, b.y + b.h / 2 + 1, b.w );
			return;

		}

		if ( b.swatch ) {

			c.fillStyle = b.swatch;
			shape( c, b.x, b.y, b.w, b.h, 16 );
			c.fill();
			c.strokeStyle = m.outlineVariant;
			c.lineWidth = 2;
			c.stroke();
			return;

		}

		// −/+ у группы: внешний край — «таблетка», внутренний — небольшое скругление
		const step = /:[-+]$/.test( b.id || '' );
		let r: number | number[] = full, fill = m.secondaryContainer, ink = m.onSecondaryContainer;
		if ( step ) r = b.id!.endsWith( ':-' ) ? [ full, 12, 12, full ] : [ 12, full, full, 12 ];
		if ( b.disabled ) {

			fill = alpha( m.onSurface, 0.1 );
			ink = alpha( m.onSurface, 0.38 );

		} else if ( b.active || b.primary ) {

			fill = m.primary;
			ink = m.onPrimary;
			if ( b.active ) r = 22; // выбранное — скруглённый квадрат (смена формы, как у Expressive)

		}

		if ( hover && ! step ) r = b.active ? 32 : 22; // наведение меняет форму: таблетка → скруглённый квадрат
		c.fillStyle = fill;
		shape( c, b.x, b.y, b.w, b.h, r );
		c.fill();
		if ( hover ) {

			c.fillStyle = alpha( ink.startsWith( '#' ) ? ink : '#ffffff', 0.12 );
			shape( c, b.x, b.y, b.w, b.h, r );
			c.fill();

		}

		const big = b.primary || b.h >= 72;
		const ico = b.icon || ( b.label === 'Назад' ? 'arrow_back' : ICON_OF[ b.id! ] || ( b.id?.startsWith( 'map:' ) ? 'public' : null ) );
		const fs = step ? 40 : big ? 30 : b.id?.startsWith( 'mode:' ) ? this.heroFs : 26;
		const room = b.w - ( ico ? 90 : 40 );
		fit( c, b.label!, room, fs, step ? 600 : 700 );
		const tw = Math.min( c.measureText( b.label! ).width, room );
		const is = big ? 36 : 30;
		const total = tw + ( ico ? is + 12 : 0 );
		const x0 = b.x + ( b.w - total ) / 2;
		if ( ico ) icon( c, ico, x0 + is / 2, b.y + b.h / 2, is, ink );
		c.fillStyle = ink;
		c.textAlign = 'left';
		c.fillText( b.label!, x0 + ( ico ? is + 12 : 0 ), b.y + b.h / 2 + 1, room );

	}

	// Луч из руки → кнопка под ним. Возвращает id нажатой кнопки или null.
	update( input: Input ) {

		if ( ! this.open ) return null;
		_n.set( 0, 0, 1 ).applyQuaternion( this.panel.getWorldQuaternion( new THREE.Quaternion() ) );
		_plane.setFromNormalAndCoplanarPoint( _n, this.group.position );
		let hover: MenuItem | null = null, clicked: string | null = null;
		for ( let i = 1; i >= 0; i -- ) {

			const h = input.hands[ i ];
			const ptr = this.pointers[ i ];
			ptr.line.visible = ptr.dot.visible = false;
			if ( ! h.connected ) continue;
			_ray.set( h.aimOrigin, h.aim );
			if ( ! _ray.intersectPlane( _plane, _hit ) ) continue;
			const dist = _hit.distanceTo( h.aimOrigin );
			if ( dist > 4 ) continue;
			_local.copy( _hit );
			this.panel.worldToLocal( _local );
			const u = ( _local.x / this.width + 0.5 ) * W;
			const v = ( 0.5 - _local.y / this.height ) * H;
			if ( u < 0 || u > W || v < 0 || v > H ) continue;
			ptr.line.visible = ptr.dot.visible = true;
			ptr.line.position.copy( h.aimOrigin );
			ptr.line.lookAt( _hit );
			ptr.line.scale.set( 1, 1, dist );
			ptr.dot.position.copy( _hit ).addScaledVector( _n, 0.002 );
			ptr.dot.quaternion.copy( this.group.quaternion );
			const b = this.buttons.find( ( q ) => q.id && u >= q.x && u <= q.x + q.w && v >= q.y && v <= q.y + q.h && ! q.disabled && ! q.bar );
			if ( b && ! hover ) hover = b;
			if ( b && h.triggerDown ) clicked = b.id!;
			if ( clicked?.startsWith( 'page:' ) ) {

				// листаем страницы меню прямо здесь
				this.page = clicked.slice( 5 );
				this.layout();
				this.draw( true );
				clicked = null;

			}

		}

		this.hover = hover;
		this.draw();
		return clicked;

	}

}
