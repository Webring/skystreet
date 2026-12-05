import type { WorldMapData } from '../world/world.ts';
import { colors, alpha, font, shape } from '../ui/m3.ts';

export interface MapBounds {
	minX: number;
	minZ: number;
	size: number;
}

export interface MapView {
	cx: number;
	cz: number;
	metersPerPx: number;
}

export type MapStyle = 'scheme' | 'satellite';

export interface MapMarker {
	id: string;
	x: number;
	z: number;
	label?: string;
	color?: string;
	icon?: string;
}

export interface MapVehicle {
	x: number;
	z: number;
	yaw: number;
	kind: string;
	label: string;
	seated: boolean;
}

export interface MapWaypoint {
	x: number;
	z: number;
	label?: string;
}

export interface MapSnapshot {
	x: number;
	z: number;
	alt: number;
	speed: number;
	heading: number;
	spawn: { x: number; z: number };
	vehicles: MapVehicle[];
	waypoint: MapWaypoint | null;
	markers: MapMarker[];
}

export interface FullMapView extends MapView {
	style: MapStyle;
	hoverWorld?: { x: number; z: number } | null;
}

export interface FullMapDrawOpts {
	baseCache?: FullMapBaseCache;
	interactive?: boolean;
	dpr?: number;
}

export interface RadarDrawOpts {
	range: number;
	style: MapStyle;
	rotate?: boolean;
	border?: boolean;
	nowMs?: number;
}

export const RADAR_RANGES = [ 0, 150, 350, 800, 1600 ] as const;

const DIRS = [ 'С', 'СВ', 'В', 'ЮВ', 'Ю', 'ЮЗ', 'З', 'СЗ' ] as const;
const AREA_ORDER: Record<string, number> = {
	grass: 0,
	wood: 1,
	pitch: 2,
	tartan: 3,
	playground: 4,
	parking: 5,
	water: 6,
};
const AREA_FILL: Record<string, string> = {
	grass: '#1e3528',
	wood: '#1b3d2b',
	pitch: '#22452f',
	tartan: '#462b2c',
	playground: '#3c342b',
	parking: '#242936',
	water: '#1b3f5b',
};

const clamp = ( v: number, lo: number, hi: number ) => ( v < lo ? lo : v > hi ? hi : v );
const lerp = ( a: number, b: number, t: number ) => a + ( b - a ) * t;

export function worldToAtlas( x: number, z: number, bounds: MapBounds, size: number ): [ number, number ] {

	const s = bounds.size || 1;
	return [ ( ( x - bounds.minX ) / s ) * size, ( ( z - bounds.minZ ) / s ) * size ];

}

export function atlasToWorld( px: number, py: number, bounds: MapBounds, size: number ): [ number, number ] {

	const s = size || 1;
	return [ bounds.minX + ( px / s ) * bounds.size, bounds.minZ + ( py / s ) * bounds.size ];

}

export function worldToView( x: number, z: number, view: MapView, w: number, h: number ): [ number, number ] {

	const mpp = view.metersPerPx || 1;
	return [ w * 0.5 + ( x - view.cx ) / mpp, h * 0.5 + ( z - view.cz ) / mpp ];

}

export function viewToWorld( px: number, py: number, view: MapView, w: number, h: number ): [ number, number ] {

	return [ view.cx + ( px - w * 0.5 ) * view.metersPerPx, view.cz + ( py - h * 0.5 ) * view.metersPerPx ];

}

// Курс по часовой стрелке от Севера (-Z), радианы в [0, 2π)
export function compassHeading( fwdX: number, fwdZ: number ): number {

	let a = Math.atan2( fwdX, - fwdZ );
	if ( a < 0 ) a += Math.PI * 2;
	return a;

}

export function compassText( headingRad: number ): string {

	const norm = ( ( headingRad * 180 / Math.PI ) % 360 + 360 ) % 360;
	const deg = Math.round( norm ) % 360;
	const idx = Math.round( deg / 45 ) % 8;
	return `${DIRS[ idx ]} ${deg}°`;

}

export function formatDistance( meters: number ): string {

	const m = Math.max( 0, meters );
	if ( Math.round( m ) < 1000 ) return `${Math.round( m )} м`;
	return `${( m / 1000 ).toFixed( m >= 10000 ? 0 : 1 )} км`;

}

export function radarRangeFor( speedMps: number, altM: number, manualRange?: number | null ): number {

	if ( manualRange && manualRange > 0 ) return manualRange;
	const s = Math.max( 0, speedMps );
	const a = Math.max( 0, altM );
	const u = Math.max( clamp( ( s - 5 ) / 55, 0, 1 ), clamp( ( a - 20 ) / 220, 0, 1 ) );
	if ( u <= 0.5 ) return Math.round( lerp( 180, 400, u / 0.5 ) );
	return Math.round( lerp( 400, 900, ( u - 0.5 ) / 0.5 ) );

}

const BUILDING_BUCKETS = 6;
const VECTOR_BLD_LIMIT = 8000;
const VECTOR_AREA_LIMIT = 4000;
const VECTOR_ROAD_LIMIT = 8000;

function buildingBucket( height: number ): number {

	const t = clamp( ( height - 4 ) / 220, 0, 1 );
	return Math.round( Math.sqrt( t ) * ( BUILDING_BUCKETS - 1 ) );

}

const BUILDING_FILLS: string[] = Array.from( { length: BUILDING_BUCKETS }, ( _, idx ) => {

	const t = idx / ( BUILDING_BUCKETS - 1 );
	let r: number, g: number, b: number;
	if ( t < 0.45 ) {

		const k = t / 0.45;
		r = Math.round( lerp( 56, 86, k ) );
		g = Math.round( lerp( 63, 96, k ) );
		b = Math.round( lerp( 84, 125, k ) );

	} else {

		const k = ( t - 0.45 ) / 0.55;
		r = Math.round( lerp( 86, 156, k ) );
		g = Math.round( lerp( 96, 146, k ) );
		b = Math.round( lerp( 125, 162, k ) );

	}

	return `rgb(${r},${g},${b})`;

} );

export interface BuildingLabel {
	x: number;
	z: number;
	name: string;
	height: number;
}

interface IndexedArea {
	type: string;
	order: number;
	fill: string;
	outer: number[];
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
}

interface IndexedRoad {
	points: number[];
	width: number;
	kind: number;
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
}

interface IndexedBuilding {
	outer: [ number, number ][];
	height: number;
	fillIdx: number;
	minX: number;
	maxX: number;
	minZ: number;
	maxZ: number;
}

interface SpatialGrid<T> {
	items: T[];
	cells: number[][];
	seen: Int32Array;
	epoch: number;
}

const GRID_N = 48;

function makeCanvas( size: number ): HTMLCanvasElement | null {

	if ( typeof document === 'undefined' ) return null;
	const c = document.createElement( 'canvas' );
	c.width = c.height = size;
	return c;

}

function buildGrid<T extends { minX: number; maxX: number; minZ: number; maxZ: number }>(
	items: T[],
	bounds: MapBounds,
): SpatialGrid<T> {

	const cells: number[][] = Array.from( { length: GRID_N * GRID_N }, () => [] );
	const inv = GRID_N / ( bounds.size || 1 );
	for ( let idx = 0; idx < items.length; idx ++ ) {

		const it = items[ idx ];
		const c0 = clamp( Math.floor( ( it.minX - bounds.minX ) * inv ), 0, GRID_N - 1 );
		const c1 = clamp( Math.floor( ( it.maxX - bounds.minX ) * inv ), 0, GRID_N - 1 );
		const r0 = clamp( Math.floor( ( it.minZ - bounds.minZ ) * inv ), 0, GRID_N - 1 );
		const r1 = clamp( Math.floor( ( it.maxZ - bounds.minZ ) * inv ), 0, GRID_N - 1 );
		for ( let r = r0; r <= r1; r ++ ) {

			const row = r * GRID_N;
			for ( let c = c0; c <= c1; c ++ ) cells[ row + c ].push( idx );

		}

	}

	return { items, cells, seen: new Int32Array( items.length ), epoch: 0 };

}

