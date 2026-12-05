import {
	FullMapBaseCache,
	cloneMapSnapshot,
	compassText,
	drawFullMap,
	drawRadar,
	formatDistance,
	hoverWorldChanged,
	mapSnapshotChanged,
	radarRangeFor,
	viewToWorld,
	type MapAtlas,
	type MapSnapshot,
	type MapStyle,
} from './worldMap.ts';

const clamp = ( v: number, lo: number, hi: number ) => ( v < lo ? lo : v > hi ? hi : v );

export interface PCMapHandlers {
	onSetWaypoint( x: number, z: number ): void;
	onClearWaypoint(): void;
	onTeleport( x: number, z: number ): void;
	onClose(): void;
}

// Контроллер радара в HUD и полноэкранной интерактивной карты на ПК.
export class PCMapUI {

	private radarCanvas: HTMLCanvasElement;
	private radarCtx: CanvasRenderingContext2D;
	private radarHeading: HTMLElement;
	private radarWp: HTMLElement;
	private radarRange: HTMLElement;

	private overlay: HTMLElement;
	private mapCanvas: HTMLCanvasElement;
	private mapCtx: CanvasRenderingContext2D;
	private mapTitle: HTMLElement;
	private mapCoords: HTMLElement;
	private mapWpChip: HTMLElement;
	private styleScheme: HTMLInputElement;
	private styleSat: HTMLInputElement;
	private clearWpBtn: HTMLButtonElement;
	private teleportBtn: HTMLButtonElement;

	private handlers: PCMapHandlers;
	private radarTimer = 0;
	private fullTimer = 0;
	private lastAtlas: MapAtlas | null = null;
	private lastSnap: MapSnapshot | null = null;
	private lastDrawnSnap: MapSnapshot | null = null;
	private lastHoverWorld: { x: number; z: number } | null = null;
	private lastRadarStyle: MapStyle = 'scheme';
	private lastManualRange = 0;
	private baseCache = new FullMapBaseCache();
	private settleTimer: number | null = null;
	private isSettling = false;

	isOpen = false;
	cx = 0;
	cz = 0;
	metersPerPx = 1.4;
	style: MapStyle = 'scheme';
	private hoverWorld: { x: number; z: number } | null = null;
	private drag: { startX: number; startY: number; lastX: number; lastY: number; moved: boolean } | null = null;

	constructor( handlers: PCMapHandlers ) {

		this.handlers = handlers;
		const $ = <T extends HTMLElement = HTMLElement>( id: string ) => document.getElementById( id ) as T;

		this.radarCanvas = $( 'radar-canvas' );
		this.radarCtx = this.radarCanvas.getContext( '2d' )!;
		this.radarHeading = $( 'radar-heading' );
		this.radarWp = $( 'radar-wp' );
		this.radarRange = $( 'radar-range' );

		this.overlay = $( 'map-overlay' );
		this.mapCanvas = $( 'map-canvas' );
		this.mapCtx = this.mapCanvas.getContext( '2d' )!;
		this.mapTitle = $( 'map-title' );
		this.mapCoords = $( 'map-coords' );
		this.mapWpChip = $( 'map-wp-chip' );
		this.styleScheme = $( 'map-style-scheme' );
		this.styleSat = $( 'map-style-sat' );
		this.clearWpBtn = $( 'map-clear-wp' );
		this.teleportBtn = $( 'map-teleport' );

		this.bindEvents( $ );

	}

