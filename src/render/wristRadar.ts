import * as THREE from 'three';
import { colors, alpha, font, icon, shape } from '../ui/m3.ts';
import {
	compassText,
	drawRadar,
	formatDistance,
	radarRangeFor,
	type MapAtlas,
	type MapSnapshot,
	type MapStyle,
} from './worldMap.ts';

const W = 384, H = 448;
const RADAR_SIZE = 304;
const RADAR_CX = W * 0.5;
const RADAR_CY = 164;

const _tip = new THREE.Vector3();
const _n = new THREE.Vector3();
const _p = new THREE.Vector3();
const _to = new THREE.Vector3();

interface RadarButton {
	id: 'zoom' | 'map';
	x: number;
	y: number;
	w: number;
	h: number;
}

// Компактный радар на правом запястье в VR: нажимается указательным пальцем левой руки.
export class WristRadar {

	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	private radarCanvas: HTMLCanvasElement;
	private radarCtx: CanvasRenderingContext2D;
	tex: THREE.CanvasTexture;
	w: number;
	h: number;
	mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
	buttons: RadarButton[];
	hover: 'zoom' | 'map' | 'disc' | null;
	pressed: boolean;
	cooldown: number;
	flash: 'zoom' | 'map' | null;
	manualRange: number;
	style: MapStyle;
	private redrawTimer: number;
	private lastUiKey: string;
	private lastAtlas: MapAtlas | null;
	private lastSnap: MapSnapshot | null;

	constructor() {

		this.canvas = document.createElement( 'canvas' );
		this.canvas.width = W;
		this.canvas.height = H;
		this.ctx = this.canvas.getContext( '2d' )!;

		this.radarCanvas = document.createElement( 'canvas' );
		this.radarCanvas.width = RADAR_SIZE;
		this.radarCanvas.height = RADAR_SIZE;
		this.radarCtx = this.radarCanvas.getContext( '2d' )!;

		this.tex = new THREE.CanvasTexture( this.canvas );
		this.tex.colorSpace = THREE.SRGBColorSpace;
		this.tex.anisotropy = 4;

		this.w = 0.125;
		this.h = 0.145;
		this.mesh = new THREE.Mesh(
			new THREE.PlaneGeometry( this.w, this.h ),
			new THREE.MeshBasicMaterial( { map: this.tex, transparent: true, depthTest: false, fog: false } ),
		);
		this.mesh.renderOrder = 10;

		this.buttons = [
			{ id: 'zoom', x: 18, y: 368, w: 168, h: 62 },
			{ id: 'map', x: 198, y: 368, w: 168, h: 62 },
		];
		this.hover = null;
		this.pressed = false;
		this.cooldown = 0;
		this.flash = null;
		this.manualRange = 0;
		this.style = 'scheme';
		this.redrawTimer = 0;
		this.lastUiKey = '';
		this.lastAtlas = null;
		this.lastSnap = null;

	}

	private rangeLabel(): string {

		return this.manualRange > 0 ? formatDistance( this.manualRange ) : 'Авто';

	}

