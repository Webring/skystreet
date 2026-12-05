import * as THREE from 'three';
import { colors, alpha, font, icon, shape, parseHints, drawHints } from '../ui/m3.ts';
import type { Input } from '../physics/input.ts';
import {
	FullMapBaseCache,
	cloneMapSnapshot,
	drawFullMap,
	formatDistance,
	hoverWorldChanged,
	mapSnapshotChanged,
	viewToWorld,
	type MapAtlas,
	type MapSnapshot,
	type MapStyle,
} from './worldMap.ts';

const W = 1024, H = 740;
const MAP_X = 24, MAP_Y = 82, MAP_W = 976, MAP_H = 550;
const MIN_MPP = 0.25;
const PULSE_HZ = 18;
const SETTLE_DELAY_S = 0.1;
const MAP_HINTS = parseHints( 'Курок — метка / тянуть · Стик — масштаб' );

const _plane = new THREE.Plane();
const _ray = new THREE.Ray();
const _hit = new THREE.Vector3();
const _local = new THREE.Vector3();
const _n = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();

type MapButtonId = 'zoom-out' | 'zoom-in' | 'center' | 'style' | 'clear-wp' | 'teleport' | 'close';

interface MapButton {
	id: MapButtonId;
	label: string;
	icon?: string;
	x: number;
	y: number;
	w: number;
	h: number;
	primary?: boolean;
}

export type VRMapAction =
	| { action: 'set-waypoint'; x: number; z: number }
	| { action: 'clear-waypoint' }
	| { action: 'teleport'; x: number; z: number }
	| { action: 'close' };

interface DrawnViewState {
	cx: number;
	cz: number;
	mpp: number;
	style: MapStyle;
	atlas: MapAtlas | null;
	hover: MapButtonId | null;
	hoverWorld: { x: number; z: number } | null;
	title: string;
	hasSat: boolean;
}
interface DragState {
	hand: number;
	startU: number;
	startV: number;
	lastU: number;
	lastV: number;
	dragged: boolean;
}

// Интерактивная 3D-панель карты в VR (метка по клику, сдвиг удержанием, масштаб стиком, телепорт).
export class VRMapPanel {

	canvas: HTMLCanvasElement;
	ctx: CanvasRenderingContext2D;
	private mapCanvas: HTMLCanvasElement;
	private mapCtx: CanvasRenderingContext2D;
	tex: THREE.CanvasTexture;
	width: number;
	height: number;
	panel: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
	group: THREE.Group;
	pointers: { line: THREE.Mesh; dot: THREE.Mesh }[];
	pointerGroup: THREE.Group;
	open: boolean;
	cx: number;
	cz: number;
	metersPerPx: number;
	style: MapStyle;
	hover: MapButtonId | null;
	private hoverWorld: { x: number; z: number } | null;
	private drag: DragState | null;
	private baseCache: FullMapBaseCache;
	private pulseTimer: number;
	private settleTimer: number;
	private needsSettle: boolean;
	private lastAtlas: MapAtlas | null;
	private lastSnap: MapSnapshot | null;
	private lastDrawnSnap: MapSnapshot | null;
	private lastDrawnView: DrawnViewState | null;
	private worldTitle: string;
	private buttons: MapButton[];