	private bindEvents( $: <T extends HTMLElement = HTMLElement>( id: string ) => T ) {

		$( 'map-close-x' ).addEventListener( 'click', () => this.handlers.onClose() );
		$( 'map-continue' ).addEventListener( 'click', () => this.handlers.onClose() );
		$( 'map-clear-wp' ).addEventListener( 'click', () => this.handlers.onClearWaypoint() );
		$( 'map-teleport' ).addEventListener( 'click', () => {

			if ( this.lastSnap?.waypoint ) this.handlers.onTeleport( this.lastSnap.waypoint.x, this.lastSnap.waypoint.z );

		} );
		$( 'map-zoom-in' ).addEventListener( 'click', () => this.zoomBy( 0.72 ) );
		$( 'map-zoom-out' ).addEventListener( 'click', () => this.zoomBy( 1.38 ) );
		$( 'map-center' ).addEventListener( 'click', () => {

			if ( ! this.lastSnap || ! this.lastAtlas ) return;
			this.cancelSettle();
			this.cx = this.lastSnap.x;
			this.cz = this.lastSnap.z;
			this.clampView( this.lastAtlas );
			this.drawFull( this.lastAtlas, this.lastSnap, false );

		} );

		this.styleScheme.addEventListener( 'change', () => {

			if ( this.styleScheme.checked ) {

				this.cancelSettle();
				this.style = 'scheme';
				this.redrawFull();

			}

		} );
		this.styleSat.addEventListener( 'change', () => {

			if ( this.styleSat.checked && this.lastAtlas?.hasSatellite() ) {

				this.cancelSettle();
				this.style = 'satellite';
				this.redrawFull();

			}

		} );

		const canvas = this.mapCanvas;
		const localPos = ( e: MouseEvent ) => {

			const r = canvas.getBoundingClientRect();
			return [ e.clientX - r.left, e.clientY - r.top, r.width || 1, r.height || 1 ] as const;

		};

		canvas.addEventListener( 'wheel', ( e ) => {

			if ( ! this.lastAtlas || ! this.lastSnap ) return;
			e.preventDefault();
			const [ mx, my, w, h ] = localPos( e );
			const viewBefore = { cx: this.cx, cz: this.cz, metersPerPx: this.metersPerPx };
			const [ wx0, wz0 ] = viewToWorld( mx, my, viewBefore, w, h );
			const factor = Math.exp( clamp( e.deltaY, - 200, 200 ) * 0.0014 );
			this.metersPerPx = clamp( this.metersPerPx * factor, 0.15, this.maxMetersPerPx( this.lastAtlas ) );
			const viewAfter = { cx: this.cx, cz: this.cz, metersPerPx: this.metersPerPx };
			const [ wx1, wz1 ] = viewToWorld( mx, my, viewAfter, w, h );
			this.cx += wx0 - wx1;
			this.cz += wz0 - wz1;
			this.clampView( this.lastAtlas );
			this.scheduleSettle();
			this.drawFull( this.lastAtlas, this.lastSnap, true );

		}, { passive: false } );

		canvas.addEventListener( 'mousedown', ( e ) => {

			if ( e.button !== 0 ) return;
			const [ mx, my ] = localPos( e );
			this.drag = { startX: mx, startY: my, lastX: mx, lastY: my, moved: false };
			canvas.classList.add( 'dragging' );

		} );

		window.addEventListener( 'mousemove', ( e ) => {

			if ( ! this.isOpen || ! this.lastAtlas || ! this.lastSnap ) return;
			const [ mx, my, w, h ] = localPos( e );
			let movedMap = false;
			if ( this.drag ) {

				if ( ! this.drag.moved && Math.hypot( mx - this.drag.startX, my - this.drag.startY ) > 5 ) {

					this.drag.moved = true;

				}

				if ( this.drag.moved ) {

					this.cx -= ( mx - this.drag.lastX ) * this.metersPerPx;
					this.cz -= ( my - this.drag.lastY ) * this.metersPerPx;
					this.clampView( this.lastAtlas );
					movedMap = true;

				}

				this.drag.lastX = mx;
				this.drag.lastY = my;

			}

			let nextHover: { x: number; z: number } | null = null;
			if ( mx >= 0 && mx <= w && my >= 0 && my <= h ) {

				const [ wx, wz ] = viewToWorld( mx, my, { cx: this.cx, cz: this.cz, metersPerPx: this.metersPerPx }, w, h );
				nextHover = { x: wx, z: wz };

			}

			const hoverChanged = hoverWorldChanged( nextHover, this.lastHoverWorld, this.metersPerPx );
			this.hoverWorld = nextHover;

			if ( movedMap ) {

				this.scheduleSettle();
				this.drawFull( this.lastAtlas, this.lastSnap, true );

			} else if ( hoverChanged ) {

				this.drawFull( this.lastAtlas, this.lastSnap, this.isSettling );

			}

		} );

		window.addEventListener( 'mouseup', ( e ) => {

			if ( e.button !== 0 || ! this.drag ) return;
			const moved = this.drag.moved;
			this.drag = null;
			canvas.classList.remove( 'dragging' );
			if ( ! moved && this.isOpen && e.target === canvas && this.lastAtlas && this.lastSnap ) {

				const [ mx, my, w, h ] = localPos( e );
				const [ wx, wz ] = viewToWorld( mx, my, { cx: this.cx, cz: this.cz, metersPerPx: this.metersPerPx }, w, h );
				this.handlers.onSetWaypoint( wx, wz );

			} else if ( moved && this.isOpen && this.lastAtlas && this.lastSnap ) {

				this.cancelSettle();
				this.drawFull( this.lastAtlas, this.lastSnap, false );

			}

		} );

		canvas.addEventListener( 'dblclick', ( e ) => {

			const [ mx, my, w, h ] = localPos( e );
			const [ wx, wz ] = viewToWorld( mx, my, { cx: this.cx, cz: this.cz, metersPerPx: this.metersPerPx }, w, h );
			this.handlers.onTeleport( wx, wz );

		} );

		canvas.addEventListener( 'contextmenu', ( e ) => {

			e.preventDefault();
			const [ mx, my, w, h ] = localPos( e );
			const [ wx, wz ] = viewToWorld( mx, my, { cx: this.cx, cz: this.cz, metersPerPx: this.metersPerPx }, w, h );
			this.handlers.onTeleport( wx, wz );

		} );

		let overlayMouseDown = false;
		this.overlay.addEventListener( 'mousedown', ( e ) => {

			overlayMouseDown = e.target === this.overlay;

		} );
		this.overlay.addEventListener( 'click', ( e ) => {

			const shouldClose = overlayMouseDown && e.target === this.overlay;
			overlayMouseDown = false;
			if ( shouldClose ) this.handlers.onClose();

		} );
		window.addEventListener( 'resize', () => {

			this.cancelSettle();
			this.redrawFull();

		} );

	}