function queryGrid<T extends { minX: number; maxX: number; minZ: number; maxZ: number }>(
	grid: SpatialGrid<T>,
	bounds: MapBounds,
	minX: number,
	maxX: number,
	minZ: number,
	maxZ: number,
	limit: number,
	accept: ( item: T ) => boolean,
	emit: ( item: T ) => void,
): boolean {

	if ( ! grid.items.length ) return true;
	const inv = GRID_N / ( bounds.size || 1 );
	const c0 = clamp( Math.floor( ( minX - bounds.minX ) * inv ), 0, GRID_N - 1 );
	const c1 = clamp( Math.floor( ( maxX - bounds.minX ) * inv ), 0, GRID_N - 1 );
	const r0 = clamp( Math.floor( ( minZ - bounds.minZ ) * inv ), 0, GRID_N - 1 );
	const r1 = clamp( Math.floor( ( maxZ - bounds.minZ ) * inv ), 0, GRID_N - 1 );

	grid.epoch ++;
	if ( grid.epoch >= 0x7ffffff0 ) {

		grid.seen.fill( 0 );
		grid.epoch = 1;

	}

	const ep = grid.epoch;
	let count = 0;
	for ( let r = r0; r <= r1; r ++ ) {

		const row = r * GRID_N;
		for ( let c = c0; c <= c1; c ++ ) {

			const bucket = grid.cells[ row + c ];
			for ( let k = 0; k < bucket.length; k ++ ) {

				const idx = bucket[ k ];
				if ( grid.seen[ idx ] === ep ) continue;
				grid.seen[ idx ] = ep;
				const it = grid.items[ idx ];
				if ( it.maxX < minX || it.minX > maxX || it.maxZ < minZ || it.minZ > maxZ ) continue;
				if ( ! accept( it ) ) continue;
				count ++;
				if ( count > limit ) return false;
				emit( it );

			}

		}

	}

	return true;

}

export class MapAtlas {

	readonly data: WorldMapData;
	readonly size: number;
	readonly schemeCanvas: HTMLCanvasElement | null;
	private satCanvas: HTMLCanvasElement | null;
	satVersion: number;
	readonly labels: BuildingLabel[];
	private areaGrid: SpatialGrid<IndexedArea>;
	private roadGrid: SpatialGrid<IndexedRoad>;
	private bldGrid: SpatialGrid<IndexedBuilding>;
	private bldScratch: IndexedBuilding[][];
	private areaScratch: IndexedArea[][];
	private roadScratch: IndexedRoad[][];
	private roadWidthScratch: Map<number, IndexedRoad[]>;

	constructor( data: WorldMapData, size = 2048 ) {

		this.data = data;
		this.size = size;
		this.satCanvas = null;
		this.satVersion = 0;
		this.bldScratch = Array.from( { length: BUILDING_BUCKETS }, () => [] );
		this.areaScratch = Array.from( { length: 7 }, () => [] );
		this.roadScratch = [ [], [], [] ];
		this.roadWidthScratch = new Map();

		const bounds = data.bounds;
		const labels: BuildingLabel[] = [];
		const indexedBlds: IndexedBuilding[] = [];
		const sortedBlds = [ ...data.buildings ].sort( ( a, b ) => a.height - b.height );
		for ( const b of sortedBlds ) {

			if ( b.outer.length < 3 ) continue;
			let minX = Infinity, maxX = - Infinity, minZ = Infinity, maxZ = - Infinity;
			let sx = 0, sz = 0;
			for ( const [ x, z ] of b.outer ) {

				if ( x < minX ) minX = x;
				if ( x > maxX ) maxX = x;
				if ( z < minZ ) minZ = z;
				if ( z > maxZ ) maxZ = z;
				sx += x;
				sz += z;

			}

			indexedBlds.push( { outer: b.outer, height: b.height, fillIdx: buildingBucket( b.height ), minX, maxX, minZ, maxZ } );
			if ( b.name ) labels.push( { x: sx / b.outer.length, z: sz / b.outer.length, name: b.name, height: b.height } );

		}

		labels.sort( ( a, b ) => b.height - a.height );
		this.labels = labels;

		const indexedAreas: IndexedArea[] = [];
		if ( data.areas?.length ) {

			const sortedAreas = [ ...data.areas ].sort( ( a, b ) => ( AREA_ORDER[ a.type ] ?? 0 ) - ( AREA_ORDER[ b.type ] ?? 0 ) );
			for ( const a of sortedAreas ) {

				const pts = a.outer;
				if ( pts.length < 6 ) continue;
				let minX = Infinity, maxX = - Infinity, minZ = Infinity, maxZ = - Infinity;
				for ( let i = 0; i + 1 < pts.length; i += 2 ) {

					const x = pts[ i ], z = pts[ i + 1 ];
					if ( x < minX ) minX = x;
					if ( x > maxX ) maxX = x;
					if ( z < minZ ) minZ = z;
					if ( z > maxZ ) maxZ = z;

				}

				const order = clamp( AREA_ORDER[ a.type ] ?? 0, 0, 6 );
				indexedAreas.push( {
					type: a.type,
					order,
					fill: AREA_FILL[ a.type ] ?? '#1e3326',
					outer: pts,
					minX,
					maxX,
					minZ,
					maxZ,
				} );

			}

		}

		const indexedRoads: IndexedRoad[] = [];
		if ( data.roads?.length ) {

			const sortedRoads = [ ...data.roads ].sort( ( a, b ) => b.kind - a.kind );
			for ( const r of sortedRoads ) {

				const pts = r.points;
				if ( pts.length < 4 ) continue;
				let minX = Infinity, maxX = - Infinity, minZ = Infinity, maxZ = - Infinity;
				const pad = Math.max( 4, r.width );
				for ( let i = 0; i + 1 < pts.length; i += 2 ) {

					const x = pts[ i ], z = pts[ i + 1 ];
					if ( x < minX ) minX = x;
					if ( x > maxX ) maxX = x;
					if ( z < minZ ) minZ = z;
					if ( z > maxZ ) maxZ = z;

				}

				indexedRoads.push( {
					points: pts,
					width: r.width,
					kind: r.kind,
					minX: minX - pad,
					maxX: maxX + pad,
					minZ: minZ - pad,
					maxZ: maxZ + pad,
				} );

			}

		}

		this.areaGrid = buildGrid( indexedAreas, bounds );
		this.roadGrid = buildGrid( indexedRoads, bounds );
		this.bldGrid = buildGrid( indexedBlds, bounds );

		this.schemeCanvas = makeCanvas( size );
		if ( this.schemeCanvas ) this.bakeScheme( this.schemeCanvas );

		data.onSatelliteReady?.( () => this.bakeSatellite() );
		if ( data.getSatelliteCanvas?.() ) this.bakeSatellite();

	}

	hasSatellite(): boolean {

		return !! ( this.satCanvas || this.data.getSatelliteCanvas?.() );

	}

	getCanvas( style: MapStyle ): HTMLCanvasElement | null {

		if ( style === 'satellite' ) {

			if ( ! this.satCanvas && this.data.getSatelliteCanvas?.() ) this.bakeSatellite();
			if ( this.satCanvas ) return this.satCanvas;

		}

		return this.schemeCanvas;

	}

	private clearVectorScratch() {

		for ( let i = 0; i < this.bldScratch.length; i ++ ) this.bldScratch[ i ].length = 0;
		for ( let i = 0; i < this.areaScratch.length; i ++ ) this.areaScratch[ i ].length = 0;
		for ( let i = 0; i < this.roadScratch.length; i ++ ) this.roadScratch[ i ].length = 0;

	}

