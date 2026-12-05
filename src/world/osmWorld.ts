import * as THREE from 'three';
import { CollisionWorld } from '../physics/collision.ts';
import { HeightField } from '../physics/heightfield.ts';
import { type BuildingSpec, type XZ } from './buildings.ts';
import { ROOF_COLORS, HOUSE_ROOF_COLORS } from '../render/materials.ts';
import { chooseZoom, imagerySources, loadGroundImagery } from './imagery.ts';
import { GroundDetail, TerrainCuller, terrainGeometry } from './groundDetail.ts';
import { createCraterUniforms, createWorldEditors } from './crater.ts';
import { AREA_TYPES, areaType, makeTintable, setTint } from './landcover.ts';
import { WorldChunks } from './worldChunks.ts';
import type { Flymap } from './flymap/package.ts';
import type { WorldBuilding, WorldData, WorldRoad } from './flymap/format.ts';
import { decodeTerrainQ16, decodeWorld, scatterTrees } from './flymap/binary.ts';
import type { GameWorld, Runway } from './world.ts';

const _rayOrigin = new THREE.Vector3();
const _rayDown = new THREE.Vector3( 0, - 1, 0 );

const pairs = ( flat: number[] ) => {

	const r: XZ[] = [];
	for ( let i = 0; i < flat.length; i += 2 ) r.push( [ flat[ i ], flat[ i + 1 ] ] );
	return r;

};

// Подготовленные данные карты (scripts/build-osm-map.ts) → здания на рельефе.
// Это чистая функция без браузера — её же гоняют тесты.
export function prepareOsmBuildings( data: { buildings: WorldBuilding[] }, hf: HeightField ) {

	return data.buildings.map( ( b, i ): BuildingSpec => {

		const outer = pairs( b.o );
		const holes = ( b.h || [] ).map( pairs );
		let gmin = Infinity;
		for ( const [ x, z ] of outer ) gmin = Math.min( gmin, hf.at( x, z ) );
		const minH = b.b || 0;
		const floorH = THREE.MathUtils.clamp( ( b.t - 0.8 ) / Math.max( 1, b.l ), 2.6, 5 );
		const h = ( i * 2654435761 ) >>> 0;
		return {
			outer,
			holes,
			ground: gmin,
			base: minH > 0 ? gmin + minH : gmin - 1.5, // стены уходят в землю — на склонах нет щелей
			top: gmin + b.t,
			floorH,
			style: b.s,
			color: b.c,
			roofColor: b.s === 5 ? HOUSE_ROOF_COLORS[ h % HOUSE_ROOF_COLORS.length ] : ROOF_COLORS[ h % ROOF_COLORS.length ],
			hanging: minH > 0,
			name: b.n,
		};

	} );

}

// Где самолёту разбегаться: точки на прямых участках широких улиц и направления вдоль них.
// Длину чистой полосы проверяет VehicleManager лучами (дома, рельеф).
export function runwayHints( roads: WorldRoad[] ) {

	const out: Runway[] = [];
	for ( const r of roads ) {

		if ( r.k > 1 || r.w < 6 ) continue;
		const p = r.p;
		let acc = 0;
		for ( let i = 2; i < p.length; i += 2 ) {

			const dx = p[ i ] - p[ i - 2 ], dz = p[ i + 1 ] - p[ i - 1 ];
			const len = Math.hypot( dx, dz );
			if ( len < 1 ) continue;
			// не чаще, чем раз в 40 м вдоль дороги, в обе стороны
			for ( let s = - acc; s < len; s += 40 ) {

				if ( s < 0 ) continue;
				const x = p[ i - 2 ] + dx * ( s / len ), z = p[ i - 1 ] + dz * ( s / len );
				out.push( { x, z, dx: dx / len, dz: dz / len }, { x, z, dx: - dx / len, dz: - dz / len } );

			}

			acc = ( acc + len ) % 40;

		}

	}

	return out;

}

export function osmHeightField( data: { terrain: { minX: number; minZ: number; size: number; res: number; heights: ArrayLike<number> } } ) {

	const t = data.terrain;
	return new HeightField( t.minX, t.minZ, t.size, t.res, Float32Array.from( t.heights ) );

}

