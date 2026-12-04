import * as THREE from 'three';
import type { HeightField } from '../physics/heightfield.ts';
import type { BuildingSpec, XZ } from './buildings.ts';
import type { WorldArea, WorldBarrier, WorldRoad } from './flymap/format.ts';
import { attachCraterCutout, injectCraterCutout, type CraterUniforms } from './crater.ts';
import { BandedRing } from './bandedRing.ts';

// Покрытие земли и заборы из OSM (scripts/build-osm-map.ts → data.areas, data.barriers):
//  • газоны, площадки, парковки, подлесок — плоские участки точно по рельефу;
//  • трава 3D — пучки травинок рядом с игроком (подгружаются кусками по мере движения);
//  • заборы, стены, живые изгороди, отбойники — с проёмами на месте калиток и ворот.
// Только картинка: физика их не видит, поэтому слои можно выключать в настройках.

// Типы участков: у каждого свой меш, цвет и прозрачность (настраиваются в меню).
// k — код из карты (scripts/build-osm-map.ts), tartan — спортплощадки с покрытием тартан/грунт.
export interface AreaStyle { label: string; color: number; dy: number; tex: string; order: number }
export type AreaMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>;

export const AREA_TYPES: Record<string, AreaStyle> = {
	wood: { label: 'Лес, подлесок', color: 0x4d6b38, dy: 0.035, tex: 'grass', order: 0.4 },
	grass: { label: 'Газоны и парки', color: 0x6f9a4a, dy: 0.04, tex: 'grass', order: 0.45 },
	water: { label: 'Вода', color: 0x3f6b86, dy: 0.06, tex: 'grass', order: 0.5 },
	playground: { label: 'Детские площадки', color: 0xb7a07a, dy: 0.05, tex: 'grass', order: 0.55 },
	pitch: { label: 'Спортплощадки', color: 0x4f8a45, dy: 0.05, tex: 'grass', order: 0.6 },
	tartan: { label: 'Тартан и корты', color: 0xa9564a, dy: 0.052, tex: 'grass', order: 0.62 },
	parking: { label: 'Парковки', color: 0x5a5d61, dy: 0.075, tex: 'asphalt', order: 0.7 },
};
const AREA_BY_K = [ 'grass', 'pitch', 'parking', 'playground', 'wood', 'water', 'grass', 'wood' ];
export const areaType = ( a: WorldArea ) => ( a.k === 1 && a.s ? 'tartan' : AREA_BY_K[ a.k ] );

const BARRIER_STYLE: { h: number; tex: string; color: number; rep: number; post?: number }[] = [
	{ h: 1.8, tex: 'fence', color: 0x4d5f48, rep: 2.4, post: 0.045 }, // забор
	{ h: 2.2, tex: 'wall', color: 0xb9b2a6, rep: 3.0 }, // стена
	{ h: 1.25, tex: 'hedge', color: 0x5f8a3e, rep: 2.0 }, // живая изгородь
	{ h: 0.8, tex: 'rail', color: 0xb8bcc2, rep: 4.0, post: 0.05 }, // отбойник
	{ h: 1.0, tex: 'wall', color: 0x9e9890, rep: 3.0 }, // подпорная стенка
];

let seed = 3;
const rnd = () => ( seed = ( seed * 16807 ) % 2147483647 ) / 2147483647;

function canvasTex( draw: ( ctx: CanvasRenderingContext2D, size: number ) => void, size = 256, { alpha = false, repeat = true } = {} ) {

	const c = document.createElement( 'canvas' );
	c.width = c.height = size;
	const ctx = c.getContext( '2d' )!;
	draw( ctx, size );
	const tex = new THREE.CanvasTexture( c );
	if ( repeat ) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
	tex.colorSpace = THREE.SRGBColorSpace;
	tex.premultiplyAlpha = false;
	if ( alpha ) tex.generateMipmaps = true;
	return tex;

}

function noise( ctx: CanvasRenderingContext2D, size: number, base: number, spread: number, tint = [ 1, 1, 1 ] ) {

	const img = ctx.createImageData( size, size );
	for ( let i = 0; i < size * size; i ++ ) {

		const v = base + ( rnd() - 0.5 ) * spread;
		img.data[ i * 4 ] = v * tint[ 0 ];
		img.data[ i * 4 + 1 ] = v * tint[ 1 ];
		img.data[ i * 4 + 2 ] = v * tint[ 2 ];
		img.data[ i * 4 + 3 ] = 255;

	}

	ctx.putImageData( img, 0, 0 );

}