	// Чёткая векторная отрисовка видимой области (когда зум подробнее растрового атласа).
	// ctx уже перенесён в центр (cx, cz) (и при необходимости повёрнут для радара).
	drawVectorRegion(
		ctx: CanvasRenderingContext2D,
		cx: number,
		cz: number,
		pxPerM: number,
		halfW: number,
		halfH: number,
		satOverlay: boolean,
		beforeDraw?: () => void,
	): boolean {

		const bounds = this.data.bounds;
		const minX = cx - halfW;
		const maxX = cx + halfW;
		const minZ = cz - halfH;
		const maxZ = cz + halfH;

		this.clearVectorScratch();

		if ( ! satOverlay ) {

			const bldOk = queryGrid(
				this.bldGrid,
				bounds,
				minX,
				maxX,
				minZ,
				maxZ,
				VECTOR_BLD_LIMIT,
				( b ) => Math.max( b.maxX - b.minX, b.maxZ - b.minZ ) * pxPerM >= 1.5,
				( b ) => this.bldScratch[ b.fillIdx ].push( b ),
			);
			if ( ! bldOk ) {

				this.clearVectorScratch();
				return false;

			}

		}

		const areaOk = queryGrid(
			this.areaGrid,
			bounds,
			minX,
			maxX,
			minZ,
			maxZ,
			VECTOR_AREA_LIMIT,
			( a ) => ( ! satOverlay || a.type === 'water' )
				&& ( ( a.maxX - a.minX ) * pxPerM >= 1.5 || ( a.maxZ - a.minZ ) * pxPerM >= 1.5 ),
			( a ) => this.areaScratch[ a.order ].push( a ),
		);
		if ( ! areaOk ) {

			this.clearVectorScratch();
			return false;

		}

		const hideMinorRoads = satOverlay || pxPerM < 0.45;
		const roadOk = queryGrid(
			this.roadGrid,
			bounds,
			minX,
			maxX,
			minZ,
			maxZ,
			VECTOR_ROAD_LIMIT,
			( r ) => ! ( hideMinorRoads && r.kind > 1 ),
			( r ) => this.roadScratch[ r.kind <= 0 ? 0 : r.kind === 1 ? 1 : 2 ].push( r ),
		);
		if ( ! roadOk ) {

			this.clearVectorScratch();
			return false;

		}

		beforeDraw?.();

		// Фон в границах карты
		if ( ! satOverlay ) {

			ctx.fillStyle = '#151822';
			ctx.fillRect(
				( bounds.minX - cx ) * pxPerM,
				( bounds.minZ - cz ) * pxPerM,
				bounds.size * pxPerM,
				bounds.size * pxPerM,
			);

			if ( this.data.grid ) this.drawGridCityVector( ctx, this.data.grid, cx, cz, pxPerM );

		}

		// Полигоны (парки, вода, площадки), батчинг по слою/цвету
		for ( let order = 0; order < this.areaScratch.length; order ++ ) {

			const list = this.areaScratch[ order ];
			if ( ! list.length ) continue;

			if ( order === 6 ) {

				// Вода рисуется поверх остальных полигонов единой заливкой и общей обводкой
				ctx.beginPath();
				for ( let i = 0; i < list.length; i ++ ) {

					const pts = list[ i ].outer;
					for ( let j = 0; j + 1 < pts.length; j += 2 ) {

						const px = ( pts[ j ] - cx ) * pxPerM;
						const py = ( pts[ j + 1 ] - cz ) * pxPerM;
						if ( j === 0 ) ctx.moveTo( px, py );
						else ctx.lineTo( px, py );

					}

					ctx.closePath();

				}

				ctx.fillStyle = satOverlay ? 'rgba(29, 66, 98, 0.35)' : AREA_FILL.water;
				ctx.fill();
				ctx.strokeStyle = satOverlay ? 'rgba(120, 185, 240, 0.45)' : '#2b5d82';
				ctx.lineWidth = Math.max( 1, Math.min( 2.5, pxPerM * 1.2 ) );
				ctx.stroke();
				continue;

			}

			// Для остальных типов (в т.ч. если в bucket 0 попали разные неизвестные типы) объединяем подряд идущие по цвету
			let batchFill = list[ 0 ].fill;
			ctx.beginPath();
			for ( let i = 0; i < list.length; i ++ ) {

				const a = list[ i ];
				if ( a.fill !== batchFill ) {

					ctx.fillStyle = batchFill;
					ctx.fill();
					batchFill = a.fill;
					ctx.beginPath();

				}

				const pts = a.outer;
				for ( let j = 0; j + 1 < pts.length; j += 2 ) {

					const px = ( pts[ j ] - cx ) * pxPerM;
					const py = ( pts[ j + 1 ] - cz ) * pxPerM;
					if ( j === 0 ) ctx.moveTo( px, py );
					else ctx.lineTo( px, py );

				}

				ctx.closePath();

			}

			ctx.fillStyle = batchFill;
			ctx.fill();

		}

		// Дороги: от второстепенных (kind = 2) к главным (kind = 0), батчинг по (стиль, квантованная толщина 0.5 px)
		ctx.lineCap = pxPerM < 0.55 ? 'butt' : 'round';
		ctx.lineJoin = pxPerM < 0.55 ? 'bevel' : 'round';
		for ( let k = 2; k >= 0; k -- ) {

			const list = this.roadScratch[ k ];
			if ( ! list.length ) continue;

			ctx.strokeStyle = satOverlay
				? ( k === 0 ? 'rgba(255, 255, 255, 0.24)' : 'rgba(255, 255, 255, 0.14)' )
				: ( k === 0 ? '#454f68' : k === 1 ? '#363f54' : '#282f40' );
			const minW = satOverlay ? ( k === 0 ? 1.8 : 1.1 ) : ( k === 0 ? 2.2 : k === 1 ? 1.4 : 0.9 );
			const wScale = satOverlay ? pxPerM * 0.85 : pxPerM;

			const groups = this.roadWidthScratch;
			for ( let i = 0; i < list.length; i ++ ) {

				const r = list[ i ];
				const rawW = Math.max( minW, r.width * wScale );
				const qIdx = Math.max( 1, Math.round( rawW * 2 ) );
				let grp = groups.get( qIdx );
				if ( ! grp ) {

					grp = [];
					groups.set( qIdx, grp );

				}

				grp.push( r );

			}

			for ( const [ qIdx, grp ] of groups ) {

				if ( ! grp.length ) continue;
				ctx.lineWidth = qIdx * 0.5;
				ctx.beginPath();
				for ( let i = 0; i < grp.length; i ++ ) {

					const pts = grp[ i ].points;
					for ( let j = 0; j + 1 < pts.length; j += 2 ) {

						const px = ( pts[ j ] - cx ) * pxPerM;
						const py = ( pts[ j + 1 ] - cz ) * pxPerM;
						if ( j === 0 ) ctx.moveTo( px, py );
						else ctx.lineTo( px, py );

					}

				}

				ctx.stroke();
				grp.length = 0;

			}

		}

		// Здания: заливка по высотным бакетам (4–6 вызовов), общая обводка только при приближении
		if ( ! satOverlay ) {

			for ( let bi = 0; bi < BUILDING_BUCKETS; bi ++ ) {

				const list = this.bldScratch[ bi ];
				if ( ! list.length ) continue;
				ctx.beginPath();
				for ( let i = 0; i < list.length; i ++ ) {

					const b = list[ i ];
					const wPx = ( b.maxX - b.minX ) * pxPerM;
					const hPx = ( b.maxZ - b.minZ ) * pxPerM;
					if ( wPx < 3.5 && hPx < 3.5 ) {

						ctx.rect( ( b.minX - cx ) * pxPerM, ( b.minZ - cz ) * pxPerM, wPx, hPx );

					} else {

						const o = b.outer;
						for ( let j = 0; j < o.length; j ++ ) {

							const px = ( o[ j ][ 0 ] - cx ) * pxPerM;
							const py = ( o[ j ][ 1 ] - cz ) * pxPerM;
							if ( j === 0 ) ctx.moveTo( px, py );
							else ctx.lineTo( px, py );

						}

						ctx.closePath();

					}

				}

				ctx.fillStyle = BUILDING_FILLS[ bi ];
				ctx.fill();

			}

			if ( pxPerM >= 0.45 ) {

				ctx.strokeStyle = '#12151e';
				ctx.lineWidth = clamp( pxPerM * 0.9, 0.85, 2 );
				ctx.lineJoin = pxPerM < 0.55 ? 'bevel' : 'round';
				ctx.beginPath();
				let hasStroke = false;
				for ( let bi = 0; bi < BUILDING_BUCKETS; bi ++ ) {

					const list = this.bldScratch[ bi ];
					for ( let i = 0; i < list.length; i ++ ) {

						const b = list[ i ];
						const wPx = ( b.maxX - b.minX ) * pxPerM;
						const hPx = ( b.maxZ - b.minZ ) * pxPerM;
						if ( wPx < 3.5 && hPx < 3.5 ) continue;
						const o = b.outer;
						for ( let j = 0; j < o.length; j ++ ) {

							const px = ( o[ j ][ 0 ] - cx ) * pxPerM;
							const py = ( o[ j ][ 1 ] - cz ) * pxPerM;
							if ( j === 0 ) ctx.moveTo( px, py );
							else ctx.lineTo( px, py );

						}

						ctx.closePath();
						hasStroke = true;

					}

				}

				if ( hasStroke ) ctx.stroke();

			}

		}

		this.clearVectorScratch();
		return true;

	}

