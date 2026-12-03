import * as THREE from 'three';
import { colors, alpha, font, icon, shape, parseHints, drawHints } from '../ui/m3.ts';

const W = 768, H = 480;
const _tip = new THREE.Vector3();
const _n = new THREE.Vector3();
const _p = new THREE.Vector3();
const _to = new THREE.Vector3();

const HERO_ROW = 5;

// Кнопка на экране (в пикселях canvas); mode — у кнопок выбора героя
interface WristButton { id: string; label: string; icon: string; mode?: string; group?: boolean; x: number; y: number; w: number; h: number }
// Что показать: режим, скорость (км/ч), высота (м), газ 0..1, состояние и подсказка
export interface WristInfo { mode?: string; speed?: number; alt?: number; gas?: number; state?: string; hint?: string }

// Экран на левом запястье: выбор персонажа (режима), скорость, высота, газ и кнопка меню.
// Нажимаешь указательным пальцем правой руки — как кнопку на часах.
export class WristPanel {

	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	tex: THREE.CanvasTexture;
	w: number;
	h: number;
	mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
	info: WristInfo;
	mode: string;
	hover: WristButton | null;
	pressed: boolean;
	cooldown: number;
	flash: string | null;
	lastKey: string;
	buttons: WristButton[];
	hidden: Set<string>;

	constructor() {

		this.canvas = document.createElement( 'canvas' );
		this.canvas.width = W;
		this.canvas.height = H;
		this.ctx = this.canvas.getContext( '2d' )!;
		this.tex = new THREE.CanvasTexture( this.canvas );
		this.tex.colorSpace = THREE.SRGBColorSpace;
		this.tex.anisotropy = 4;
		this.w = 0.15;
		this.h = this.w * H / W;
		this.mesh = new THREE.Mesh(
			new THREE.PlaneGeometry( this.w, this.h ),
			new THREE.MeshBasicMaterial( { map: this.tex, transparent: true, depthTest: false, fog: false } ),
		);
		this.mesh.renderOrder = 10;
		this.info = {};
		this.mode = 'odm';
		this.hover = null;
		this.pressed = false;
		this.cooldown = 0;
		this.flash = null;
		this.lastKey = '';
		this.buttons = [];
		this.hidden = new Set();
		this.setHeroes( [] );

	}

	// режимы — группа соединённых кнопок (зазор 4 пикс.), меню — расширенная плавающая кнопка
	setHeroes( heroes: { id: string; name: string; icon: string }[] ) {

		const list = heroes.length > HERO_ROW
			? [ ...heroes.slice( 0, HERO_ROW - 1 ).map( ( h ) => ( { id: 'mode:' + h.id, label: h.name, mode: h.id, icon: h.icon } ) ), { id: 'heroes', label: 'Ещё', icon: 'expand_more' } ]
			: heroes.map( ( h ) => ( { id: 'mode:' + h.id, label: h.name, mode: h.id, icon: h.icon } ) );
		this.hidden = new Set( heroes.length > HERO_ROW ? heroes.slice( HERO_ROW - 1 ).map( ( h ) => h.id ) : [] );
		const n = Math.max( 1, list.length );
		const bw = ( W - 24 * 2 - 4 * ( n - 1 ) ) / n;
		this.buttons = list.map( ( m, i ) => ( { ...m, group: true, x: 24 + i * ( bw + 4 ), y: 20, w: bw, h: 112 } ) );
		this.buttons.push( { id: 'menu', label: 'Меню', icon: 'menu', x: W - 24 - 236, y: H - 20 - 104, w: 236, h: 104 } );
		this.hover = null;
		this.lastKey = '';

	}

	setInfo( info: WristInfo, mode: string ) {

		this.info = info;
		this.mode = mode;
		this.draw();

	}