	constructor() {

		this.canvas = document.createElement( 'canvas' );
		this.canvas.width = W;
		this.canvas.height = H;
		this.ctx = this.canvas.getContext( '2d' )!;

		this.mapCanvas = document.createElement( 'canvas' );
		this.mapCanvas.width = MAP_W;
		this.mapCanvas.height = MAP_H;
		this.mapCtx = this.mapCanvas.getContext( '2d' )!;

		this.tex = new THREE.CanvasTexture( this.canvas );
		this.tex.colorSpace = THREE.SRGBColorSpace;
		this.tex.generateMipmaps = false;
		this.tex.minFilter = THREE.LinearFilter;

		this.width = 1.08;
		this.height = 0.78;
		this.panel = new THREE.Mesh(
			new THREE.PlaneGeometry( this.width, this.height ),
			new THREE.MeshBasicMaterial( { map: this.tex, transparent: true, depthTest: false, fog: false } ),
		);
		this.panel.renderOrder = 20;
		this.group = new THREE.Group();
		this.group.add( this.panel );
		this.group.visible = false;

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
		this.cx = 0;
		this.cz = 0;
		this.metersPerPx = 1.4;
		this.style = 'scheme';
		this.hover = null;
		this.hoverWorld = null;
		this.drag = null;
		this.baseCache = new FullMapBaseCache();
		this.pulseTimer = 1 / PULSE_HZ;
		this.settleTimer = 0;
		this.needsSettle = false;
		this.lastAtlas = null;
		this.lastSnap = null;
		this.lastDrawnSnap = null;
		this.lastDrawnView = null;
		this.worldTitle = 'Карта';

		const y = 648, h = 68, g = 10;
		const specs: Omit<MapButton, 'x' | 'y' | 'h'>[] = [
			{ id: 'zoom-out', label: '−', w: 64 },
			{ id: 'zoom-in', label: '+', w: 64 },
			{ id: 'center', label: 'На мне', icon: 'my_location', w: 138 },
			{ id: 'style', label: 'Спутник', icon: 'public', w: 152 },
			{ id: 'clear-wp', label: 'Снять метку', icon: 'close', w: 176 },
			{ id: 'teleport', label: 'Телепорт', icon: 'rocket_launch', w: 174, primary: true },
			{ id: 'close', label: 'Закрыть', icon: 'close', w: 148 },
		];
		let x = 24;
		this.buttons = specs.map( ( s ) => {

			const b: MapButton = { ...s, x, y, h };
			x += s.w + g;
			return b;

		} );

	}

	get objects() {

		return [ this.group, this.pointerGroup ];

	}

	private maxMetersPerPx( atlas: MapAtlas ): number {

		return Math.max( 4, atlas.data.bounds.size / 360 );

	}

	private clampView( atlas: MapAtlas ) {

		const b = atlas.data.bounds;
		this.metersPerPx = THREE.MathUtils.clamp( this.metersPerPx, MIN_MPP, this.maxMetersPerPx( atlas ) );
		this.cx = THREE.MathUtils.clamp( this.cx, b.minX, b.minX + b.size );
		this.cz = THREE.MathUtils.clamp( this.cz, b.minZ, b.minZ + b.size );

	}

	show(
		headPos: THREE.Vector3,
		headYaw: number,
		frame: THREE.Matrix4 | null,
		atlas: MapAtlas,
		snap: MapSnapshot,
		title = 'Карта',
	) {

		this.open = true;
		this.worldTitle = title;
		this.group.visible = this.pointerGroup.visible = true;
		const fx = - Math.sin( headYaw ), fz = - Math.cos( headYaw );
		this.group.position.set( headPos.x + fx * 0.85, headPos.y - 0.1, headPos.z + fz * 0.85 );
		this.group.rotation.set( - 0.12, headYaw, 0, 'YXZ' );
		this.group.scale.set( 1, 1, 1 );
		if ( frame ) {

			this.group.updateMatrix();
			_m.multiplyMatrices( frame, this.group.matrix ).decompose( this.group.position, this.group.quaternion, _s );

		}

		this.group.updateMatrixWorld( true );
		this.cx = snap.x;
		this.cz = snap.z;
		this.metersPerPx = THREE.MathUtils.clamp( atlas.data.bounds.size / 1000, 0.8, 3.2 );
		if ( this.style === 'satellite' && ! atlas.hasSatellite() ) this.style = 'scheme';
		this.drag = null;
		this.hover = null;
		this.hoverWorld = null;
		this.needsSettle = false;
		this.settleTimer = 0;
		this.pulseTimer = 1 / PULSE_HZ;
		this.clampView( atlas );
		this.draw( atlas, snap, false );

	}

	hide() {

		this.open = false;
		this.group.visible = this.pointerGroup.visible = false;
		this.hover = null;
		this.hoverWorld = null;
		this.drag = null;
		this.needsSettle = false;
		this.settleTimer = 0;

	}

	redrawIfCached() {

		this.baseCache.invalidate();
		if ( this.open && this.lastAtlas && this.lastSnap ) this.draw( this.lastAtlas, this.lastSnap, false );

	}