	private drawGridCityVector( ctx: CanvasRenderingContext2D, grid: { period: number; street: number; half: number }, cx: number, cz: number, pxPerM: number ) {

		const { period, street, half } = grid;
		const minC = - half * period;
		const maxC = half * period;
		const x0 = ( minC - street * 0.5 - cx ) * pxPerM;
		const z0 = ( minC - street * 0.5 - cz ) * pxPerM;
		const span = ( maxC - minC + street ) * pxPerM;
		ctx.fillStyle = '#1b202d';
		ctx.fillRect( x0, z0, span, span );

		const streetPx = Math.max( 1.5, street * pxPerM );
		ctx.strokeStyle = '#2d3446';
		ctx.lineWidth = streetPx;
		ctx.lineCap = 'butt';
		ctx.beginPath();
		for ( let i = - half; i <= half; i ++ ) {

			const c = i * period;
			const vx = ( c - cx ) * pxPerM;
			ctx.moveTo( vx, z0 );
			ctx.lineTo( vx, z0 + span );
			const hz = ( c - cz ) * pxPerM;
			ctx.moveTo( x0, hz );
			ctx.lineTo( x0 + span, hz );

		}

		ctx.stroke();
		ctx.strokeStyle = 'rgba(140, 150, 175, 0.14)';
		ctx.lineWidth = Math.max( 0.7, streetPx * 0.08 );
		ctx.stroke();

	}

	private bakeScheme( canvas: HTMLCanvasElement ) {

		const ctx = canvas.getContext( '2d' );
		if ( ! ctx ) return;
		const S = this.size;
		const bounds = this.data.bounds;

		ctx.fillStyle = '#151822';
		ctx.fillRect( 0, 0, S, S );

		if ( this.data.grid ) this.drawGridCity( ctx, this.data.grid, bounds, S );
		this.drawAreas( ctx, bounds, S, false );
		this.drawRoads( ctx, bounds, S, false );
		this.drawBuildings( ctx, bounds, S );

	}

	private bakeSatellite() {

		const img = this.data.getSatelliteCanvas?.();
		if ( ! img ) return;
		const canvas = this.satCanvas ?? makeCanvas( this.size );
		if ( ! canvas ) return;
		const ctx = canvas.getContext( '2d' );
		if ( ! ctx ) return;

		const S = this.size;
		ctx.clearRect( 0, 0, S, S );
		ctx.drawImage( img, 0, 0, S, S );
		// Лёгкая тёмная вуаль, чтобы маркеры и контуры оставались читаемыми
		ctx.fillStyle = 'rgba(13, 15, 22, 0.28)';
		ctx.fillRect( 0, 0, S, S );
		this.drawAreas( ctx, this.data.bounds, S, true );
		this.drawRoads( ctx, this.data.bounds, S, true );
		this.satCanvas = canvas;
		this.satVersion ++;

	}

	private drawGridCity( ctx: CanvasRenderingContext2D, grid: { period: number; street: number; half: number }, bounds: MapBounds, S: number ) {

		const { period, street, half } = grid;
		const minC = - half * period;
		const maxC = half * period;
		const [ x0, z0 ] = worldToAtlas( minC - street * 0.5, minC - street * 0.5, bounds, S );
		const [ x1, z1 ] = worldToAtlas( maxC + street * 0.5, maxC + street * 0.5, bounds, S );
		ctx.fillStyle = '#1b202d';
		ctx.fillRect( x0, z0, x1 - x0, z1 - z0 );

		const streetPx = Math.max( 1.5, ( street / bounds.size ) * S );
		ctx.strokeStyle = '#2d3446';
		ctx.lineWidth = streetPx;
		ctx.lineCap = 'butt';
		ctx.beginPath();
		for ( let i = - half; i <= half; i ++ ) {

			const c = i * period;
			const [ ax, az ] = worldToAtlas( c, minC - street * 0.5, bounds, S );
			const [ bx, bz ] = worldToAtlas( c, maxC + street * 0.5, bounds, S );
			ctx.moveTo( ax, az );
			ctx.lineTo( bx, bz );

			const [ cx0, cz0 ] = worldToAtlas( minC - street * 0.5, c, bounds, S );
			const [ cx1, cz1 ] = worldToAtlas( maxC + street * 0.5, c, bounds, S );
			ctx.moveTo( cx0, cz0 );
			ctx.lineTo( cx1, cz1 );

		}

		ctx.stroke();

		// Тонкая разметка по центру улиц
		ctx.strokeStyle = 'rgba(140, 150, 175, 0.14)';
		ctx.lineWidth = Math.max( 0.7, streetPx * 0.08 );
		ctx.stroke();

	}

	private drawAreas( ctx: CanvasRenderingContext2D, bounds: MapBounds, S: number, satOverlay: boolean ) {

		const areas = this.data.areas;
		if ( ! areas?.length ) return;
		const sorted = [ ...areas ].sort( ( a, b ) => ( AREA_ORDER[ a.type ] ?? 0 ) - ( AREA_ORDER[ b.type ] ?? 0 ) );
		for ( const a of sorted ) {

			if ( satOverlay && a.type !== 'water' ) continue;
			const pts = a.outer;
			if ( pts.length < 6 ) continue;
			ctx.beginPath();
			for ( let i = 0; i + 1 < pts.length; i += 2 ) {

				const [ px, py ] = worldToAtlas( pts[ i ], pts[ i + 1 ], bounds, S );
				if ( i === 0 ) ctx.moveTo( px, py );
				else ctx.lineTo( px, py );

			}

			ctx.closePath();
			ctx.fillStyle = satOverlay ? 'rgba(29, 66, 98, 0.35)' : ( AREA_FILL[ a.type ] ?? '#1e3326' );
			ctx.fill();
			if ( a.type === 'water' ) {

				ctx.strokeStyle = satOverlay ? 'rgba(120, 185, 240, 0.45)' : '#2b5d82';
				ctx.lineWidth = Math.max( 1, S / 1536 );
				ctx.stroke();

			}

		}

	}

	private drawRoads( ctx: CanvasRenderingContext2D, bounds: MapBounds, S: number, satOverlay: boolean ) {

		const roads = this.data.roads;
		if ( ! roads?.length ) return;
		const sorted = [ ...roads ].sort( ( a, b ) => b.kind - a.kind );
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		for ( const r of sorted ) {

			const pts = r.points;
			if ( pts.length < 4 ) continue;
			if ( satOverlay && r.kind > 1 ) continue;
			const wPx = ( r.width / bounds.size ) * S;
			ctx.beginPath();
			for ( let i = 0; i + 1 < pts.length; i += 2 ) {

				const [ px, py ] = worldToAtlas( pts[ i ], pts[ i + 1 ], bounds, S );
				if ( i === 0 ) ctx.moveTo( px, py );
				else ctx.lineTo( px, py );

			}

			if ( satOverlay ) {

				ctx.strokeStyle = r.kind === 0 ? 'rgba(255, 255, 255, 0.24)' : 'rgba(255, 255, 255, 0.14)';
				ctx.lineWidth = Math.max( r.kind === 0 ? 1.8 : 1.1, wPx * 0.85 );

			} else {

				ctx.strokeStyle = r.kind === 0 ? '#454f68' : r.kind === 1 ? '#363f54' : '#282f40';
				ctx.lineWidth = Math.max( r.kind === 0 ? 2.2 : r.kind === 1 ? 1.4 : 0.9, wPx );

			}

			ctx.stroke();

		}

	}