	private cancelSettle() {

		if ( this.settleTimer !== null ) {

			window.clearTimeout( this.settleTimer );
			this.settleTimer = null;

		}

		this.isSettling = false;

	}

	private scheduleSettle() {

		this.cancelSettle();
		this.isSettling = true;
		this.settleTimer = window.setTimeout( () => {

			this.settleTimer = null;
			this.isSettling = false;
			if ( this.isOpen && this.lastAtlas && this.lastSnap ) this.drawFull( this.lastAtlas, this.lastSnap, false );

		}, 100 );

	}

	private maxMetersPerPx( atlas: MapAtlas ): number {

		const rect = this.mapCanvas.getBoundingClientRect();
		const span = Math.max( 300, Math.min( rect.width || 900, rect.height || 600 ) * 0.8 );
		return Math.max( 4, atlas.data.bounds.size / span );

	}

	private clampView( atlas: MapAtlas ) {

		const b = atlas.data.bounds;
		this.metersPerPx = clamp( this.metersPerPx, 0.15, this.maxMetersPerPx( atlas ) );
		this.cx = clamp( this.cx, b.minX, b.minX + b.size );
		this.cz = clamp( this.cz, b.minZ, b.minZ + b.size );

	}

	private zoomBy( factor: number ) {

		if ( ! this.lastAtlas || ! this.lastSnap ) return;
		this.cancelSettle();
		this.metersPerPx *= factor;
		this.clampView( this.lastAtlas );
		this.drawFull( this.lastAtlas, this.lastSnap, false );

	}

	open( atlas: MapAtlas, snap: MapSnapshot, title: string ) {

		this.cancelSettle();
		this.isOpen = true;
		this.lastAtlas = atlas;
		this.lastSnap = snap;
		this.mapTitle.textContent = title;
		this.cx = snap.x;
		this.cz = snap.z;
		const rect = this.mapCanvas.getBoundingClientRect();
		const span = Math.max( 500, Math.min( rect.width || 1200, rect.height || 800 ) );
		this.metersPerPx = clamp( atlas.data.bounds.size / ( span * 1.15 ), 0.45, Math.max( 2.8, atlas.data.bounds.size / span ) );
		this.drag = null;
		this.hoverWorld = null;
		this.syncSatelliteToggle( atlas );
		this.clampView( atlas );
		this.drawFull( atlas, snap, false );

	}

	close() {

		this.cancelSettle();
		this.isOpen = false;
		this.drag = null;
		this.hoverWorld = null;
		this.lastHoverWorld = null;
		this.mapCanvas.classList.remove( 'dragging' );

	}

	clearCache() {

		this.cancelSettle();
		this.lastAtlas = null;
		this.lastSnap = null;
		this.lastDrawnSnap = null;
		this.lastHoverWorld = null;
		this.baseCache.invalidate();

	}

	syncSatelliteToggle( atlas: MapAtlas ) {

		const hasSat = atlas.hasSatellite();
		this.styleSat.disabled = ! hasSat;
		if ( ! hasSat && this.style === 'satellite' ) {

			this.style = 'scheme';
			this.styleScheme.checked = true;

		}

	}