const TEX: Record<string, () => THREE.CanvasTexture> = {
	grass: () => canvasTex( ( ctx, s ) => {

		noise( ctx, s, 225, 50 );
		for ( let k = 0; k < 900; k ++ ) {

			ctx.strokeStyle = `rgba(${rnd() < 0.5 ? '255,255,255' : '40,40,40'},0.12)`;
			const x = rnd() * s, y = rnd() * s;
			ctx.beginPath();
			ctx.moveTo( x, y );
			ctx.lineTo( x + ( rnd() - 0.5 ) * 4, y - 3 - rnd() * 6 );
			ctx.stroke();

		}

	} ),
	asphalt: () => canvasTex( ( ctx, s ) => {

		noise( ctx, s, 228, 40 );
		// разметка парковочных мест
		ctx.fillStyle = 'rgba(255,255,255,0.55)';
		for ( let x = 0; x < s; x += s / 4 ) ctx.fillRect( x, 0, 3, s * 0.45 );

	} ),
	fence: () => canvasTex( ( ctx, s ) => {

		// металлические прутья (толстые — чтобы забор не «таял» издалека) и две перекладины
		ctx.clearRect( 0, 0, s, s );
		ctx.fillStyle = '#ffffff';
		for ( let x = 3; x < s; x += 16 ) ctx.fillRect( x, 8, 7, s - 8 );
		ctx.fillRect( 0, 22, s, 13 );
		ctx.fillRect( 0, s - 40, s, 13 );
		for ( let x = 3; x < s; x += 16 ) {

			ctx.beginPath();
			ctx.moveTo( x - 2, 10 );
			ctx.lineTo( x + 3.5, 0 );
			ctx.lineTo( x + 9, 10 );
			ctx.fill();

		}

	}, 256, { alpha: true } ),
	wall: () => canvasTex( ( ctx, s ) => {

		noise( ctx, s, 215, 36 );
		ctx.fillStyle = 'rgba(0,0,0,0.25)';
		ctx.fillRect( 0, 0, 3, s ); // шов между плитами
		ctx.fillRect( 0, 0, s, 4 ); // верх
		ctx.fillStyle = 'rgba(0,0,0,0.08)';
		for ( let k = 0; k < 30; k ++ ) ctx.fillRect( rnd() * s, rnd() * s, 2 + rnd() * 20, 2 + rnd() * 6 );

	} ),
	hedge: () => canvasTex( ( ctx, s ) => {

		noise( ctx, s, 170, 90 );
		for ( let k = 0; k < 500; k ++ ) {

			ctx.fillStyle = `rgba(${rnd() < 0.5 ? '255,255,255' : '0,0,0'},0.2)`;
			ctx.beginPath();
			ctx.ellipse( rnd() * s, rnd() * s, 3 + rnd() * 5, 2 + rnd() * 3, rnd() * 3, 0, Math.PI * 2 );
			ctx.fill();

		}

	} ),
	rail: () => canvasTex( ( ctx, s ) => {

		ctx.clearRect( 0, 0, s, s );
		ctx.fillStyle = '#ffffff';
		ctx.fillRect( 0, 10, s, s * 0.38 ); // лента отбойника
		ctx.fillStyle = '#b0b0b0';
		ctx.fillRect( 0, 10 + s * 0.17, s, 6 );
		ctx.fillStyle = '#909090';
		ctx.fillRect( s / 2 - 8, 10, 16, s - 10 ); // стойка

	}, 256, { alpha: true } ),
	tuft: () => canvasTex( ( ctx, s ) => {

		ctx.clearRect( 0, 0, s, s );
		for ( let k = 0; k < 46; k ++ ) {

			const x = s * ( 0.1 + rnd() * 0.8 ), h = s * ( 0.45 + rnd() * 0.5 ), lean = ( rnd() - 0.5 ) * s * 0.3;
			const g = 150 + rnd() * 90;
			ctx.fillStyle = `rgb(${g * 0.75},${g},${g * 0.55})`;
			ctx.beginPath();
			ctx.moveTo( x - 3, s );
			ctx.quadraticCurveTo( x + lean * 0.3, s - h * 0.6, x + lean, s - h );
			ctx.lineTo( x + 3, s );
			ctx.fill();

		}

	}, 128, { alpha: true, repeat: false } ),
};

// Ломаная из плоского массива
const pairs = ( flat: number[] ) => {

	const r: XZ[] = [];
	for ( let i = 0; i < flat.length; i += 2 ) r.push( [ flat[ i ], flat[ i + 1 ] ] );
	return r;

};

function pointInRing( x: number, z: number, r: XZ[] ) {

	let inside = false;
	for ( let i = 0, j = r.length - 1; i < r.length; j = i ++ ) {

		const [ xi, zi ] = r[ i ], [ xj, zj ] = r[ j ];
		if ( ( zi > z ) !== ( zj > z ) && x < ( ( xj - xi ) * ( z - zi ) ) / ( zj - zi ) + xi ) inside = ! inside;

	}

	return inside;

}

function bandEdges( r: XZ[], z0: number, z1: number ) {

	const out: number[] = [];
	for ( let i = 0, j = r.length - 1; i < r.length; j = i ++ ) {

		const [ xi, zi ] = r[ i ], [ xj, zj ] = r[ j ];
		if ( Math.max( zi, zj ) >= z0 && Math.min( zi, zj ) <= z1 ) out.push( xi, zi, xj, zj );

	}

	return out;

}

function pointInEdges( x: number, z: number, e: number[] ) {

	let inside = false;
	for ( let k = 0; k < e.length; k += 4 ) {

		const xi = e[ k ], zi = e[ k + 1 ], xj = e[ k + 2 ], zj = e[ k + 3 ];
		if ( ( zi > z ) !== ( zj > z ) && x < ( ( xj - xi ) * ( z - zi ) ) / ( zj - zi ) + xi ) inside = ! inside;

	}

	return inside;

}

// Сетка для быстрых запросов «какие полигоны рядом»
class PolyGrid<T> {

	cell: number;
	map: Map<string, T[]>;
	big: { item: T; i0: number; i1: number; j0: number; j1: number }[];
	order: Map<T, number>;

	constructor( cell = 48 ) {

		this.cell = cell;
		this.map = new Map();
		this.big = [];
		this.order = new Map();

	}

	add( item: T, minX: number, minZ: number, maxX: number, maxZ: number ) {

		const c = this.cell;
		const i0 = Math.floor( minX / c ), i1 = Math.floor( maxX / c ), j0 = Math.floor( minZ / c ), j1 = Math.floor( maxZ / c );
		this.order.set( item, this.order.size );
		if ( ( i1 - i0 + 1 ) * ( j1 - j0 + 1 ) > 256 ) {

			this.big.push( { item, i0, i1, j0, j1 } );
			return;

		}

		for ( let i = i0; i <= i1; i ++ ) for ( let j = j0; j <= j1; j ++ ) {

			const k = i + ',' + j;
			if ( ! this.map.has( k ) ) this.map.set( k, [] );
			this.map.get( k )!.push( item );

		}

	}

	near( x: number, z: number ) {

		const i = Math.floor( x / this.cell ), j = Math.floor( z / this.cell );
		const own = this.map.get( i + ',' + j ) || [];
		if ( ! this.big.length ) return own;
		const hits = this.big.filter( ( b ) => i >= b.i0 && i <= b.i1 && j >= b.j0 && j <= b.j1 ).map( ( b ) => b.item );
		if ( ! hits.length ) return own;
		return [ ...own, ...hits ].sort( ( a, b ) => this.order.get( a )! - this.order.get( b )! );

	}

}