	private drawBuildings( ctx: CanvasRenderingContext2D, bounds: MapBounds, S: number ) {

		const blds = this.data.buildings;
		if ( ! blds.length ) return;
		const sorted = [ ...blds ].sort( ( a, b ) => a.height - b.height );
		const outlineW = Math.max( 0.75, 1.1 * ( S / 1536 ) );

		// Батчим заливку по высотным бакетам
		let curIdx = - 1;
		for ( const b of sorted ) {

			if ( b.outer.length < 3 ) continue;
			const idx = buildingBucket( b.height );
			if ( idx !== curIdx ) {

				if ( curIdx >= 0 ) {

					ctx.fillStyle = BUILDING_FILLS[ curIdx ];
					ctx.fill();

				}

				curIdx = idx;
				ctx.beginPath();

			}

			for ( let i = 0; i < b.outer.length; i ++ ) {

				const [ px, py ] = worldToAtlas( b.outer[ i ][ 0 ], b.outer[ i ][ 1 ], bounds, S );
				if ( i === 0 ) ctx.moveTo( px, py );
				else ctx.lineTo( px, py );

			}

			ctx.closePath();

		}

		if ( curIdx >= 0 ) {

			ctx.fillStyle = BUILDING_FILLS[ curIdx ];
			ctx.fill();

		}

		ctx.strokeStyle = '#12151e';
		ctx.lineWidth = outlineW;
		ctx.lineJoin = 'round';
		ctx.beginPath();
		let hasStroke = false;
		for ( const b of sorted ) {

			if ( b.outer.length < 3 ) continue;
			for ( let i = 0; i < b.outer.length; i ++ ) {

				const [ px, py ] = worldToAtlas( b.outer[ i ][ 0 ], b.outer[ i ][ 1 ], bounds, S );
				if ( i === 0 ) ctx.moveTo( px, py );
				else ctx.lineTo( px, py );

			}

			ctx.closePath();
			hasStroke = true;

		}

		if ( hasStroke ) ctx.stroke();

	}

}

function drawAtlasCrop(
	ctx: CanvasRenderingContext2D,
	atlas: MapAtlas,
	atlasCanvas: HTMLCanvasElement,
	cx: number,
	cz: number,
	pxPerM: number,
	halfSpanM: number,
) {

	const bounds = atlas.data.bounds;
	const S = atlasCanvas.width || atlas.size;
	const [ ax, ay ] = worldToAtlas( cx, cz, bounds, S );
	const padAtlas = ( halfSpanM / ( bounds.size || 1 ) ) * S;
	const sx = Math.max( 0, Math.floor( ax - padAtlas ) );
	const sy = Math.max( 0, Math.floor( ay - padAtlas ) );
	const sx1 = Math.min( S, Math.ceil( ax + padAtlas ) );
	const sy1 = Math.min( S, Math.ceil( ay + padAtlas ) );
	const sw = sx1 - sx;
	const sh = sy1 - sy;
	if ( sw <= 0 || sh <= 0 ) return;

	const [ wx0, wz0 ] = atlasToWorld( sx, sy, bounds, S );
	const [ wx1, wz1 ] = atlasToWorld( sx1, sy1, bounds, S );
	ctx.drawImage(
		atlasCanvas,
		sx, sy, sw, sh,
		( wx0 - cx ) * pxPerM,
		( wz0 - cz ) * pxPerM,
		( wx1 - wx0 ) * pxPerM,
		( wz1 - wz0 ) * pxPerM,
	);

}

// Отрисовка подложки карты: при приближении рисует чёткий вектор поверх/вместо растрового атласа,
// а для спутника использует исходный полноразмерный снимок + чёткий вектор дорог/воды.
function drawMapBase(
	ctx: CanvasRenderingContext2D,
	atlas: MapAtlas,
	style: MapStyle,
	cx: number,
	cz: number,
	pxPerM: number,
	halfW: number,
	halfH = halfW,
) {

	const atlasMpp = ( atlas.data.bounds.size || 1 ) / atlas.size;
	const viewMpp = 1 / ( pxPerM || 1 );
	const needVector = viewMpp < atlasMpp * 0.9;
	const halfSpanM = Math.max( halfW, halfH );

	if ( style === 'satellite' && atlas.hasSatellite() ) {

		const rawSat = atlas.data.getSatelliteCanvas?.();
		if ( rawSat && needVector ) {

			if ( atlas.drawVectorRegion( ctx, cx, cz, pxPerM, halfW, halfH, true, () => {

				drawAtlasCrop( ctx, atlas, rawSat, cx, cz, pxPerM, halfSpanM );
				const b = atlas.data.bounds;
				ctx.fillStyle = 'rgba(13, 15, 22, 0.28)';
				ctx.fillRect( ( b.minX - cx ) * pxPerM, ( b.minZ - cz ) * pxPerM, b.size * pxPerM, b.size * pxPerM );

			} ) ) return;

		}

		const satCanvas = atlas.getCanvas( 'satellite' );
		if ( satCanvas ) {

			drawAtlasCrop( ctx, atlas, satCanvas, cx, cz, pxPerM, halfSpanM );
			return;

		}

	}

	if ( needVector && atlas.drawVectorRegion( ctx, cx, cz, pxPerM, halfW, halfH, false ) ) return;

	const atlasCanvas = atlas.getCanvas( 'scheme' );
	if ( atlasCanvas ) drawAtlasCrop( ctx, atlas, atlasCanvas, cx, cz, pxPerM, halfSpanM );

}

function truncateLabel( ctx: CanvasRenderingContext2D, text: string, maxW: number ): string {

	if ( ctx.measureText( text ).width <= maxW ) return text;
	let lo = 1, hi = text.length;
	while ( lo < hi ) {

		const mid = ( lo + hi + 1 ) >> 1;
		if ( ctx.measureText( text.slice( 0, mid ) + '…' ).width <= maxW ) lo = mid;
		else hi = mid - 1;

	}

	return text.slice( 0, lo ).trimEnd() + '…';

}

function drawPlayerArrow( ctx: CanvasRenderingContext2D, x: number, y: number, angleRad: number, scale: number, primary: string ) {

	ctx.save();
	ctx.translate( x, y );
	ctx.rotate( angleRad );

	// Мягкий конус обзора
	const coneLen = 44 * scale;
	const grad = ctx.createRadialGradient( 0, 0, 2 * scale, 0, 0, coneLen );
	grad.addColorStop( 0, alpha( primary, 0.34 ) );
	grad.addColorStop( 1, alpha( primary, 0 ) );
	ctx.fillStyle = grad;
	ctx.beginPath();
	ctx.moveTo( 0, 0 );
	ctx.arc( 0, 0, coneLen, - Math.PI / 2 - 0.56, - Math.PI / 2 + 0.56 );
	ctx.closePath();
	ctx.fill();

	// Шеврон игрока
	ctx.beginPath();
	ctx.moveTo( 0, - 11 * scale );
	ctx.lineTo( 8.5 * scale, 8 * scale );
	ctx.lineTo( 0, 4 * scale );
	ctx.lineTo( - 8.5 * scale, 8 * scale );
	ctx.closePath();
	ctx.fillStyle = primary;
	ctx.fill();
	ctx.strokeStyle = '#11131a';
	ctx.lineWidth = Math.max( 1.5, 2.2 * scale );
	ctx.stroke();

	ctx.restore();

}

function drawVehicleIcon( ctx: CanvasRenderingContext2D, x: number, y: number, yaw: number, seated: boolean, scale: number, primary: string ) {

	ctx.save();
	ctx.translate( x, y );
	ctx.rotate( - yaw );
	ctx.beginPath();
	ctx.moveTo( 0, - 7.5 * scale );
	ctx.lineTo( 5.5 * scale, 6 * scale );
	ctx.lineTo( 0, 3.2 * scale );
	ctx.lineTo( - 5.5 * scale, 6 * scale );
	ctx.closePath();
	ctx.fillStyle = seated ? primary : '#e1e2ec';
	ctx.fill();
	ctx.strokeStyle = '#11131a';
	ctx.lineWidth = Math.max( 1.2, 1.8 * scale );
	ctx.stroke();
	ctx.restore();

}

function drawWaypointPin( ctx: CanvasRenderingContext2D, x: number, y: number, scale: number, pulse: number, primary: string ) {

	// Пульсирующее кольцо
	const ringR = ( 10 + pulse * 8 ) * scale;
	ctx.save();
	ctx.beginPath();
	ctx.arc( x, y, ringR, 0, Math.PI * 2 );
	ctx.strokeStyle = alpha( primary, 0.7 - pulse * 0.5 );
	ctx.lineWidth = Math.max( 1.5, 2.2 * scale );
	ctx.stroke();

	// Метка-ромб / булавка
	ctx.translate( x, y );
	ctx.beginPath();
	ctx.arc( 0, - 7 * scale, 6.5 * scale, Math.PI, 0 );
	ctx.lineTo( 0, 4 * scale );
	ctx.closePath();
	ctx.fillStyle = primary;
	ctx.fill();
	ctx.strokeStyle = '#11131a';
	ctx.lineWidth = Math.max( 1.5, 2 * scale );
	ctx.stroke();

	ctx.beginPath();
	ctx.arc( 0, - 7 * scale, 2.4 * scale, 0, Math.PI * 2 );
	ctx.fillStyle = '#11131a';
	ctx.fill();
	ctx.restore();

}