// «Юбка» до горизонта: плоскость с вырезом под карту + стенки от края рельефа вниз, чтобы мир не обрывался
export function terrainSkirt( hf: HeightField ) {

	const { res, data, minX, minZ, size } = hf;
	let lo = Infinity;
	const edge: [ number, number ][] = [];
	for ( let i = 0; i < res; i ++ ) edge.push( [ i, 0 ] );
	for ( let j = 1; j < res; j ++ ) edge.push( [ res - 1, j ] );
	for ( let i = res - 2; i >= 0; i -- ) edge.push( [ i, res - 1 ] );
	for ( let j = res - 2; j > 0; j -- ) edge.push( [ 0, j ] );
	for ( const [ i, j ] of edge ) lo = Math.min( lo, data[ j * res + i ] );
	const y = lo - 2;

	const far = Math.max( 20000, size * 0.6 + 15000 );
	const cx = minX + size / 2, cz = minZ + size / 2;
	const outer = new THREE.Shape( [ [ - far, - far ], [ far, - far ], [ far, far ], [ - far, far ] ].map( ( [ x, z ] ) => new THREE.Vector2( cx + x, cz + z ) ) );
	outer.holes.push( new THREE.Path( [ [ minX, minZ ], [ minX, minZ + size ], [ minX + size, minZ + size ], [ minX + size, minZ ] ].map( ( [ x, z ] ) => new THREE.Vector2( x, z ) ) ) );
	const plane = new THREE.ShapeGeometry( outer );
	// Shape в XY → кладём в XZ (y → z)
	const pp = plane.attributes.position;
	for ( let i = 0; i < pp.count; i ++ ) pp.setXYZ( i, pp.getX( i ), y, pp.getY( i ) );
	plane.computeVertexNormals();
	if ( plane.attributes.normal.getY( 0 ) < 0 ) {

		const idx = plane.index!.array;
		for ( let i = 0; i < idx.length; i += 3 ) [ idx[ i + 1 ], idx[ i + 2 ] ] = [ idx[ i + 2 ], idx[ i + 1 ] ];
		plane.computeVertexNormals();

	}

	// стенки по периметру
	const pos: number[] = [];
	for ( let k = 0; k < edge.length; k ++ ) {

		const [ i0, j0 ] = edge[ k ], [ i1, j1 ] = edge[ ( k + 1 ) % edge.length ];
		const x0 = minX + i0 * hf.step, z0 = minZ + j0 * hf.step, x1 = minX + i1 * hf.step, z1 = minZ + j1 * hf.step;
		const h0 = data[ j0 * res + i0 ], h1 = data[ j1 * res + i1 ];
		pos.push( x0, h0, z0, x1, y, z1, x1, h1, z1, x0, h0, z0, x0, y, z0, x1, y, z1 );

	}

	const walls = new THREE.BufferGeometry();
	walls.setAttribute( 'position', new THREE.Float32BufferAttribute( pos, 3 ) );
	walls.computeVertexNormals();
	const mat = new THREE.MeshLambertMaterial( { color: 0x6f7563, side: THREE.DoubleSide } );
	const g = new THREE.Group();
	g.add( new THREE.Mesh( plane, mat ), new THREE.Mesh( walls, mat ) );
	g.name = 'skirt';
	return g;

}

// Данные карты из пакета .flymap в виде, который ждут строители (здания, дороги, газоны, деревья).
// Без браузера — это же читают тесты.
export async function readPackageData(
	pkg: Pick<Flymap, 'manifest' | 'json' | 'bytes'>,
	{ scatter = true }: { scatter?: boolean } = {},
) {

	const m = pkg.manifest, b = m.bounds;
	let w: WorldData;
	let proceduralTrees = false;
	if ( m.world.encoding === 'bin' ) {

		const decoded = decodeWorld( await pkg.bytes( m.world.path ) );
		w = decoded.data;
		proceduralTrees = decoded.proceduralTrees;
		if ( scatter && decoded.proceduralTrees ) w.trees = scatterTrees( w.areas || [], w.buildings || [], b, w.trees || [] );

	} else {

		w = await pkg.json<WorldData>( m.world.path );

	}

	let res = 2, heights = new Float32Array( 4 );
	if ( m.terrain ) {

		res = m.terrain.res;
		const bytes = await pkg.bytes( m.terrain.path );
		if ( m.terrain.encoding === 'q16d' ) {

			heights = decodeTerrainQ16( bytes, res );

		} else {

			if ( bytes.byteLength !== res * res * 4 ) throw new Error( `${m.terrain.path}: ${bytes.byteLength} байт, а для сетки ${res}×${res} нужно ${res * res * 4}` );
			heights = new Float32Array( bytes.buffer, bytes.byteOffset, res * res );

		}

	}

	return {
		buildings: [] as WorldBuilding[], roads: [] as WorldRoad[], junctions: [] as number[], crossings: [] as number[], barriers: [], areas: [], trees: [] as number[],
		...w,
		proceduralTrees,
		id: m.id,
		name: m.title,
		terrain: { minX: b.minX, minZ: b.minZ, size: b.size, res, heights },
		spawn: { x: 0, z: 0, building: - 1, ...m.spawn },
		attribution: m.attribution || '',
	};

}