function bbox( ring: XZ[] ) {

	let a = Infinity, b = Infinity, c = - Infinity, d = - Infinity;
	for ( const [ x, z ] of ring ) {

		a = Math.min( a, x );
		b = Math.min( b, z );
		c = Math.max( c, x );
		d = Math.max( d, z );

	}

	return [ a, b, c, d ];

}

// Дробим треугольники поуровневым BFS, пока стороны не станут короче maxEdge, — чтобы участок лёг точно по рельефу
function subdivide( tris: XZ[][], maxEdge: number, maxTris = 16384 ) {

	const out: XZ[][] = [];
	const queue = [ ...tris ];
	let head = 0;
	while ( head < queue.length ) {

		const t = queue[ head ++ ];
		const [ a, b, c ] = t;
		const ab = Math.hypot( a[ 0 ] - b[ 0 ], a[ 1 ] - b[ 1 ] ), bc = Math.hypot( b[ 0 ] - c[ 0 ], b[ 1 ] - c[ 1 ] ), ca = Math.hypot( c[ 0 ] - a[ 0 ], c[ 1 ] - a[ 1 ] );
		const m = Math.max( ab, bc, ca );
		if ( m <= maxEdge || out.length + ( queue.length - head ) >= maxTris ) {

			out.push( t );
			continue;

		}

		const mid = ( p: XZ, q: XZ ): XZ => [ ( p[ 0 ] + q[ 0 ] ) / 2, ( p[ 1 ] + q[ 1 ] ) / 2 ];
		if ( m === ab ) {

			const d = mid( a, b );
			queue.push( [ a, d, c ], [ d, b, c ] );

		} else if ( m === bc ) {

			const d = mid( b, c );
			queue.push( [ a, b, d ], [ a, d, c ] );

		} else {

			const d = mid( c, a );
			queue.push( [ a, b, d ], [ d, b, c ] );

		}

	}

	return out;

}

// Материал участка: вблизи — рисунок травы/асфальта, издалека — снимок со спутника,
// окрашенный в цвет участка (так из воздуха газон не выглядит плоской заливкой).
// Прозрачность настраивается: участок смешивается с тем, что под ним (спутник на земле).
export function areaMaterial( map: THREE.Texture, color: number, craters?: CraterUniforms ) {

	const m = new THREE.MeshLambertMaterial( {
		map, color, vertexColors: true, depthWrite: false,
		polygonOffset: true, polygonOffsetFactor: - 2, polygonOffsetUnits: - 3,
		// остаётся в непрозрачном проходе (порядок с дорогами по renderOrder), но смешивается по альфе
		blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
	} );
	const u = m.userData.uniforms = {
		uSat: { value: null },
		uSatOn: { value: 0 },
		uSatRect: { value: new THREE.Vector4( 0, 0, 1, 0 ) },
		uFade: { value: new THREE.Vector2( 22, 110 ) },
	};
	m.onBeforeCompile = ( shader ) => {

		Object.assign( shader.uniforms, u );
		shader.vertexShader = 'varying vec3 vWorldA;\nvarying float vDistA;\n' + shader.vertexShader.replace( '#include <fog_vertex>', `#include <fog_vertex>
			vWorldA = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
			vDistA = - mvPosition.z;` );
		shader.fragmentShader = 'uniform sampler2D uSat;\nuniform float uSatOn;\nuniform vec4 uSatRect;\nuniform vec2 uFade;\nvarying vec3 vWorldA;\nvarying float vDistA;\n' +
			shader.fragmentShader.replace( '#include <color_fragment>', `#include <color_fragment>
			{
				float farK = smoothstep( uFade.x, uFade.y, vDistA ) * uSatOn;
				if ( farK > 0.0 ) {
					vec2 suv = vec2( ( vWorldA.x - uSatRect.x ) / uSatRect.z, 1.0 - ( vWorldA.z - uSatRect.y ) / uSatRect.z );
					vec3 s = texture2D( uSat, suv ).rgb;
					vec3 sm = textureLod( uSat, suv, 5.5 ).rgb;
					float l = dot( s, vec3( 0.299, 0.587, 0.114 ) );
					float lm = max( 0.02, dot( sm, vec3( 0.299, 0.587, 0.114 ) ) );
					// пятна, дорожки и тени со снимка — в цвете участка
					vec3 farC = diffuse * vColor.rgb * 0.78 * clamp( l / lm, 0.45, 1.7 );
					diffuseColor.rgb = mix( diffuseColor.rgb, farC, farK );
				}
			}` );

	};

	if ( craters ) attachCraterCutout( m, craters );
	return m;

}

// Подложку со спутника отдаём всем участкам, когда она загрузится
export function setAreaSatellite( group: THREE.Object3D, tex: THREE.Texture | null, hf: HeightField ) {

	group.traverse( ( o ) => {

		const u = ( ( o as THREE.Mesh ).material as THREE.Material | undefined )?.userData?.uniforms;
		if ( ! u ) return;
		u.uSat.value = tex;
		u.uSatOn.value = tex ? 1 : 0;
		u.uSatRect.value.set( hf.minX, hf.minZ, hf.size, 0 );

	} );

}

export interface AreaMaterials {
	materials: Record<string, THREE.MeshLambertMaterial>;
	dispose(): void;
}

export function createAreaMaterials( anisotropy = 8, craters?: CraterUniforms ): AreaMaterials {

	const texCache: Record<string, THREE.CanvasTexture> = {};
	const materials: Record<string, THREE.MeshLambertMaterial> = {};
	for ( const [ type, st ] of Object.entries( AREA_TYPES ) ) {

		const tex = texCache[ st.tex ] || ( texCache[ st.tex ] = TEX[ st.tex ]() );
		tex.anisotropy = anisotropy;
		const m = areaMaterial( tex, st.color, craters );
		m.userData.shared = true;
		materials[ type ] = m;

	}

	return {
		materials,
		dispose() {

			for ( const t of Object.values( texCache ) ) t.dispose();
			for ( const m of Object.values( materials ) ) m.dispose();

		},
	};

}