export function drawRadar(
	ctx: CanvasRenderingContext2D,
	size: number,
	atlas: MapAtlas,
	snap: MapSnapshot,
	opts: RadarDrawOpts,
) {

	const m = colors();
	const cx = size * 0.5;
	const cy = size * 0.5;
	const s = Math.min( 1.25, size / 192 );
	const r = Math.max( 10, size * 0.5 - ( opts.border === false ? 7 : 10 ) * s );
	const range = Math.max( 50, opts.range );
	const pxPerM = r / range;
	const rotate = opts.rotate !== false;
	const pulse = ( ( ( opts.nowMs ?? ( typeof performance !== 'undefined' ? performance.now() : 0 ) ) % 1400 ) / 1400 );

	ctx.clearRect( 0, 0, size, size );
	ctx.save();
	ctx.beginPath();
	ctx.arc( cx, cy, r, 0, Math.PI * 2 );
	ctx.clip();

	ctx.fillStyle = '#151822';
	ctx.fillRect( 0, 0, size, size );

	ctx.save();
	ctx.translate( cx, cy );
	if ( rotate ) ctx.rotate( - snap.heading );

	drawMapBase( ctx, atlas, opts.style, snap.x, snap.z, pxPerM, range * 1.45 );

	// Кольца дистанции и перекрестие
	ctx.strokeStyle = 'rgba(225, 226, 236, 0.1)';
	ctx.lineWidth = 1;
	ctx.beginPath();
	ctx.arc( 0, 0, r * 0.5, 0, Math.PI * 2 );
	ctx.moveTo( - r, 0 );
	ctx.lineTo( r, 0 );
	ctx.moveTo( 0, - r );
	ctx.lineTo( 0, r );
	ctx.stroke();

	// Точка старта
	{

		const sx = ( snap.spawn.x - snap.x ) * pxPerM;
		const sy = ( snap.spawn.z - snap.z ) * pxPerM;
		if ( Math.hypot( sx, sy ) <= r * 1.1 ) {

			ctx.beginPath();
			ctx.arc( sx, sy, 4 * s, 0, Math.PI * 2 );
			ctx.fillStyle = m.tertiary;
			ctx.fill();
			ctx.strokeStyle = '#11131a';
			ctx.lineWidth = 1.5 * s;
			ctx.stroke();

		}

	}

	// Маркеры модов
	for ( const mk of snap.markers ) {

		const mx = ( mk.x - snap.x ) * pxPerM;
		const my = ( mk.z - snap.z ) * pxPerM;
		if ( Math.hypot( mx, my ) > r * 1.05 ) continue;
		ctx.beginPath();
		ctx.arc( mx, my, 4.5 * s, 0, Math.PI * 2 );
		ctx.fillStyle = mk.color || m.tertiary;
		ctx.fill();
		ctx.strokeStyle = '#11131a';
		ctx.lineWidth = 1.5 * s;
		ctx.stroke();

	}

	// Транспорт
	for ( const v of snap.vehicles ) {

		const vx = ( v.x - snap.x ) * pxPerM;
		const vy = ( v.z - snap.z ) * pxPerM;
		if ( Math.hypot( vx, vy ) > r * 1.05 ) continue;
		drawVehicleIcon( ctx, vx, vy, v.yaw, v.seated, 0.85 * s, m.primary );

	}

	// Вейпоинт (внутри круга или стрелка на кромке)
	let rimWpAngle: number | null = null;
	if ( snap.waypoint ) {

		const wx = ( snap.waypoint.x - snap.x ) * pxPerM;
		const wy = ( snap.waypoint.z - snap.z ) * pxPerM;
		const dPx = Math.hypot( wx, wy );
		ctx.save();
		ctx.setLineDash( [ 4 * s, 4 * s ] );
		ctx.strokeStyle = alpha( m.primary, 0.55 );
		ctx.lineWidth = 1.6 * s;
		ctx.beginPath();
		ctx.moveTo( 0, 0 );
		ctx.lineTo( wx, wy );
		ctx.stroke();
		ctx.restore();

		if ( dPx <= r - 10 * s ) {

			drawWaypointPin( ctx, wx, wy, 0.85 * s, pulse, m.primary );

		} else {

			const ang = Math.atan2( wy, wx );
			rimWpAngle = rotate ? ang - snap.heading : ang;

		}

	}

	ctx.restore(); // выход из поворота мира

	// Игрок в центре
	drawPlayerArrow( ctx, cx, cy, rotate ? 0 : snap.heading, 0.9 * s, m.primary );

	// Стрелка вейпоинта на краю радара
	if ( rimWpAngle !== null ) {

		const ar = r - 10 * s;
		ctx.save();
		ctx.translate( cx + Math.cos( rimWpAngle ) * ar, cy + Math.sin( rimWpAngle ) * ar );
		ctx.rotate( rimWpAngle + Math.PI / 2 );
		ctx.beginPath();
		ctx.moveTo( 0, - 7 * s );
		ctx.lineTo( 5.5 * s, 5 * s );
		ctx.lineTo( - 5.5 * s, 5 * s );
		ctx.closePath();
		ctx.fillStyle = m.primary;
		ctx.fill();
		ctx.strokeStyle = '#11131a';
		ctx.lineWidth = 1.6 * s;
		ctx.stroke();
		ctx.restore();

	}

	ctx.restore(); // выход из круглого clip

	// Внешняя рамка (для VR-карточки; на ПК радар без обводки)
	if ( opts.border !== false ) {

		ctx.beginPath();
		ctx.arc( cx, cy, r, 0, Math.PI * 2 );
		ctx.strokeStyle = alpha( m.outlineVariant, 0.9 );
		ctx.lineWidth = Math.max( 1.5, 2 * s );
		ctx.stroke();

	}

	// Метка Севера «N» на ободке
	const nAngle = rotate ? - Math.PI / 2 - snap.heading : - Math.PI / 2;
	const nr = Math.min( r - 2 * s, size * 0.5 - 11.5 * s );
	const nx = cx + Math.cos( nAngle ) * nr;
	const ny = cy + Math.sin( nAngle ) * nr;
	ctx.save();
	ctx.beginPath();
	ctx.arc( nx, ny, 9.5 * s, 0, Math.PI * 2 );
	ctx.fillStyle = m.surfaceContainerHighest;
	ctx.fill();
	ctx.strokeStyle = m.primary;
	ctx.lineWidth = 1.5 * s;
	ctx.stroke();
	font( ctx, Math.round( 10.5 * s ), 800 );
	ctx.fillStyle = m.primary;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText( 'N', nx, ny + 0.5 * s );
	ctx.restore();

}

function pickGridStep( metersPerPx: number ): number {

	const steps = [ 50, 100, 250, 500, 1000, 2500, 5000 ];
	for ( const st of steps ) if ( st / metersPerPx >= 85 ) return st;
	return 5000;

}

function pickScaleStep( metersPerPx: number ): number {

	const steps = [ 25, 50, 100, 200, 500, 1000, 2000, 5000 ];
	let best = steps[ 0 ];
	for ( const st of steps ) {

		const px = st / metersPerPx;
		if ( px >= 64 && px <= 165 ) return st;
		if ( px < 165 ) best = st;

	}

	return best;

}