	draw( atlas: MapAtlas, snap: MapSnapshot ) {

		this.lastAtlas = atlas;
		this.lastSnap = snap;
		const c = this.ctx;
		const m = colors();
		const range = radarRangeFor( snap.speed, snap.alt, this.manualRange );

		c.clearRect( 0, 0, W, H );
		c.fillStyle = m.surfaceContainer;
		shape( c, 0, 0, W, H, 46 );
		c.fill();

		// Сам круглый радар
		drawRadar( this.radarCtx, RADAR_SIZE, atlas, snap, {
			range,
			style: this.style,
			rotate: true,
		} );
		c.drawImage( this.radarCanvas, RADAR_CX - RADAR_SIZE * 0.5, RADAR_CY - RADAR_SIZE * 0.5 );

		// Строка курса и дистанции до вейпоинта
		c.textBaseline = 'middle';
		font( c, 22, 700 );
		c.fillStyle = m.onSurface;
		c.textAlign = 'left';
		c.fillText( compassText( snap.heading ), 24, 340 );

		c.textAlign = 'right';
		if ( snap.waypoint ) {

			const dist = Math.hypot( snap.waypoint.x - snap.x, snap.waypoint.z - snap.z );
			c.fillStyle = m.primary;
			c.fillText( `→ ${formatDistance( dist )}`, W - 24, 340 );

		} else {

			c.fillStyle = m.onSurfaceVariant;
			c.fillText( `${Math.round( snap.alt )} м`, W - 24, 340 );

		}

		// Кнопки снизу
		for ( const b of this.buttons ) {

			const isMap = b.id === 'map';
			const hover = this.hover === b.id;
			const flash = this.flash === b.id;
			const r = flash ? b.h * 0.5 : hover ? 22 : 31;
			c.fillStyle = flash ? m.primary : isMap ? m.primaryContainer : m.secondaryContainer;
			shape( c, b.x, b.y, b.w, b.h, r );
			c.fill();
			if ( hover ) {

				c.fillStyle = alpha( '#ffffff', 0.12 );
				shape( c, b.x, b.y, b.w, b.h, r );
				c.fill();

			}

			const ink = flash ? m.onPrimary : isMap ? m.onPrimaryContainer : m.onSecondaryContainer;
			const ico = isMap ? 'map' : 'my_location';
			const label = isMap ? 'Карта' : this.rangeLabel();
			icon( c, ico, b.x + 32, b.y + b.h * 0.5, 28, ink );
			font( c, 22, 700 );
			c.fillStyle = ink;
			c.textAlign = 'left';
			c.fillText( label, b.x + 54, b.y + b.h * 0.5 + 1, b.w - 64 );

		}

		this.tex.needsUpdate = true;

	}

	redrawIfCached() {

		if ( this.lastAtlas && this.lastSnap ) this.draw( this.lastAtlas, this.lastSnap );

	}

	clearCache() {

		this.lastAtlas = null;
		this.lastSnap = null;

	}

	update(
		dt: number,
		fingerTip: THREE.Vector3 | null,
		headPos: THREE.Vector3,
		atlas: MapAtlas,
		snapOrGet: MapSnapshot | ( () => MapSnapshot ),
	): 'zoom' | 'map' | null {

		this.cooldown = Math.max( 0, this.cooldown - dt );
		if ( this.flash && this.cooldown < 0.15 ) this.flash = null;
		if ( ! this.mesh.visible ) return null;

		// Если запястье отвёрнуто от лица — не тратим время на перерисовку и касания
		this.mesh.getWorldPosition( _p );
		_n.set( 0, 0, 1 ).transformDirection( this.mesh.matrixWorld );
		const facing = _n.dot( _to.subVectors( headPos, _p ).normalize() ) > 0.1;
		if ( ! facing ) return null;

		let hover: 'zoom' | 'map' | 'disc' | null = null;
		let pressed: 'zoom' | 'map' | null = null;
		if ( fingerTip ) {

			_tip.copy( fingerTip );
			this.mesh.worldToLocal( _tip );
			const u = ( _tip.x / this.w + 0.5 ) * W;
			const v = ( 0.5 - _tip.y / this.h ) * H;
			const z = _tip.z;
			if ( z > - 0.03 && z < 0.04 ) {

				const btn = this.buttons.find( ( b ) => u >= b.x && u <= b.x + b.w && v >= b.y && v <= b.y + b.h );
				if ( btn ) hover = btn.id;
				else if ( Math.hypot( u - RADAR_CX, v - RADAR_CY ) <= RADAR_SIZE * 0.5 ) hover = 'disc';

			}

			if ( hover && z < 0.008 && ! this.pressed && this.cooldown <= 0 ) {

				pressed = hover === 'disc' ? 'zoom' : hover;
				this.pressed = true;
				this.cooldown = 0.4;
				this.flash = pressed;

			}

			if ( ! hover || z > 0.018 ) this.pressed = false;

		}

		this.hover = hover;
		this.redrawTimer -= dt;
		const uiKey = `${this.hover}|${this.flash}|${this.manualRange}|${this.style}`;
		if ( uiKey !== this.lastUiKey || this.redrawTimer <= 0 ) {

			this.lastUiKey = uiKey;
			this.redrawTimer = 1 / 15;
			this.draw( atlas, typeof snapOrGet === 'function' ? snapOrGet() : snapOrGet );

		}

		return pressed;

	}

}