export function setAreaSatelliteMaterials( mats: Record<string, THREE.MeshLambertMaterial>, tex: THREE.Texture | null, hf: HeightField ) {

	for ( const m of Object.values( mats ) ) {

		const u = m.userData?.uniforms;
		if ( ! u ) continue;
		u.uSat.value = tex;
		u.uSatOn.value = tex ? 1 : 0;
		u.uSatRect.value.set( hf.minX, hf.minZ, hf.size, 0 );

	}

}

export function areaMaxEdge( type: string, hf: Pick<HeightField, 'step'>, near: boolean ) {

	const s = hf.step > 1000 ? 22 : hf.step;
	if ( ! near ) return Math.max( 36, s * 1.2 );
	return type === 'wood' ? Math.max( 24, s ) : Math.max( 16, s * 0.85 );

}

export function triangulateArea( a: WorldArea, maxEdge: number, hf: HeightField ): { type: string; tris: XZ[][]; jitter: number } | null {

	const type = areaType( a );
	if ( ! AREA_TYPES[ type ] ) return null;
	const outer = pairs( a.o );
	const holes = ( a.h || [] ).map( pairs );
	const contour = outer.map( ( [ x, z ] ) => new THREE.Vector2( x, z ) );
	const holeV = holes.map( ( h ) => h.map( ( [ x, z ] ) => new THREE.Vector2( x, z ) ) );
	let faces: number[][];
	try {

		faces = THREE.ShapeUtils.triangulateShape( contour, holeV );

	} catch ( e ) {

		return null;

	}

	const all = [ ...outer, ...holes.flat() ];
	const tris = subdivide( faces.map( ( f ) => f.map( ( i ) => all[ i ] ) ), maxEdge );
	const inMap: XZ[][] = [];
	for ( const t of tris ) {

		const cx = ( t[ 0 ][ 0 ] + t[ 1 ][ 0 ] + t[ 2 ][ 0 ] ) / 3;
		const cz = ( t[ 0 ][ 1 ] + t[ 1 ][ 1 ] + t[ 2 ][ 1 ] ) / 3;
		if ( cx > hf.minX && cx < hf.minX + hf.size && cz > hf.minZ && cz < hf.minZ + hf.size ) inMap.push( t );

	}

	if ( ! inMap.length ) return null;
	// Детерминированный разброс яркости по первой вершине полигона
	const p0 = a.o[ 0 ] ?? 0, p1 = a.o[ 1 ] ?? 0;
	const h = ( ( Math.imul( Math.round( p0 * 10 ), 374761393 ) + Math.imul( Math.round( p1 * 10 ), 668265263 ) ) >>> 0 ) / 4294967296;
	return { type, tris: inMap, jitter: 0.92 + h * 0.16 };

}

export interface PreTriArea {
	type: string;
	tris: XZ[][];
	jitter: number;
}

export function buildAreaChunk(
	areas: WorldArea[],
	preTris: PreTriArea[],
	hf: HeightField,
	mats: Record<string, THREE.MeshLambertMaterial>,
	near: boolean,
): THREE.Mesh[] {

	const acc: Record<string, { pos: number[]; uv: number[]; col: number[] }> = {};
	for ( const t of Object.keys( AREA_TYPES ) ) acc[ t ] = { pos: [], uv: [], col: [] };

	const pushTris = ( type: string, tris: XZ[][], jitter: number ) => {

		const st = AREA_TYPES[ type ];
		const B = acc[ type ];
		if ( ! st || ! B ) return;
		for ( const t of tris ) for ( const [ x, z ] of t ) {

			B.pos.push( x, hf.at( x, z ) + st.dy, z );
			B.uv.push( x / 4, z / 4 );
			B.col.push( jitter, jitter, jitter );

		}

	};

	for ( const a of areas ) {

		const type = areaType( a );
		if ( ! AREA_TYPES[ type ] ) continue;
		const got = triangulateArea( a, areaMaxEdge( type, hf, near ), hf );
		if ( got ) pushTris( got.type, got.tris, got.jitter );

	}

	for ( const item of preTris ) pushTris( item.type, item.tris, item.jitter );

	const meshes: THREE.Mesh[] = [];
	for ( const [ type, st ] of Object.entries( AREA_TYPES ) ) {

		const B = acc[ type ];
		if ( ! B.pos.length ) continue;
		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( B.pos, 3 ) );
		g.setAttribute( 'uv', new THREE.Float32BufferAttribute( B.uv, 2 ) );
		g.setAttribute( 'color', new THREE.Float32BufferAttribute( B.col, 3 ) );
		g.computeVertexNormals();
		// треугольники из ShapeUtils могут смотреть вниз — разворачиваем по нормали
		const n = g.attributes.normal, p = g.attributes.position, uv = g.attributes.uv;
		for ( let i = 0; i < p.count; i += 3 ) if ( n.getY( i ) < 0 ) {

			for ( const attr of [ p, uv ] ) {

				for ( let c = 0; c < attr.itemSize; c ++ ) {

					const v1 = attr.getComponent( i + 1, c ), v2 = attr.getComponent( i + 2, c );
					attr.setComponent( i + 1, c, v2 );
					attr.setComponent( i + 2, c, v1 );

				}

			}

		}

		g.computeVertexNormals();
		g.computeBoundingSphere();
		const mesh = new THREE.Mesh( g, mats[ type ] );
		mesh.renderOrder = st.order;
		mesh.frustumCulled = true;
		mesh.name = type;
		meshes.push( mesh );

	}

	return meshes;

}