function drawFullMapBase(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	atlas: MapAtlas,
	view: FullMapView,
	m: ReturnType<typeof colors>,
) {

	const mpp = view.metersPerPx || 1;
	const pxPerM = 1 / mpp;

	ctx.fillStyle = m.surface;
	ctx.fillRect( 0, 0, w, h );

	// Подложка карты (при приближении — чёткий вектор, при отдалении — запечённый атлас)
	ctx.save();
	ctx.translate( w * 0.5, h * 0.5 );
	drawMapBase( ctx, atlas, view.style, view.cx, view.cz, pxPerM, w * 0.5 * mpp + 50, h * 0.5 * mpp + 50 );
	ctx.restore();

	// Координатная сетка
	const step = pickGridStep( mpp );
	const [ wxMin, wzMin ] = viewToWorld( 0, 0, view, w, h );
	const [ wxMax, wzMax ] = viewToWorld( w, h, view, w, h );
	const gx0 = Math.floor( wxMin / step ) * step;
	const gz0 = Math.floor( wzMin / step ) * step;
	ctx.save();
	ctx.strokeStyle = 'rgba(225, 226, 236, 0.07)';
	ctx.lineWidth = 1;
	ctx.beginPath();
	for ( let gx = gx0; gx <= wxMax; gx += step ) {

		const [ px ] = worldToView( gx, 0, view, w, h );
		ctx.moveTo( px, 0 );
		ctx.lineTo( px, h );

	}

	for ( let gz = gz0; gz <= wzMax; gz += step ) {

		const [ , py ] = worldToView( 0, gz, view, w, h );
		ctx.moveTo( 0, py );
		ctx.lineTo( w, py );

	}

	ctx.stroke();
	ctx.restore();

	// Названия зданий (когда достаточно приближено, без наложений и сжатия шрифта)
	if ( mpp <= 1.8 && atlas.labels.length ) {

		const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
		font( ctx, 12, 600 );
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		for ( const lb of atlas.labels ) {

			if ( lb.x < wxMin || lb.x > wxMax || lb.z < wzMin || lb.z > wzMax ) continue;
			const [ px, py ] = worldToView( lb.x, lb.z, view, w, h );
			const text = truncateLabel( ctx, lb.name, 196 );
			const tw = ctx.measureText( text ).width + 12;
			const box = { x0: px - tw * 0.5, y0: py - 10, x1: px + tw * 0.5, y1: py + 10 };
			if ( placed.some( ( p ) => box.x0 < p.x1 && box.x1 > p.x0 && box.y0 < p.y1 && box.y1 > p.y0 ) ) continue;
			placed.push( box );
			ctx.fillStyle = 'rgba(17, 19, 26, 0.78)';
			shape( ctx, box.x0, box.y0, tw, 20, 6 );
			ctx.fill();
			ctx.fillStyle = m.onSurfaceVariant;
			ctx.fillText( text, px, py + 0.5 );
			if ( placed.length >= 40 ) break;

		}

	}

}

// Кэш статической подложки большой карты (фон, вектор/атлас, сетка, подписи зданий).
// Позволяет рисовать динамический оверлей за доли миллисекунды, а при драге/зуме — репроецировать кэш.
export class FullMapBaseCache {

	private canvas: HTMLCanvasElement | null = null;
	private ctx: CanvasRenderingContext2D | null = null;
	private valid = false;
	private atlas: MapAtlas | null = null;
	private style: MapStyle = 'scheme';
	private satVersion = - 1;
	private cx = 0;
	private cz = 0;
	private mpp = 1;
	private w = 0;
	private h = 0;
	private dpr = 1;
	private pw = 0;
	private ph = 0;
	private palette = '';

	invalidate() {

		this.valid = false;
		this.atlas = null;

	}

	hasValid(): boolean {

		return this.valid && this.canvas !== null;

	}

	drawBase(
		targetCtx: CanvasRenderingContext2D,
		w: number,
		h: number,
		dpr: number,
		atlas: MapAtlas,
		view: FullMapView,
		interactive: boolean,
		m: ReturnType<typeof colors>,
	) {

		const effectiveStyle: MapStyle = view.style === 'satellite' && atlas.hasSatellite() ? 'satellite' : 'scheme';
		const palette = `${m.surface}|${m.onSurfaceVariant}`;

		if (
			this.valid
			&& this.canvas
			&& this.atlas === atlas
			&& this.style === effectiveStyle
			&& this.satVersion === atlas.satVersion
			&& this.cx === view.cx
			&& this.cz === view.cz
			&& this.mpp === view.metersPerPx
			&& this.w === w
			&& this.h === h
			&& this.dpr === dpr
			&& this.palette === palette
		) {

			targetCtx.drawImage( this.canvas, 0, 0, this.pw, this.ph, 0, 0, w, h );
			return;

		}

		if ( interactive ) {

			const mpp = view.metersPerPx || 1;
			const pxPerM = 1 / mpp;
			targetCtx.fillStyle = m.surface;
			targetCtx.fillRect( 0, 0, w, h );

			const bgCanvas = atlas.getCanvas( effectiveStyle );
			if ( bgCanvas ) {

				targetCtx.save();
				targetCtx.translate( w * 0.5, h * 0.5 );
				drawAtlasCrop(
					targetCtx,
					atlas,
					bgCanvas,
					view.cx,
					view.cz,
					pxPerM,
					Math.max( w * 0.5 * mpp + 50, h * 0.5 * mpp + 50 ),
				);
				targetCtx.restore();

			}

			if (
				this.valid
				&& this.canvas
				&& this.atlas === atlas
				&& this.style === effectiveStyle
				&& this.satVersion === atlas.satVersion
				&& this.palette === palette
			) {

				const scale = this.mpp / mpp;
				const dx = w * 0.5 + ( this.cx - view.cx ) / mpp - this.w * 0.5 * scale;
				const dy = h * 0.5 + ( this.cz - view.cz ) / mpp - this.h * 0.5 * scale;
				const dw = this.w * scale;
				const dh = this.h * scale;
				const ox = Math.max( 0, Math.min( w, dx + dw ) - Math.max( 0, dx ) );
				const oy = Math.max( 0, Math.min( h, dy + dh ) - Math.max( 0, dy ) );
				if ( ox > 0 && oy > 0 && scale >= 0.25 && scale <= 6 ) {

					targetCtx.drawImage( this.canvas, 0, 0, this.pw, this.ph, dx, dy, dw, dh );

				}

			}

			return;

		}

		const pw = Math.max( 1, Math.round( w * dpr ) );
		const ph = Math.max( 1, Math.round( h * dpr ) );
		if ( ! this.canvas && typeof document !== 'undefined' ) {

			this.canvas = document.createElement( 'canvas' );
			this.ctx = this.canvas.getContext( '2d' );

		}

		if ( ! this.canvas || ! this.ctx ) {

			drawFullMapBase( targetCtx, w, h, atlas, view, m );
			return;

		}

		if ( this.canvas.width !== pw || this.canvas.height !== ph ) {

			this.canvas.width = pw;
			this.canvas.height = ph;

		}

		this.ctx.setTransform( dpr, 0, 0, dpr, 0, 0 );
		drawFullMapBase( this.ctx, w, h, atlas, view, m );

		this.valid = true;
		this.atlas = atlas;
		this.style = effectiveStyle;
		this.satVersion = atlas.satVersion;
		this.cx = view.cx;
		this.cz = view.cz;
		this.mpp = view.metersPerPx;
		this.w = w;
		this.h = h;
		this.dpr = dpr;
		this.pw = pw;
		this.ph = ph;
		this.palette = palette;

		targetCtx.drawImage( this.canvas, 0, 0, pw, ph, 0, 0, w, h );

	}

}

export function hoverWorldChanged(
	a: { x: number; z: number } | null,
	b: { x: number; z: number } | null,
	metersPerPx: number,
): boolean {

	if ( a === b ) return false;
	if ( ! a || ! b ) return true;
	const mpp = metersPerPx || 1;
	return Math.abs( a.x - b.x ) / mpp >= 1 || Math.abs( a.z - b.z ) / mpp >= 1;

}