	updateRadar( dt: number, atlas: MapAtlas, snapOrGet: MapSnapshot | ( () => MapSnapshot ), manualRange: number, style: MapStyle, force = false ) {

		this.lastAtlas = atlas;
		this.lastRadarStyle = style;
		this.lastManualRange = manualRange;
		this.radarTimer -= dt;
		if ( ! force && this.radarTimer > 0 ) return;
		this.radarTimer = 1 / 20;

		const snap = typeof snapOrGet === 'function' ? snapOrGet() : snapOrGet;
		this.lastSnap = snap;

		const cssSize = 256;
		const dpr = Math.min( window.devicePixelRatio || 1, 2 );
		const px = Math.round( cssSize * dpr );
		if ( this.radarCanvas.width !== px || this.radarCanvas.height !== px ) {

			this.radarCanvas.width = px;
			this.radarCanvas.height = px;

		}

		this.radarCtx.setTransform( dpr, 0, 0, dpr, 0, 0 );
		const range = radarRangeFor( snap.speed, snap.alt, manualRange );
		drawRadar( this.radarCtx, cssSize, atlas, snap, {
			range,
			style: atlas.hasSatellite() ? style : 'scheme',
			rotate: true,
			border: false,
		} );

		this.radarHeading.textContent = compassText( snap.heading );
		this.radarRange.textContent = manualRange > 0 ? formatDistance( manualRange ) : 'Авто';
		if ( snap.waypoint ) {

			const dist = Math.hypot( snap.waypoint.x - snap.x, snap.waypoint.z - snap.z );
			this.radarWp.textContent = `→ ${formatDistance( dist )}`;
			this.radarWp.hidden = false;

		} else {

			this.radarWp.hidden = true;

		}

	}

	updateFullTick( dt: number, atlas: MapAtlas, snapOrGet: MapSnapshot | ( () => MapSnapshot ) ) {

		if ( ! this.isOpen ) return;
		this.fullTimer -= dt;
		if ( this.fullTimer <= 0 ) {

			this.fullTimer = 1 / 15;
			const snap = typeof snapOrGet === 'function' ? snapOrGet() : snapOrGet;
			if (
				snap.waypoint === null
				&& atlas === this.lastAtlas
				&& ! mapSnapshotChanged( snap, this.lastDrawnSnap )
			) return;
			this.drawFull( atlas, snap, this.isSettling );

		}

	}

	drawFull( atlas: MapAtlas, snap: MapSnapshot, interactive = false ) {

		this.lastAtlas = atlas;
		this.lastSnap = snap;
		this.syncSatelliteToggle( atlas );

		const rect = this.mapCanvas.getBoundingClientRect();
		const w = Math.max( 1, Math.round( rect.width ) );
		const h = Math.max( 1, Math.round( rect.height ) );
		const dpr = Math.min( window.devicePixelRatio || 1, 2 );
		const pw = Math.round( w * dpr );
		const ph = Math.round( h * dpr );
		if ( this.mapCanvas.width !== pw || this.mapCanvas.height !== ph ) {

			this.mapCanvas.width = pw;
			this.mapCanvas.height = ph;

		}

		this.mapCtx.setTransform( dpr, 0, 0, dpr, 0, 0 );
		drawFullMap( this.mapCtx, w, h, atlas, snap, {
			cx: this.cx,
			cz: this.cz,
			metersPerPx: this.metersPerPx,
			style: atlas.hasSatellite() ? this.style : 'scheme',
			hoverWorld: this.hoverWorld,
		}, undefined, {
			baseCache: this.baseCache,
			interactive,
			dpr,
		} );
		this.lastDrawnSnap = cloneMapSnapshot( snap );
		this.lastHoverWorld = this.hoverWorld ? { ...this.hoverWorld } : null;

		this.mapCoords.textContent = `${Math.round( snap.x )}, ${Math.round( snap.z )} · ${Math.round( snap.alt )} м · ${compassText( snap.heading )}`;
		if ( snap.waypoint ) {

			const dist = Math.hypot( snap.waypoint.x - snap.x, snap.waypoint.z - snap.z );
			this.mapWpChip.textContent = `Метка: ${formatDistance( dist )}`;
			this.mapWpChip.hidden = false;
			this.clearWpBtn.disabled = false;
			this.teleportBtn.disabled = false;

		} else {

			this.mapWpChip.hidden = true;
			this.clearWpBtn.disabled = true;
			this.teleportBtn.disabled = true;

		}

	}

	redrawFull() {

		this.baseCache.invalidate();
		if ( this.isOpen && this.lastAtlas && this.lastSnap ) this.drawFull( this.lastAtlas, this.lastSnap, false );

	}

	redrawAll() {

		this.redrawFull();
		if ( this.lastAtlas && this.lastSnap ) {

			this.updateRadar( 0, this.lastAtlas, this.lastSnap, this.lastManualRange, this.lastRadarStyle, true );

		}

	}

}