// ---------- Газоны, площадки, парковки ----------
// Возвращает группу и словарь мешей по типам: { grass: Mesh, wood: Mesh, ... }
function buildAreas( areas: WorldArea[], hf: HeightField, anisotropy: number, craters?: CraterUniforms ) {

	const matBundle = createAreaMaterials( anisotropy, craters );
	const list = buildAreaChunk( areas, [], hf, matBundle.materials, true );
	const group = new THREE.Group();
	group.name = 'lawns';
	const meshes: Record<string, AreaMesh> = {};
	for ( const m of list ) {

		m.frustumCulled = false;
		group.add( m );
		meshes[ m.name ] = m as AreaMesh;

	}

	return { group, meshes };

}

// Цвет и прозрачность участков одного типа
export function styleArea( mesh: AreaMesh | undefined, color: THREE.ColorRepresentation, opacity: number ) {

	if ( ! mesh ) return;
	styleAreaMaterial( mesh.material, color, opacity );
	mesh.visible = opacity > 0.01;

}

export function styleAreaMaterial( mat: THREE.MeshLambertMaterial | undefined, color: THREE.ColorRepresentation, opacity: number ) {

	if ( ! mat ) return;
	mat.color.set( color );
	mat.opacity = opacity;
	mat.visible = opacity > 0.01;

}

// «Подкрасить» материал земли (спутник): оттенок с сохранением яркости снимка, strength 0..1
export function makeTintable<M extends THREE.Material>( mat: M, craters?: CraterUniforms ) {

	const u = mat.userData.tint = { uTint: { value: new THREE.Color( 0x6a9a40 ) }, uTintK: { value: 0 } };
	if ( craters ) mat.userData.craters = craters;
	mat.customProgramCacheKey = () => craters ? 'tintable-crater' : 'tintable';
	mat.onBeforeCompile = ( shader ) => {

		Object.assign( shader.uniforms, u );
		shader.fragmentShader = 'uniform vec3 uTint;\nuniform float uTintK;\n' + shader.fragmentShader.replace( '#include <map_fragment>', `#include <map_fragment>
			{
				float l = dot( diffuseColor.rgb, vec3( 0.299, 0.587, 0.114 ) );
				float lt = max( 0.03, dot( uTint, vec3( 0.299, 0.587, 0.114 ) ) );
				diffuseColor.rgb = mix( diffuseColor.rgb, uTint * ( l / lt ), uTintK );
			}` );
		if ( craters ) injectCraterCutout( shader, craters );

	};

	return mat;

}

export function setTint( mat: THREE.Material | null | undefined, color: THREE.ColorRepresentation, k: number ) {

	const u = mat?.userData?.tint;
	if ( ! u ) return;
	u.uTint.value.set( color );
	u.uTintK.value = k;

}

// ---------- Заборы ----------
// Столбик забора: коробка без дна
function pushPost( B: { pos: number[]; norm: number[] }, x: number, y0: number, z: number, y1: number, r: number ) {

	const c = [ [ - r, - r ], [ r, - r ], [ r, r ], [ - r, r ] ];
	for ( let i = 0; i < 4; i ++ ) {

		const [ ax, az ] = c[ i ], [ bx, bz ] = c[ ( i + 1 ) % 4 ];
		const nx = ( ax + bx ) / ( 2 * r ), nz = ( az + bz ) / ( 2 * r );
		const q = [ [ ax, y0, az ], [ bx, y0, bz ], [ bx, y1, bz ], [ ax, y0, az ], [ bx, y1, bz ], [ ax, y1, az ] ];
		for ( const [ px, py, pz ] of q ) {

			B.pos.push( x + px, py, z + pz );
			B.norm.push( nx, 0, nz );

		}

	}

	const top = [ [ - r, - r ], [ r, r ], [ r, - r ], [ - r, - r ], [ - r, r ], [ r, r ] ];
	for ( const [ px, pz ] of top ) {

		B.pos.push( x + px, y1, z + pz );
		B.norm.push( 0, 1, 0 );

	}

}

// Прозрачные (по маске) заборы: альфа на дальних mip-уровнях усиливается — прутья не исчезают вдали,
// а края сглаживает alpha-to-coverage (MSAA в шлеме)
function meshFenceMaterial( alphaMap: THREE.Texture, color: number ) {

	const m = new THREE.MeshLambertMaterial( { color, alphaMap, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true } );
	m.onBeforeCompile = ( shader ) => {

		shader.fragmentShader = shader.fragmentShader.replace( '#include <alphatest_fragment>', `
			#ifdef USE_ALPHAMAP
			{
				vec2 tsz = vec2( textureSize( alphaMap, 0 ) );
				vec2 ddx = dFdx( vAlphaMapUv * tsz ), ddy = dFdy( vAlphaMapUv * tsz );
				float lod = max( 0.0, 0.5 * log2( max( dot( ddx, ddx ), dot( ddy, ddy ) ) ) );
				diffuseColor.a *= 1.0 + lod * 0.45;
			}
			#endif
			#include <alphatest_fragment>` );

	};

	return m;

}

export interface BarrierMaterials {
	walls: THREE.MeshLambertMaterial[];
	posts: THREE.MeshLambertMaterial[];
	dispose(): void;
}

export function createBarrierMaterials( anisotropy = 8, craters?: CraterUniforms ): BarrierMaterials {

	const textures: THREE.Texture[] = [];
	const walls: THREE.MeshLambertMaterial[] = [];
	const posts: THREE.MeshLambertMaterial[] = [];

	BARRIER_STYLE.forEach( ( st ) => {

		const tex = TEX[ st.tex ]();
		tex.anisotropy = anisotropy;
		textures.push( tex );
		const alpha = st.tex === 'fence' || st.tex === 'rail';
		const m = alpha ? meshFenceMaterial( tex, st.color ) : new THREE.MeshLambertMaterial( { map: tex, color: st.color, side: THREE.DoubleSide } );
		if ( craters ) attachCraterCutout( m, craters );
		m.userData.shared = true;
		walls.push( m );

		const pm = new THREE.MeshLambertMaterial( { color: new THREE.Color( st.color ).multiplyScalar( 0.8 ) } );
		if ( craters ) attachCraterCutout( pm, craters );
		pm.userData.shared = true;
		posts.push( pm );

	} );

	return {
		walls,
		posts,
		dispose() {

			for ( const t of textures ) t.dispose();
			for ( const m of walls ) m.dispose();
			for ( const m of posts ) m.dispose();

		},
	};

}

