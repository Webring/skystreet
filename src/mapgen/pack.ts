import { MANIFEST, validateManifest, type Manifest } from '../world/flymap/format.ts';

const CRC_TABLE = ( () => {

	const t = new Uint32Array( 256 );
	for ( let n = 0; n < 256; n ++ ) {

		let c = n;
		for ( let k = 0; k < 8; k ++ ) c = c & 1 ? 0xedb88320 ^ ( c >>> 1 ) : c >>> 1;
		t[ n ] = c >>> 0;

	}

	return t;

} )();

export function crc32( data: Uint8Array ) {

	let c = 0xffffffff;
	for ( let i = 0; i < data.length; i ++ ) c = CRC_TABLE[ ( c ^ data[ i ] ) & 0xff ] ^ ( c >>> 8 );
	return ( c ^ 0xffffffff ) >>> 0;

}

async function deflateRaw( data: Uint8Array ) {

	const stream = new Blob( [ data as Uint8Array<ArrayBuffer> ] ).stream().pipeThrough( new CompressionStream( 'deflate-raw' ) );
	return new Uint8Array( await new Response( stream ).arrayBuffer() );

}

function dosTime( d: Date ) {

	return {
		time: ( d.getHours() << 11 ) | ( d.getMinutes() << 5 ) | ( d.getSeconds() >> 1 ),
		date: ( ( d.getFullYear() - 1980 ) << 9 ) | ( ( d.getMonth() + 1 ) << 5 ) | d.getDate(),
	};

}

const isImage = ( name: string ) => /\.(jpe?g|png|webp|ktx2|basis)$/i.test( name );

export async function packFlymap( manifest: Manifest, files: Map<string, Uint8Array> ): Promise<Blob> {

	const { errors } = validateManifest( manifest, new Set( [ MANIFEST, ...files.keys() ] ) );
	if ( errors.length ) throw new Error( 'manifest не по формату:\n  ' + errors.join( '\n  ' ) );
	const enc = new TextEncoder();
	const stamp = dosTime( new Date() );
	const entries: [ string, Uint8Array ][] = [ [ MANIFEST, enc.encode( JSON.stringify( manifest, null, '\t' ) ) ], ...files ];
	const parts: Uint8Array[] = [];
	const central: { name: Uint8Array; method: number; crc: number; csize: number; size: number; off: number }[] = [];
	let offset = 0;
	for ( const [ name, raw ] of entries ) {

		if ( name.startsWith( '/' ) || name.includes( '..' ) || name.includes( '\\' ) ) throw new Error( `плохой путь ${name}` );
		const crc = crc32( raw );
		let method = 0, out = raw;
		if ( ! isImage( name ) ) {

			const d = await deflateRaw( raw );
			if ( d.length < raw.length ) {

				method = 8;
				out = d;

			}

		}

		const nameBuf = enc.encode( name );
		const head = new DataView( new ArrayBuffer( 30 ) );
		head.setUint32( 0, 0x04034b50, true );
		head.setUint16( 4, 20, true );
		head.setUint16( 6, 0x0800, true );
		head.setUint16( 8, method, true );
		head.setUint16( 10, stamp.time, true );
		head.setUint16( 12, stamp.date, true );
		head.setUint32( 14, crc, true );
		head.setUint32( 18, out.length, true );
		head.setUint32( 22, raw.length, true );
		head.setUint16( 26, nameBuf.length, true );
		central.push( { name: nameBuf, method, crc, csize: out.length, size: raw.length, off: offset } );
		parts.push( new Uint8Array( head.buffer ), nameBuf, out );
		offset += 30 + nameBuf.length + out.length;

	}

	const cdOff = offset;
	for ( const c of central ) {

		const h = new DataView( new ArrayBuffer( 46 ) );
		h.setUint32( 0, 0x02014b50, true );
		h.setUint16( 4, 20, true );
		h.setUint16( 6, 20, true );
		h.setUint16( 8, 0x0800, true );
		h.setUint16( 10, c.method, true );
		h.setUint16( 12, stamp.time, true );
		h.setUint16( 14, stamp.date, true );
		h.setUint32( 16, c.crc, true );
		h.setUint32( 20, c.csize, true );
		h.setUint32( 24, c.size, true );
		h.setUint16( 28, c.name.length, true );
		h.setUint32( 42, c.off, true );
		parts.push( new Uint8Array( h.buffer ), c.name );
		offset += 46 + c.name.length;

	}

	const e = new DataView( new ArrayBuffer( 22 ) );
	e.setUint32( 0, 0x06054b50, true );
	e.setUint16( 8, central.length, true );
	e.setUint16( 10, central.length, true );
	e.setUint32( 12, offset - cdOff, true );
	e.setUint32( 16, cdOff, true );
	parts.push( new Uint8Array( e.buffer ) );
	return new Blob( parts as Uint8Array<ArrayBuffer>[], { type: 'application/zip' } );

}