export function mapSnapshotChanged( a: MapSnapshot | null, b: MapSnapshot | null ): boolean {

	if ( a === b ) return false;
	if ( ! a || ! b ) return true;
	if ( Math.abs( a.x - b.x ) > 0.1 || Math.abs( a.z - b.z ) > 0.1 ) return true;
	let dH = Math.abs( a.heading - b.heading ) % ( Math.PI * 2 );
	if ( dH > Math.PI ) dH = Math.PI * 2 - dH;
	if ( dH > 0.0087 ) return true;
	if ( a.spawn.x !== b.spawn.x || a.spawn.z !== b.spawn.z ) return true;
	if ( ( a.waypoint === null ) !== ( b.waypoint === null ) ) return true;
	if ( a.waypoint && b.waypoint && ( a.waypoint.x !== b.waypoint.x || a.waypoint.z !== b.waypoint.z ) ) return true;
	if ( a.markers.length !== b.markers.length ) return true;
	for ( let i = 0; i < a.markers.length; i ++ ) {

		const ma = a.markers[ i ], mb = b.markers[ i ];
		if ( ma.id !== mb.id || ma.x !== mb.x || ma.z !== mb.z || ma.color !== mb.color || ma.label !== mb.label ) return true;

	}

	if ( a.vehicles.length !== b.vehicles.length ) return true;
	for ( let i = 0; i < a.vehicles.length; i ++ ) {

		const va = a.vehicles[ i ], vb = b.vehicles[ i ];
		if ( Math.abs( va.x - vb.x ) > 0.1 || Math.abs( va.z - vb.z ) > 0.1 || Math.abs( va.yaw - vb.yaw ) > 0.01 || va.seated !== vb.seated ) return true;

	}

	return false;

}

export function cloneMapSnapshot( snap: MapSnapshot ): MapSnapshot {

	return {
		...snap,
		spawn: { ...snap.spawn },
		waypoint: snap.waypoint ? { ...snap.waypoint } : null,
		markers: snap.markers.map( ( mk ) => ( { ...mk } ) ),
		vehicles: snap.vehicles.map( ( v ) => ( { ...v } ) ),
	};

}

export function drawFullMap(
	ctx: CanvasRenderingContext2D,
	w: number,
	h: number,
	atlas: MapAtlas,
	snap: MapSnapshot,
	view: FullMapView,
	nowMs?: number,
	opts?: FullMapDrawOpts,
) {

	const m = colors();
	const mpp = view.metersPerPx || 1;
	const pulse = ( ( ( nowMs ?? ( typeof performance !== 'undefined' ? performance.now() : 0 ) ) % 1400 ) / 1400 );

	if ( opts?.baseCache ) {

		opts.baseCache.drawBase( ctx, w, h, opts.dpr ?? 1, atlas, view, !! opts.interactive, m );

	} else {

		drawFullMapBase( ctx, w, h, atlas, view, m );

	}

	// Точка старта
	{

		const [ sx, sy ] = worldToView( snap.spawn.x, snap.spawn.z, view, w, h );
		if ( sx >= - 40 && sx <= w + 40 && sy >= - 40 && sy <= h + 40 ) {

			ctx.beginPath();
			ctx.arc( sx, sy, 6, 0, Math.PI * 2 );
			ctx.fillStyle = m.tertiary;
			ctx.fill();
			ctx.strokeStyle = '#11131a';
			ctx.lineWidth = 2;
			ctx.stroke();
			if ( mpp <= 3.5 ) {

				font( ctx, 11, 700 );
				ctx.textAlign = 'left';
				ctx.textBaseline = 'middle';
				ctx.fillStyle = m.tertiary;
				ctx.fillText( 'Старт', sx + 10, sy );

			}

		}

	}

	// Маркеры модов
	for ( const mk of snap.markers ) {

		const [ mx, my ] = worldToView( mk.x, mk.z, view, w, h );
		if ( mx < - 40 || mx > w + 40 || my < - 40 || my > h + 40 ) continue;
		const col = mk.color || m.tertiary;
		ctx.beginPath();
		ctx.arc( mx, my, 6.5, 0, Math.PI * 2 );
		ctx.fillStyle = col;
		ctx.fill();
		ctx.strokeStyle = '#11131a';
		ctx.lineWidth = 2;
		ctx.stroke();
		if ( mk.label && mpp <= 4 ) {

			font( ctx, 12, 600 );
			const tw = ctx.measureText( mk.label ).width + 12;
			ctx.fillStyle = 'rgba(17, 19, 26, 0.85)';
			shape( ctx, mx + 10, my - 10, tw, 20, 10 );
			ctx.fill();
			ctx.fillStyle = m.onSurface;
			ctx.textAlign = 'left';
			ctx.textBaseline = 'middle';
			ctx.fillText( mk.label, mx + 16, my );

		}

	}

	// Транспорт
	for ( const v of snap.vehicles ) {

		const [ vx, vy ] = worldToView( v.x, v.z, view, w, h );
		if ( vx < - 40 || vx > w + 40 || vy < - 40 || vy > h + 40 ) continue;
		drawVehicleIcon( ctx, vx, vy, v.yaw, v.seated, 1.05, m.primary );
		if ( ( mpp <= 2.5 || v.seated ) && v.label ) {

			font( ctx, 12, 600 );
			const tw = ctx.measureText( v.label ).width + 12;
			ctx.fillStyle = 'rgba(17, 19, 26, 0.82)';
			shape( ctx, vx + 10, vy - 10, tw, 20, 10 );
			ctx.fill();
			ctx.fillStyle = v.seated ? m.primary : m.onSurface;
			ctx.textAlign = 'left';
			ctx.textBaseline = 'middle';
			ctx.fillText( v.label, vx + 16, vy );

		}

	}

	// Линия маршрута и вейпоинт
	const [ px, py ] = worldToView( snap.x, snap.z, view, w, h );
	if ( snap.waypoint ) {

		const [ wx, wy ] = worldToView( snap.waypoint.x, snap.waypoint.z, view, w, h );
		const dist = Math.hypot( snap.waypoint.x - snap.x, snap.waypoint.z - snap.z );
		ctx.save();
		ctx.setLineDash( [ 8, 6 ] );
		ctx.strokeStyle = alpha( m.primary, 0.8 );
		ctx.lineWidth = 2.4;
		ctx.beginPath();
		ctx.moveTo( px, py );
		ctx.lineTo( wx, wy );
		ctx.stroke();
		ctx.restore();

		drawWaypointPin( ctx, wx, wy, 1.25, pulse, m.primary );

		// Плашка дистанции рядом с меткой
		const distLabel = formatDistance( dist );
		font( ctx, 13, 700 );
		const pw = ctx.measureText( distLabel ).width + 16;
		ctx.fillStyle = m.primaryContainer;
		shape( ctx, wx - pw * 0.5, wy + 12, pw, 24, 12 );
		ctx.fill();
		ctx.fillStyle = m.onPrimaryContainer;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillText( distLabel, wx, wy + 24.5 );

	}

	// Предпросмотр курсора
	if ( view.hoverWorld ) {

		const [ hx, hy ] = worldToView( view.hoverWorld.x, view.hoverWorld.z, view, w, h );
		ctx.beginPath();
		ctx.arc( hx, hy, 8, 0, Math.PI * 2 );
		ctx.strokeStyle = alpha( m.onSurface, 0.55 );
		ctx.lineWidth = 1.5;
		ctx.stroke();

	}

	// Игрок (всегда сверху, поворот по курсу от Севера вверх)
	drawPlayerArrow( ctx, px, py, snap.heading, 1.15, m.primary );

	// Масштабная линейка (внизу слева)
	const scaleM = pickScaleStep( mpp );
	const barPx = scaleM / mpp;
	const bx = 18, by = h - 22;
	ctx.save();
	ctx.fillStyle = 'rgba(17, 19, 26, 0.8)';
	shape( ctx, bx - 8, by - 26, barPx + 16, 36, 12 );
	ctx.fill();
	ctx.strokeStyle = m.onSurface;
	ctx.lineWidth = 2;
	ctx.beginPath();
	ctx.moveTo( bx, by - 5 );
	ctx.lineTo( bx, by );
	ctx.lineTo( bx + barPx, by );
	ctx.lineTo( bx + barPx, by - 5 );
	ctx.stroke();
	font( ctx, 12, 700 );
	ctx.fillStyle = m.onSurface;
	ctx.textAlign = 'left';
	ctx.textBaseline = 'bottom';
	ctx.fillText( formatDistance( scaleM ), bx, by - 5 );
	ctx.restore();

	// Значок Севера (вверху справа)
	const nbx = w - 34, nby = 34;
	ctx.save();
	ctx.beginPath();
	ctx.arc( nbx, nby, 18, 0, Math.PI * 2 );
	ctx.fillStyle = 'rgba(29, 31, 39, 0.88)';
	ctx.fill();
	ctx.strokeStyle = m.outlineVariant;
	ctx.lineWidth = 1.5;
	ctx.stroke();
	font( ctx, 14, 800 );
	ctx.fillStyle = m.primary;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText( 'N', nbx, nby + 0.5 );
	ctx.restore();

}