export interface BarrierChunkItem {
	p: number[];
	t: number;
	h?: number;
	gaps: [ XZ, number ][];
}

export function buildBarrierChunk( barriers: BarrierChunkItem[], hf: HeightField, mats: BarrierMaterials ): THREE.Mesh[] {

	const per = BARRIER_STYLE.map( () => ( { pos: [] as number[], uv: [] as number[], idx: [] as number[], posts: { pos: [] as number[], norm: [] as number[] } } ) );
	for ( const b of barriers ) {

		const st = BARRIER_STYLE[ b.t ];
		if ( ! st ) continue;
		const h = b.h || st.h;
		const P = pairs( b.p );
		const gaps = b.gaps;
		const inGap = ( x: number, z: number ) => gaps.some( ( [ p, w ] ) => Math.hypot( p[ 0 ] - x, p[ 1 ] - z ) < w / 2 );
		const B = per[ b.t ];
		let s = 0;
		let prev: number | null = null;
		let nextPost = 0;
		for ( let i = 1; i < P.length; i ++ ) {

			const [ x0, z0 ] = P[ i - 1 ], [ x1, z1 ] = P[ i ];
			const len = Math.hypot( x1 - x0, z1 - z0 );
			const n = Math.max( 1, Math.ceil( len / 1.5 ) );
			for ( let k = 0; k <= n; k ++ ) {

				const t = k / n;
				const x = x0 + ( x1 - x0 ) * t, z = z0 + ( z1 - z0 ) * t;
				const ss = s + len * t;
				const gap = inGap( x, z );
				if ( gap ) {

					prev = null;
					continue;

				}

				const y = hf.at( x, z );
				const base = B.pos.length / 3;
				B.pos.push( x, y - 0.15, z, x, y + h, z );
				B.uv.push( ss / st.rep, 0, ss / st.rep, ( h + 0.15 ) / Math.max( h, 1 ) );
				if ( prev !== null && k > 0 ) B.idx.push( prev, prev + 1, base, base, prev + 1, base + 1 );
				prev = base;

			}

			// столбы у металлических заборов и отбойников — сплошные, видны издалека
			if ( st.post ) {

				while ( nextPost <= s + len ) {

					const t = ( nextPost - s ) / Math.max( len, 1e-6 );
					const x = x0 + ( x1 - x0 ) * t, z = z0 + ( z1 - z0 ) * t;
					if ( ! inGap( x, z ) ) {

						const y = hf.at( x, z );
						pushPost( B.posts, x, y - 0.15, z, y + h + 0.06, st.post! );

					}

					nextPost += st.rep;

				}

			}

			s += len;

		}

		prev = null;

	}

	const meshes: THREE.Mesh[] = [];
	per.forEach( ( B, t ) => {

		if ( ! B.idx.length ) return;
		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( B.pos, 3 ) );
		g.setAttribute( 'uv', new THREE.Float32BufferAttribute( B.uv, 2 ) );
		g.setIndex( B.idx );
		g.computeVertexNormals();
		g.computeBoundingSphere();
		const mesh = new THREE.Mesh( g, mats.walls[ t ] );
		mesh.frustumCulled = true;
		meshes.push( mesh );
		if ( B.posts.pos.length ) {

			const pg = new THREE.BufferGeometry();
			pg.setAttribute( 'position', new THREE.Float32BufferAttribute( B.posts.pos, 3 ) );
			pg.setAttribute( 'normal', new THREE.Float32BufferAttribute( B.posts.norm, 3 ) );
			pg.computeBoundingSphere();
			const posts = new THREE.Mesh( pg, mats.posts[ t ] );
			posts.frustumCulled = true;
			meshes.push( posts );

		}

	} );
	return meshes;

}

function buildBarriers( barriers: WorldBarrier[], hf: HeightField, anisotropy: number, craters?: CraterUniforms ) {

	const mats = createBarrierMaterials( anisotropy, craters );
	const items: BarrierChunkItem[] = barriers.map( ( b ) => {

		const P = pairs( b.p );
		const gaps: [ XZ, number ][] = [];
		for ( let i = 0; i < ( b.g || [] ).length; i += 2 ) {

			const pt = P[ b.g![ i ] ];
			if ( pt ) gaps.push( [ pt, b.g![ i + 1 ] ] );

		}

		return { p: b.p, t: b.t, h: b.h, gaps };

	} );
	const group = new THREE.Group();
	group.name = 'fences';
	for ( const m of buildBarrierChunk( items, hf, mats ) ) {

		m.frustumCulled = false;
		group.add( m );

	}

	return group;

}

// ---------- Трава 3D: пучки рядом с игроком ----------
// fields — полигоны, где растёт трава ({ ring, holes, density }); blocked(x, z) — нельзя (дорога, дом, площадка)
// Где растёт трава: полигон с дырами и густотой 0..1 (bb — рамка, считается при первом запросе)
export interface GrassPoly { ring: XZ[]; holes?: XZ[][]; density: number; bb?: number[] }

export class GrassField {

	group: THREE.Group;
	heightAt: ( x: number, z: number ) => number;
	blocked: ( x: number, z: number ) => boolean;
	getFields?: ( x0: number, z0: number, x1: number, z1: number ) => GrassPoly[];
	chunk: number;
	radius: number;
	grid: PolyGrid<GrassPoly>;
	chunks: Map<string, THREE.InstancedMesh | null>;
	geo: THREE.BufferGeometry;
	mat: THREE.MeshLambertMaterial;
	time: { value: number };
	budget: number;
	last: THREE.Vector3;
	exclusions: { x: number; z: number; r: number }[];