// Мир из пакета .flymap: здания, дороги, газоны, заборы, деревья, рельеф, спутник (стриминг по чанкам)
export type PackageData = Awaited<ReturnType<typeof readPackageData>>;

export async function createPackageWorld(
	pkg: Flymap,
	{ anisotropy = 8, onProgress, imageryMaxSize = 4096, nearDetail = true }: {
		anisotropy?: number;
		onProgress?: ( msg: string ) => void;
		imageryMaxSize?: number;
		nearDetail?: boolean;
	} = {},
): Promise<GameWorld> {

	onProgress?.( 'Читаю карту…' );
	const data = await readPackageData( pkg, { scatter: false } );

	const hf = osmHeightField( data );
	const blds = prepareOsmBuildings( data, hf );
	const s = data.spawn;
	const sb = s.building >= 0 ? blds[ s.building ] : null;
	const spawn = new THREE.Vector3( s.x, sb ? sb.top + 0.05 : hf.at( s.x, s.z ), s.z );

	const group = new THREE.Group();
	const craters = createCraterUniforms();
	const collision = new CollisionWorld();
	collision.ground = hf;
	collision.bounds = { minX: hf.minX + 10, maxX: hf.minX + hf.size - 10, minZ: hf.minZ + 10, maxZ: hf.minZ + hf.size - 10, maxY: 1500 };

	onProgress?.( `Строю ${blds.length} зданий…` );

	// Рельеф: если в пакете есть спутник подробнее подложки — кусками с подробной текстурой у камеры
	const groundMat = makeTintable( new THREE.MeshLambertMaterial( { color: 0x7d8471 } ), craters );
	const sources = imagerySources( pkg );
	const frame = pkg.frame;
	const fogFar = 2600;
	const fine = sources.find( ( src ) => frame.metersPerPixel( src.maxzoom, src.tileSize ) * imageryMaxSize < hf.size * 0.9 );
	let detail: GroundDetail | null = null, culler: TerrainCuller | null = null, terrain: THREE.Mesh;
	if ( fine ) {

		detail = new GroundDetail( {
			hf,
			baseMat: groundMat,
			src: fine,
			frame,
			anisotropy,
			overviewZoom: chooseZoom( fine, frame, hf.size, imageryMaxSize ),
			fogFar: fogFar + 150,
		} );
		detail.regroup( spawn );
		terrain = detail.mesh;

	} else if ( hf.res > 129 || hf.size > 3000 ) {

		culler = new TerrainCuller( hf, groundMat, fogFar + 150 );
		culler.update( spawn );
		terrain = culler.mesh;

	} else {

		terrain = new THREE.Mesh( terrainGeometry( hf, 1 ), groundMat );
		terrain.name = 'terrain';

	}

	group.add( terrain );
	group.add( terrainSkirt( hf ) );

	onProgress?.( 'Прокладываю дороги…' );
	onProgress?.( 'Газоны, заборы, трава…' );
	onProgress?.( 'Сажаю деревья…' );

	const bounds = { minX: hf.minX, minZ: hf.minZ, size: hf.size };
	const chunks = new WorldChunks( {
		data,
		buildings: blds,
		hf,
		bounds,
		collision,
		proceduralTrees: data.proceduralTrees,
		nearDetail,
		anisotropy,
		craters,
		spawn: [ spawn.x, spawn.z ],
		onBuildingCountChange: ( n ) => ( world.buildingCount = n ),
	} );
	group.add(
		chunks.buildingGroup,
		chunks.roadsGroup,
		chunks.lawnsGroup,
		chunks.fencesGroup,
		chunks.grass.group,
		chunks.trees.group,
	);

	// Слои, которые можно выключить в настройках (физику они не трогают)
	const layers: Record<string, THREE.Object3D> = {
		roads: chunks.roadsGroup,
		lawns: chunks.lawnsGroup,
		grass: chunks.grass.group,
		fences: chunks.fencesGroup,
		trees: chunks.trees.group,
	};

	const presentAreas = new Set<string>();
	for ( const a of data.areas || [] ) {

		const t = areaType( a );
		if ( AREA_TYPES[ t ] ) presentAreas.add( t );

	}

	// Спутник догружается в фоне: из пакета или из сети (первый источник, который ответил)
	const imagery: { source: string | null; zoom: number | null } = { source: null, zoom: null }; // что легло подложкой (для статуса и автотестов)
	let satTexture: THREE.Texture | null = null, satOn = true, disposed = false;
	const satReadyCbs: ( () => void )[] = [];
	const imageryPromise = sources.length ? loadGroundImagery( sources, frame, bounds, {
		maxPx: imageryMaxSize,
		anisotropy,
		onProgress: ( f ) => onProgress?.( `Спутник: ${Math.round( f * 100 )}%` ),
	} ).then( ( got ) => {

		if ( disposed ) {

			got?.texture?.dispose();
			return null;

		}

		if ( ! got ) throw new Error( 'ни один источник спутника не ответил' );
		imagery.source = got.source.kind;
		imagery.zoom = got.z;
		satTexture = got.texture;
		for ( const cb of satReadyCbs ) cb();
		satReadyCbs.length = 0;
		if ( ! satOn ) return got.texture;
		groundMat.map = got.texture;
		groundMat.color.set( 0xffffff );
		groundMat.needsUpdate = true;
		chunks.setAreaSatellite( got.texture ); // газоны издалека берут рисунок со снимка
		return got.texture;

	} ).catch( ( e ) => console.warn( 'Спутниковая подложка не загрузилась', e ) ) : Promise.resolve( null );

	const imageryNote = sources.map( ( src ) => src.attribution ).filter( Boolean )[ 0 ];
	const world: GameWorld = {
		id: data.id,
		name: data.name,
		group,
		layers,
		setLayer( name, on ) {

			if ( name === 'imagery' ) {

				satOn = on;
				groundMat.map = on ? satTexture : null;
				groundMat.color.set( on && satTexture ? 0xffffff : 0x7d8471 );
				groundMat.needsUpdate = true;
				chunks.setAreaSatellite( on ? satTexture : null );
				detail?.setEnabled( on );
				return;

			}

			if ( name === 'nearDetail' ) {

				chunks.setNearDetail( on );
				return;

			}

			if ( layers[ name ] ) layers[ name ].visible = on;

		},
		// Цвет и прозрачность участков по типам; 'ground' — оттенок земли (спутника), opacity = сила
		setAreaStyle( type, color, opacity ) {

			if ( type === 'ground' ) setTint( groundMat, color, opacity );
			else chunks.setAreaStyle( type, color, opacity );

		},
		areaTypes: [ ...presentAreas ],
		update( cam, dt ) {

			chunks.update( cam, dt );
			world.treeCount = chunks.trees.count;
			detail?.update( cam, dt );
			culler?.update( cam );

		},
		dispose() {

			disposed = true;
			satReadyCbs.length = 0;
			detail?.dispose();
			chunks.dispose();

		},
		grass: chunks.grass,
		trees: chunks.trees,
		detail,
		imagery,
		data, // разобранные слои карты (для автотестов и инструментов)
		manifest: pkg.manifest,
		runways: runwayHints( data.roads || [] ),
		collision,
		bounds: { minX: collision.bounds.minX, maxX: collision.bounds.maxX, minZ: collision.bounds.minZ, maxZ: collision.bounds.maxZ },
		spawn,
		spawnYaw: data.spawn.yaw || 0,
		fog: { color: 0xc8dcef, near: 400, far: fogFar },
		attribution: [ data.attribution, imageryNote && ! data.attribution.includes( imageryNote ) ? imageryNote : '' ].filter( Boolean ).join( ' · ' ),
		imageryPromise,
		buildingCount: blds.length,
		roadCount: ( data.roads || [] ).length,
		treeCount: chunks.trees.count,
		spawnName: sb?.name,
		mapData: {
			bounds,
			buildings: blds.map( ( b ) => ( { outer: b.outer, height: Math.max( 0, b.top - b.ground ), name: b.name } ) ),
			roads: ( data.roads || [] ).map( ( r ) => ( { points: r.p, width: r.w, kind: r.k } ) ),
			areas: ( data.areas || [] ).map( ( a ) => ( { outer: a.o, type: areaType( a ) } ) ),
			getSatelliteCanvas: () => ( satTexture?.image as HTMLCanvasElement | null ) ?? null,
			onSatelliteReady: ( cb ) => {

				if ( disposed ) return;
				if ( satTexture ) cb();
				else satReadyCbs.push( cb );

			},
		},
		ensureCollisionAt: ( x, z ) => chunks.ensureCollisionAt( x, z ),
		surfaceHeightAt( x, z ) {

			let y = chunks.surfaceHeightAt( x, z );
			if ( collision.meshes.size ) {

				_rayOrigin.set( x, Math.max( y + 100, 1400 ), z );
				const hit = collision.raycast( _rayOrigin, _rayDown, 3000 );
				if ( hit && hit.point.y > y ) y = hit.point.y;

			}

			return y;

		},
		...createWorldEditors( {
			group,
			collision,
			buildings: blds,
			buildingGroup: chunks.buildingGroup,
			buildingCollision: null,
			trees: chunks.trees,
			grass: chunks.grass,
			craters,
			anisotropy,
			onBuildingCountChange: ( n ) => ( world.buildingCount = n ),
			removeBuildings: ( x, z, radius ) => chunks.removeBuildingsInRadius( x, z, radius ),
		} ),
	};
	return world;

}