	clearCache() {

		this.lastAtlas = null;
		this.lastSnap = null;
		this.lastDrawnSnap = null;
		this.lastDrawnView = null;
		this.baseCache.invalidate();

	}

	draw( atlas: MapAtlas, snap: MapSnapshot, interactive = false ) {

		this.lastAtlas = atlas;
		this.lastSnap = snap;
		const c = this.ctx;
		const m = colors();
		const hasSat = atlas.hasSatellite();
		const hasWp = !! snap.waypoint;

		c.clearRect( 0, 0, W, H );
		c.fillStyle = m.surfaceContainer;
		shape( c, 0, 0, W, H, 48 );
		c.fill();

		// Шапка
		c.textBaseline = 'middle';
		c.textAlign = 'left';
		font( c, 32, 800, 'semi-expanded' );
		c.fillStyle = m.onSurface;
		c.fillText( this.worldTitle, 32, 46, 440 );

		drawHints( c, MAP_HINTS, 480, 26, W - 512, { size: 17, gap: 8, align: 'right' } );

		// Холст карты
		drawFullMap( this.mapCtx, MAP_W, MAP_H, atlas, snap, {
			cx: this.cx,
			cz: this.cz,
			metersPerPx: this.metersPerPx,
			style: hasSat ? this.style : 'scheme',
			hoverWorld: this.hoverWorld,
		}, undefined, {
			baseCache: this.baseCache,
			interactive,
			dpr: 1,
		} );

		c.save();
		shape( c, MAP_X, MAP_Y, MAP_W, MAP_H, 24 );
		c.clip();
		c.drawImage( this.mapCanvas, MAP_X, MAP_Y );
		c.restore();

		c.strokeStyle = m.outlineVariant;
		c.lineWidth = 2;
		shape( c, MAP_X, MAP_Y, MAP_W, MAP_H, 24 );
		c.stroke();

		// Плашка дистанции до метки поверх верхнего левого угла карты
		if ( snap.waypoint ) {

			const dist = Math.hypot( snap.waypoint.x - snap.x, snap.waypoint.z - snap.z );
			const txt = `Метка: ${formatDistance( dist )}`;
			font( c, 18, 700 );
			const pw = c.measureText( txt ).width + 24;
			c.fillStyle = alpha( m.surfaceContainerHighest, 0.92 );
			shape( c, MAP_X + 14, MAP_Y + 14, pw, 36, 18 );
			c.fill();
			c.fillStyle = m.primary;
			c.textAlign = 'left';
			c.fillText( txt, MAP_X + 26, MAP_Y + 32 );

		}

		// Кнопки панели
		for ( const b of this.buttons ) {

			const disabled = ( b.id === 'style' && ! hasSat )
				|| ( ( b.id === 'clear-wp' || b.id === 'teleport' ) && ! hasWp );
			const hover = this.hover === b.id && ! disabled;
			const label = b.id === 'style' ? ( this.style === 'satellite' ? 'Схема' : 'Спутник' ) : b.label;
			const ico = b.id === 'style' ? ( this.style === 'satellite' ? 'map' : 'public' ) : b.icon;

			let fill = m.secondaryContainer;
			let ink = m.onSecondaryContainer;
			let r = b.h * 0.5;
			if ( disabled ) {

				fill = alpha( m.onSurface, 0.1 );
				ink = alpha( m.onSurface, 0.38 );

			} else if ( b.primary ) {

				fill = m.primary;
				ink = m.onPrimary;

			}

			if ( hover ) r = 20;
			c.fillStyle = fill;
			shape( c, b.x, b.y, b.w, b.h, r );
			c.fill();
			if ( hover ) {

				c.fillStyle = alpha( ink.startsWith( '#' ) ? ink : '#ffffff', 0.12 );
				shape( c, b.x, b.y, b.w, b.h, r );
				c.fill();

			}

			const step = b.id === 'zoom-in' || b.id === 'zoom-out';
			font( c, step ? 34 : 21, step ? 600 : 700 );
			const room = b.w - ( ico ? 54 : 24 );
			const tw = Math.min( c.measureText( label ).width, room );
			const icoSize = 24;
			const total = tw + ( ico ? icoSize + 8 : 0 );
			const x0 = b.x + ( b.w - total ) * 0.5;
			if ( ico ) icon( c, ico, x0 + icoSize * 0.5, b.y + b.h * 0.5, icoSize, ink );
			c.fillStyle = ink;
			c.textAlign = 'left';
			c.fillText( label, x0 + ( ico ? icoSize + 8 : 0 ), b.y + b.h * 0.5 + 1, room );

		}

		this.lastDrawnSnap = cloneMapSnapshot( snap );
		this.lastDrawnView = {
			cx: this.cx,
			cz: this.cz,
			mpp: this.metersPerPx,
			style: this.style,
			atlas,
			hover: this.hover,
			hoverWorld: this.hoverWorld ? { ...this.hoverWorld } : null,
			title: this.worldTitle,
			hasSat,
		};
		this.tex.needsUpdate = true;

	}