	constructor( { fields, getFields, blocked, heightAt, chunk = 24, radius = 62 }: {
		fields: GrassPoly[];
		getFields?: ( x0: number, z0: number, x1: number, z1: number ) => GrassPoly[];
		blocked: ( x: number, z: number ) => boolean;
		heightAt: ( x: number, z: number ) => number;
		chunk?: number;
		radius?: number;
	} ) {

		this.group = new THREE.Group();
		this.group.name = 'grass';
		this.heightAt = heightAt;
		this.blocked = blocked;
		this.getFields = getFields;
		this.chunk = chunk;
		this.radius = radius;
		this.exclusions = [];
		this.grid = new PolyGrid( chunk );
		for ( const f of fields ) {

			const [ a, b, c, d ] = bbox( f.ring );
			this.grid.add( f, a, b, c, d );

		}

		this.chunks = new Map();
		this.geo = this.tuftGeometry();
		this.geo.userData.shared = true;
		const tex = TEX.tuft();
		this.mat = new THREE.MeshLambertMaterial( { map: tex, alphaTest: 0.45, side: THREE.DoubleSide, vertexColors: false } );
		this.mat.userData.shared = true;
		this.time = { value: 0 };
		this.mat.onBeforeCompile = ( shader ) => {

			// лёгкий ветер: верх травинок качается, низ стоит
			shader.uniforms.uTime = this.time;
			shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader.replace( '#include <begin_vertex>', `#include <begin_vertex>
				#ifdef USE_INSTANCING
				vec2 ip = instanceMatrix[3].xz;
				#else
				vec2 ip = vec2(0.0);
				#endif
				float sway = sin( uTime * 1.8 + ip.x * 0.35 + ip.y * 0.21 ) * 0.07 * uv.y;
				transformed.x += sway;
				transformed.z += sway * 0.6;` );

		};

		this.budget = 2; // сколько новых кусков строить за кадр (без подтормаживаний)
		this.last = new THREE.Vector3( Infinity, 0, 0 );

	}

	tuftGeometry() {

		// три пересекающиеся плоскости — пучок со всех сторон
		const geos = [];
		for ( let k = 0; k < 3; k ++ ) {

			const g = new THREE.PlaneGeometry( 0.55, 0.45 );
			g.translate( 0, 0.225, 0 );
			g.rotateY( ( k / 3 ) * Math.PI );
			geos.push( g );

		}

		const pos: number[] = [], uv: number[] = [], idx: number[] = [];
		let base = 0;
		for ( const g of geos ) {

			pos.push( ...g.attributes.position.array );
			uv.push( ...g.attributes.uv.array );
			idx.push( ...Array.from( g.index!.array, ( i: number ) => i + base ) );
			base += g.attributes.position.count;

		}

		const g = new THREE.BufferGeometry();
		g.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
		g.setAttribute( 'uv', new THREE.Float32BufferAttribute( uv, 2 ) );
		// нормали вверх — пучки освещены ровно, как газон под ними
		g.setAttribute( 'normal', new THREE.Float32BufferAttribute( new Array( pos.length / 3 ).fill( [ 0, 1, 0 ] ).flat(), 3 ) );
		g.setIndex( idx );
		return g;

	}

	excludeCircle( x: number, z: number, r: number ) {

		this.exclusions.push( { x, z, r } );
		const c = this.chunk;
		for ( const [ k, mesh ] of [ ...this.chunks ] ) {

			const [ ci, cj ] = k.split( ',' ).map( Number );
			const x0 = ci * c, z0 = cj * c;
			const dx = Math.max( x0 - x, 0, x - ( x0 + c ) );
			const dz = Math.max( z0 - z, 0, z - ( z0 + c ) );
			if ( Math.hypot( dx, dz ) <= r ) {

				if ( mesh ) {

					this.group.remove( mesh );
					mesh.dispose();

				}

				const rebuilt = this.buildChunk( ci, cj );
				this.chunks.set( k, rebuilt );
				if ( rebuilt ) this.group.add( rebuilt );

			}

		}

	}

	buildChunk( ci: number, cj: number ) {

		const c = this.chunk;
		const x0 = ci * c, z0 = cj * c;
		const fields = this.getFields
			? this.getFields( x0, z0, x0 + c, z0 + c )
			: this.grid.near( x0 + c / 2, z0 + c / 2 ).filter( ( f ) => {

				const [ a, b, cc, d ] = f.bb || ( f.bb = bbox( f.ring ) );
				return cc >= x0 && a <= x0 + c && d >= z0 && b <= z0 + c;

			} );
		if ( ! fields.length ) return null;
		const pts: number[] = [];
		let s = ( ( ci * 73856093 ) ^ ( cj * 19349663 ) ) >>> 0 || 1;
		const r = () => ( s = ( s * 16807 ) % 2147483647 ) / 2147483647;
		const step = 1.0;
		const local = fields.map( ( f ) => ( { f, ring: bandEdges( f.ring, z0, z0 + c + step ), holes: ( f.holes || [] ).map( ( h ) => bandEdges( h, z0, z0 + c + step ) ) } ) );
		for ( let gx = 0; gx < c; gx += step ) for ( let gz = 0; gz < c; gz += step ) {

			const x = x0 + gx + r() * step, z = z0 + gz + r() * step;
			if ( this.exclusions.some( ( e ) => Math.hypot( x - e.x, z - e.z ) < e.r ) ) continue;
			const f = local.find( ( q ) => pointInEdges( x, z, q.ring ) && ! q.holes.some( ( h ) => pointInEdges( x, z, h ) ) )?.f;
			if ( ! f || r() > f.density ) continue;
			if ( this.blocked( x, z ) ) continue;
			pts.push( x, z );

		}

		if ( ! pts.length ) return null;
		const n = pts.length / 2;
		const mesh = new THREE.InstancedMesh( this.geo, this.mat, n );
		const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3( 0, 1, 0 );
		const col = new THREE.Color();
		for ( let i = 0; i < n; i ++ ) {

			const x = pts[ i * 2 ], z = pts[ i * 2 + 1 ];
			p.set( x, this.heightAt( x, z ) + 0.02, z );
			q.setFromAxisAngle( up, r() * Math.PI );
			const k = 0.6 + r() * 0.8;
			sc.set( k, k * ( 0.8 + r() * 0.5 ), k );
			m.compose( p, q, sc );
			mesh.setMatrixAt( i, m );
			col.setHSL( 0.22 + r() * 0.06, 0.4 + r() * 0.2, 0.42 + r() * 0.14 );
			mesh.setColorAt( i, col );

		}

		mesh.frustumCulled = true;
		mesh.computeBoundingSphere();
		return mesh;

	}