	draw() {

		const key = JSON.stringify( [ this.info, this.mode, this.hover?.id, this.flash ] );
		if ( key === this.lastKey ) return;
		this.lastKey = key;
		const c = this.ctx, info = this.info, m = colors();
		c.clearRect( 0, 0, W, H );
		c.fillStyle = m.surfaceContainer;
		shape( c, 0, 0, W, H, 56 );
		c.fill();
		c.textBaseline = 'middle';

		// режимы: внешние углы группы крупные, внутренние мелкие; выбранный — основной цвет и полное скругление
		const modes = this.buttons.filter( ( b ) => b.group );
		// один размер подписи на всю группу — по самой длинной
		let fs = 30;
		font( c, fs, 700 );
		while ( fs > 20 && modes.some( ( b ) => c.measureText( b.label ).width > b.w - 20 ) ) font( c, -- fs, 700 );
		modes.forEach( ( b, i ) => {

			const active = b.mode === this.mode || ( b.id === 'heroes' && this.hidden.has( this.mode ) ), hover = this.hover === b, flash = this.flash === b.id;
			const big = b.h / 2, small = 14;
			let r: number | number[] = [ i === 0 ? big : small, i === modes.length - 1 ? big : small, i === modes.length - 1 ? big : small, i === 0 ? big : small ];
			if ( active || flash ) r = 40;
			else if ( hover ) r = 28;
			const fill = active || flash ? m.primary : m.secondaryContainer, ink = active || flash ? m.onPrimary : m.onSecondaryContainer;
			c.fillStyle = fill;
			shape( c, b.x, b.y, b.w, b.h, r );
			c.fill();
			if ( hover ) {

				c.fillStyle = alpha( '#ffffff', 0.1 );
				shape( c, b.x, b.y, b.w, b.h, r );
				c.fill();

			}

			icon( c, b.icon, b.x + b.w / 2, b.y + 38, 44, ink );
			font( c, fs, 700 );
			c.fillStyle = ink;
			c.textAlign = 'center';
			c.fillText( b.label, b.x + b.w / 2, b.y + 86 );

		} );

		// скорость крупно, высота рядом
		c.textAlign = 'left';
		font( c, 28, 700 );
		c.fillStyle = m.primary;
		c.fillText( info.mode || '', 30, 168 );
		font( c, 104, 800, 'semi-expanded' );
		c.fillStyle = m.onSurface;
		const sp = `${info.speed ?? 0}`;
		c.fillText( sp, 26, 238 );
		const sw = c.measureText( sp ).width;
		font( c, 30, 600 );
		c.fillStyle = m.onSurfaceVariant;
		c.fillText( 'км/ч', 40 + sw, 258 );
		icon( c, 'height', 470, 236, 48, m.onSurfaceVariant );
		font( c, 56, 800 );
		c.fillStyle = m.onSurface;
		c.fillText( `${info.alt ?? 0} м`, 500, 238 );

		// газ: толстая дорожка, активная часть и точка-ограничитель в конце
		if ( info.gas !== undefined ) {

			const x = 30, y = 288, w = W - 60, h = 18, v = THREE.MathUtils.clamp( info.gas, 0, 1 );
			c.fillStyle = m.secondaryContainer;
			shape( c, x, y, w, h, h / 2 );
			c.fill();
			c.fillStyle = v > 0.25 ? m.primary : m.error;
			if ( v > 0 ) {

				shape( c, x, y, Math.max( h, w * v - 6 ), h, h / 2 );
				c.fill();

			}

			c.beginPath();
			c.arc( x + w - h / 2, y + h / 2, 3, 0, Math.PI * 2 );
			c.fill();

		}

		// состояние — плашка третичного цвета
		if ( info.state ) {

			const st = parseHints( info.state )[ 0 ];
			font( c, 28, 800 );
			const kw = st.key ? c.measureText( st.key ).width + 24 : 0;
			font( c, 28, 600 );
			const tw = Math.min( c.measureText( st.text ).width, W - 380 - kw );
			c.fillStyle = m.tertiaryContainer;
			shape( c, 30, 326, kw + ( kw ? 10 : 0 ) + tw + 36, 52, 16 );
			c.fill();
			let x = 48;
			if ( st.key ) {

				c.fillStyle = m.onTertiaryContainer;
				shape( c, x - 6, 334, kw, 36, 10 );
				c.fill();
				font( c, 28, 800 );
				c.fillStyle = m.tertiaryContainer;
				c.textAlign = 'center';
				c.fillText( st.key, x - 6 + kw / 2, 353 );
				c.textAlign = 'left';
				x += kw + 4;

			}

			font( c, 28, 600 );
			c.fillStyle = m.onTertiaryContainer;
			c.fillText( st.text, x, 353, W - 380 - kw );

		}

		if ( info.hint ) drawHints( c, parseHints( info.hint ), 30, H - 112, W - 320, { size: 22, gap: 10 } );

		// меню — расширенная плавающая кнопка (скруглённый квадрат, при наведении скругляется сильнее)
		const mb = this.buttons.find( ( b ) => b.id === 'menu' )!;
		const hover = this.hover === mb, flash = this.flash === 'menu';
		const r = flash ? mb.h / 2 : hover ? 40 : 28;
		c.fillStyle = flash ? m.primary : m.primaryContainer;
		shape( c, mb.x, mb.y, mb.w, mb.h, r );
		c.fill();
		if ( hover ) {

			c.fillStyle = alpha( '#ffffff', 0.1 );
			shape( c, mb.x, mb.y, mb.w, mb.h, r );
			c.fill();

		}

		const ink = flash ? m.onPrimary : m.onPrimaryContainer;
		icon( c, 'menu', mb.x + 56, mb.y + mb.h / 2, 44, ink );
		font( c, 36, 700 );
		c.fillStyle = ink;
		c.textAlign = 'left';
		c.fillText( mb.label, mb.x + 92, mb.y + mb.h / 2 + 1 );

		this.tex.needsUpdate = true;

	}

	// Палец (кончик указательного другой руки) жмёт кнопки. Возвращает id нажатой кнопки.
	update( dt: number, fingerTip: THREE.Vector3 | null, headPos: THREE.Vector3 ) {

		this.cooldown = Math.max( 0, this.cooldown - dt );
		if ( this.flash && this.cooldown < 0.15 ) this.flash = null;
		let hover: WristButton | null = null, pressed: string | null = null;
		if ( fingerTip && this.mesh.visible ) {

			// экран должен смотреть на нас — иначе палец случайно задевает при махании руками
			this.mesh.getWorldPosition( _p );
			_n.set( 0, 0, 1 ).transformDirection( this.mesh.matrixWorld );
			const facing = _n.dot( _to.subVectors( headPos, _p ).normalize() ) > 0.25;
			_tip.copy( fingerTip );
			this.mesh.worldToLocal( _tip );
			const u = ( _tip.x / this.w + 0.5 ) * W, v = ( 0.5 - _tip.y / this.h ) * H;
			const z = _tip.z;
			if ( facing && z > - 0.03 && z < 0.04 ) hover = this.buttons.find( ( b ) => u >= b.x && u <= b.x + b.w && v >= b.y && v <= b.y + b.h ) || null;
			if ( hover && z < 0.008 && ! this.pressed && this.cooldown <= 0 ) {

				pressed = hover.id;
				this.pressed = true;
				this.cooldown = 0.45;
				this.flash = hover.id;

			}

			if ( ! hover || z > 0.018 ) this.pressed = false;

		}

		this.hover = hover;
		this.draw();
		return pressed;

	}

}