	update( dt: number, input: Input, atlas: MapAtlas, snapOrGet: MapSnapshot | ( () => MapSnapshot ) ): VRMapAction | null {

		if ( ! this.open ) return null;

		let cachedSnap: MapSnapshot | null = null;
		const getSnap = () => ( cachedSnap ??= typeof snapOrGet === 'function' ? snapOrGet() : snapOrGet );

		_n.set( 0, 0, 1 ).applyQuaternion( this.panel.getWorldQuaternion( _q ) );
		_plane.setFromNormalAndCoplanarPoint( _n, this.group.position );

		let hover: MapButtonId | null = null;
		let hoverWorld: { x: number; z: number } | null = null;
		let result: VRMapAction | null = null;
		let stickZooming = false;
		let draggingMap = false;
		let discreteChange = false;

		// Плавный масштаб от стика
		const sy = Math.abs( input.look.y ) > Math.abs( input.move.y ) ? input.look.y : input.move.y;
		if ( Math.abs( sy ) > 0.15 ) {

			this.metersPerPx *= Math.exp( - sy * 1.8 * dt );
			this.clampView( atlas );
			stickZooming = true;

		}

		for ( let i = 1; i >= 0; i -- ) {

			const h = input.hands[ i ];
			const ptr = this.pointers[ i ];
			ptr.line.visible = ptr.dot.visible = false;
			if ( ! h.connected ) {

				if ( this.drag?.hand === i ) this.drag = null;
				continue;

			}

			const clearStaleDrag = () => {

				if ( this.drag?.hand === i && h.trigger <= 0.5 ) this.drag = null;

			};

			_ray.set( h.aimOrigin, h.aim );
			if ( ! _ray.intersectPlane( _plane, _hit ) ) {

				clearStaleDrag();
				continue;

			}

			const dist = _hit.distanceTo( h.aimOrigin );
			if ( dist > 4 ) {

				clearStaleDrag();
				continue;

			}

			_local.copy( _hit );
			this.panel.worldToLocal( _local );
			const u = ( _local.x / this.width + 0.5 ) * W;
			const v = ( 0.5 - _local.y / this.height ) * H;
			if ( u < 0 || u > W || v < 0 || v > H ) {

				clearStaleDrag();
				continue;

			}

			ptr.line.visible = ptr.dot.visible = true;
			ptr.line.position.copy( h.aimOrigin );
			ptr.line.lookAt( _hit );
			ptr.line.scale.set( 1, 1, dist );
			ptr.dot.position.copy( _hit ).addScaledVector( _n, 0.002 );
			ptr.dot.quaternion.copy( this.group.quaternion );

			const inMap = u >= MAP_X && u <= MAP_X + MAP_W && v >= MAP_Y && v <= MAP_Y + MAP_H;
			if ( inMap && ! hoverWorld ) {

				const [ wx, wz ] = viewToWorld( u - MAP_X, v - MAP_Y, { cx: this.cx, cz: this.cz, metersPerPx: this.metersPerPx }, MAP_W, MAP_H );
				hoverWorld = { x: wx, z: wz };

			}

			const btn = this.buttons.find( ( q ) => u >= q.x && u <= q.x + q.w && v >= q.y && v <= q.y + q.h );
			if ( btn && ! hover ) hover = btn.id;

			// Обработка нажатий кнопок
			if ( btn && h.triggerDown ) {

				const hasSat = atlas.hasSatellite();
				if ( btn.id === 'zoom-in' ) {

					this.metersPerPx *= 0.72;
					this.clampView( atlas );
					discreteChange = true;

				} else if ( btn.id === 'zoom-out' ) {

					this.metersPerPx *= 1.38;
					this.clampView( atlas );
					discreteChange = true;

				} else if ( btn.id === 'center' ) {

					const snap = getSnap();
					this.cx = snap.x;
					this.cz = snap.z;
					this.clampView( atlas );
					discreteChange = true;

				} else if ( btn.id === 'style' && hasSat ) {

					this.style = this.style === 'satellite' ? 'scheme' : 'satellite';
					discreteChange = true;

				} else if ( btn.id === 'clear-wp' && getSnap().waypoint ) {

					result = { action: 'clear-waypoint' };

				} else if ( btn.id === 'teleport' ) {

					const wp = getSnap().waypoint;
					if ( wp ) result = { action: 'teleport', x: wp.x, z: wp.z };

				} else if ( btn.id === 'close' ) {

					result = { action: 'close' };

				}

			}

			// Перетаскивание и клик по области карты
			if ( inMap && h.triggerDown && ! this.drag ) {

				this.drag = { hand: i, startU: u, startV: v, lastU: u, lastV: v, dragged: false };

			} else if ( this.drag && this.drag.hand === i ) {

				if ( h.trigger > 0.5 ) {

					if ( ! this.drag.dragged && Math.hypot( u - this.drag.startU, v - this.drag.startV ) > 14 ) {

						this.drag.dragged = true;

					}

					if ( this.drag.dragged ) {

						this.cx -= ( u - this.drag.lastU ) * this.metersPerPx;
						this.cz -= ( v - this.drag.lastV ) * this.metersPerPx;
						this.clampView( atlas );
						draggingMap = true;

					}

					this.drag.lastU = u;
					this.drag.lastV = v;

				} else {

					if ( ! this.drag.dragged && inMap ) {

						const [ wx, wz ] = viewToWorld( u - MAP_X, v - MAP_Y, { cx: this.cx, cz: this.cz, metersPerPx: this.metersPerPx }, MAP_W, MAP_H );
						result = { action: 'set-waypoint', x: wx, z: wz };

					}

					this.drag = null;

				}

			}

		}

		this.hover = hover;
		this.hoverWorld = hoverWorld;

		const isInteractiveNow = stickZooming || draggingMap;
		if ( isInteractiveNow ) {

			this.needsSettle = true;
			this.settleTimer = SETTLE_DELAY_S;

		} else if ( discreteChange ) {

			this.needsSettle = false;
			this.settleTimer = 0;

		}

		let settleDue = false;
		if ( ! isInteractiveNow && this.needsSettle ) {

			this.settleTimer -= dt;
			if ( this.settleTimer <= 0 ) {

				this.needsSettle = false;
				this.settleTimer = 0;
				settleDue = true;

			}

		}

		const snap = getSnap();
		const hasSat = atlas.hasSatellite();
		const ld = this.lastDrawnView;
		const viewChanged = ! ld
			|| ld.atlas !== atlas
			|| ld.cx !== this.cx
			|| ld.cz !== this.cz
			|| ld.mpp !== this.metersPerPx
			|| ld.style !== this.style
			|| ld.hasSat !== hasSat
			|| ld.title !== this.worldTitle;
		const uiChanged = ! ld
			|| ld.hover !== this.hover
			|| hoverWorldChanged( this.hoverWorld, ld.hoverWorld, this.metersPerPx );
		const snapChanged = mapSnapshotChanged( snap, this.lastDrawnSnap );

		let pulseChanged = false;
		if ( snap.waypoint !== null ) {

			this.pulseTimer -= dt;
			if ( this.pulseTimer <= 0 ) {

				this.pulseTimer = 1 / PULSE_HZ;
				pulseChanged = true;

			}

		} else {

			this.pulseTimer = 1 / PULSE_HZ;

		}

		if ( discreteChange || viewChanged || uiChanged || snapChanged || pulseChanged || settleDue ) {

			const interactive = isInteractiveNow || this.needsSettle;
			this.draw( atlas, snap, interactive );

		}

		return result;

	}

}