	// Каждый кадр: строим ближние куски (не больше budget за раз), дальние прячем
	update( cam: THREE.Vector3, dt = 0 ) {

		this.time.value += dt;
		if ( ! this.group.visible ) return;
		const c = this.chunk, R = this.radius;
		let built = 0;
		const ci0 = Math.floor( ( cam.x - R ) / c ), ci1 = Math.floor( ( cam.x + R ) / c );
		const cj0 = Math.floor( ( cam.z - R ) / c ), cj1 = Math.floor( ( cam.z + R ) / c );
		// ближние — первыми
		const want: [ number, number, number ][] = [];
		for ( let i = ci0; i <= ci1; i ++ ) for ( let j = cj0; j <= cj1; j ++ ) {

			const dx = Math.max( 0, Math.abs( cam.x - ( i + 0.5 ) * c ) - c / 2 ), dz = Math.max( 0, Math.abs( cam.z - ( j + 0.5 ) * c ) - c / 2 );
			const d = Math.hypot( dx, dz );
			if ( d < R ) want.push( [ d, i, j ] );

		}

		want.sort( ( a, b ) => a[ 0 ] - b[ 0 ] );
		const keep = new Set<string>();
		for ( const [ , i, j ] of want ) {

			const k = i + ',' + j;
			keep.add( k );
			if ( ! this.chunks.has( k ) ) {

				if ( built >= this.budget ) continue;
				const mesh = this.buildChunk( i, j );
				this.chunks.set( k, mesh );
				if ( mesh ) this.group.add( mesh );
				built ++;

			}

			const mesh = this.chunks.get( k );
			if ( mesh ) mesh.visible = true;

		}

		for ( const [ k, mesh ] of this.chunks ) {

			if ( keep.has( k ) ) continue;
			if ( mesh ) {

				// далеко ушли — освобождаем память
				this.group.remove( mesh );
				mesh.dispose();

			}

			this.chunks.delete( k );

		}

	}

	// заполнить всё вокруг сразу (для тестов/скриншотов)
	fill( cam: THREE.Vector3 ) {

		const b = this.budget;
		this.budget = 1000;
		this.update( cam );
		this.budget = b;

	}

	dispose() {

		for ( const mesh of this.chunks.values() ) {

			if ( mesh ) {

				this.group.remove( mesh );
				mesh.dispose();

			}

		}

		this.chunks.clear();
		this.geo.dispose();
		this.mat.map?.dispose();
		this.mat.dispose();

	}

}

// Слои покрытия для карты OSM
export function buildLandcover(
	data: { areas?: WorldArea[]; barriers?: WorldBarrier[] }, hf: HeightField,
	{ anisotropy = 8, buildings = [], roads = [], craters }: { anisotropy?: number; buildings?: BuildingSpec[]; roads?: WorldRoad[]; craters?: CraterUniforms } = {},
) {

	const areas = buildAreas( data.areas || [], hf, anisotropy, craters );
	const fences = buildBarriers( data.barriers || [], hf, anisotropy, craters );

	// Где трава не растёт: дома, дороги, парковки, площадки
	const block = new PolyGrid<{ ring: XZ[]; test: BandedRing }>( 32 );
	for ( const b of buildings ) {

		const [ a, c, d, e ] = bbox( b.outer );
		block.add( { ring: b.outer, test: new BandedRing( b.outer ) }, a, c, d, e );

	}

	for ( const a of data.areas || [] ) {

		if ( a.k === 0 || a.k === 4 || a.k === 6 || a.k === 7 ) continue;
		const ring = pairs( a.o );
		const [ x0, z0, x1, z1 ] = bbox( ring );
		block.add( { ring, test: new BandedRing( a.o ) }, x0, z0, x1, z1 );

	}

	const segs = new PolyGrid<number[]>( 24 );
	for ( const r of roads ) {

		if ( r.k > 3 ) continue;
		const hw = r.w / 2 + 0.4;
		for ( let i = 2; i < r.p.length; i += 2 ) {

			const s = [ r.p[ i - 2 ], r.p[ i - 1 ], r.p[ i ], r.p[ i + 1 ], hw ];
			segs.add( s, Math.min( s[ 0 ], s[ 2 ] ) - hw, Math.min( s[ 1 ], s[ 3 ] ) - hw, Math.max( s[ 0 ], s[ 2 ] ) + hw, Math.max( s[ 1 ], s[ 3 ] ) + hw );

		}

	}

	const blocked = ( x: number, z: number ) => {

		if ( x < hf.minX || x > hf.minX + hf.size || z < hf.minZ || z > hf.minZ + hf.size ) return true;

		for ( const s of segs.near( x, z ) ) {

			const [ ax, az, bx, bz, hw ] = s;
			const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
			const t = Math.max( 0, Math.min( 1, ( ( x - ax ) * dx + ( z - az ) * dz ) / l2 ) );
			if ( Math.hypot( ax + dx * t - x, az + dz * t - z ) < hw ) return true;

		}

		return block.near( x, z ).some( ( p ) => p.test.contains( x, z ) );

	};

	const fields = ( data.areas || [] ).filter( ( a ) => a.k === 0 || a.k === 4 || a.k === 6 || a.k === 7 )
		.map( ( a ) => ( { ring: pairs( a.o ), holes: ( a.h || [] ).map( pairs ), density: a.k === 0 || a.k === 6 ? 0.75 : 0.35 } ) );
	const grass = new GrassField( { fields, blocked, heightAt: ( x: number, z: number ) => hf.at( x, z ) } );
	return { lawns: areas.group, areaMeshes: areas.meshes, fences, grass };

}
