// Самоподписанный сертификат для HTTPS (WebXR в шлеме работает только по https): ECDSA P-256 через WebCrypto,
// сертификат X.509 собирается вручную (DER). Хранится 30 дней в node_modules/.cache — шлему не нужно
// каждый запуск заново подтверждать исключение. Адреса компьютера в локальной сети — в subjectAltName.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DAYS = 30;
const CACHE = path.resolve( 'node_modules/.cache/skystreet/cert.json' );

// ---------- DER ----------
const concat = ( parts: Uint8Array[] ) => {

	const out = new Uint8Array( parts.reduce( ( s, p ) => s + p.length, 0 ) );
	let o = 0;
	for ( const p of parts ) {

		out.set( p, o );
		o += p.length;

	}

	return out;

};
const lenBytes = ( n: number ) => n < 0x80 ? [ n ] : n < 0x100 ? [ 0x81, n ] : [ 0x82, n >> 8, n & 0xff ];
const tlv = ( tag: number, ...parts: Uint8Array[] ) => {

	const body = concat( parts );
	return concat( [ Uint8Array.from( [ tag, ...lenBytes( body.length ) ] ), body ] );

};
const seq = ( ...p: Uint8Array[] ) => tlv( 0x30, ...p );
const set = ( ...p: Uint8Array[] ) => tlv( 0x31, ...p );
const explicit = ( n: number, ...p: Uint8Array[] ) => tlv( 0xa0 + n, ...p );
const octets = ( b: Uint8Array ) => tlv( 0x04, b );
const bits = ( b: Uint8Array ) => tlv( 0x03, Uint8Array.of( 0 ), b );
const utf8 = ( s: string ) => tlv( 0x0c, new TextEncoder().encode( s ) );
const bool = ( v: boolean ) => tlv( 0x01, Uint8Array.of( v ? 0xff : 0 ) );

// Целое без знака: без ведущих нулей, но с нулём впереди, если старший бит занят
function uint( b: Uint8Array ) {

	let i = 0;
	while ( i < b.length - 1 && b[ i ] === 0 ) i ++;
	const v = b.subarray( i );
	return tlv( 0x02, v[ 0 ] & 0x80 ? concat( [ Uint8Array.of( 0 ), v ] ) : v );

}

function oid( s: string ) {

	const [ a, b, ...rest ] = s.split( '.' ).map( Number );
	const out = [ a * 40 + b ];
	for ( const n of rest ) {

		const chunk = [ n & 0x7f ];
		for ( let v = n >>> 7; v; v >>>= 7 ) chunk.unshift( ( v & 0x7f ) | 0x80 );
		out.push( ...chunk );

	}

	return tlv( 0x06, Uint8Array.from( out ) );

}

// UTCTime ГГММДДччммссZ (годы до 2049)
const utcTime = ( d: Date ) => tlv( 0x17, new TextEncoder().encode( d.toISOString().replace( /[-:T]/g, '' ).slice( 2, 14 ) + 'Z' ) );

const pem = ( label: string, der: Uint8Array ) =>
	`-----BEGIN ${label}-----\n${Buffer.from( der ).toString( 'base64' ).replace( /.{64}/g, '$&\n' ).replace( /\n?$/, '\n' )}-----END ${label}-----\n`;

// Адреса IPv4 этого компьютера в локальной сети — по ним заходит шлем
export function lanAddresses() {

	return Object.values( os.networkInterfaces() ).flat()
		.filter( ( a ) => a && a.family === 'IPv4' && ! a.internal )
		.map( ( a ) => a!.address );

}

async function generate( ips: string[] ) {

	const keys = await crypto.subtle.generateKey( { name: 'ECDSA', namedCurve: 'P-256' }, true, [ 'sign', 'verify' ] );
	const spki = new Uint8Array( await crypto.subtle.exportKey( 'spki', keys.publicKey ) );
	const pkcs8 = new Uint8Array( await crypto.subtle.exportKey( 'pkcs8', keys.privateKey ) );
	const name = seq( set( seq( oid( '2.5.4.3' ), utf8( 'Skystreet dev server' ) ) ) );
	const now = Date.now();
	const san = seq(
		tlv( 0x82, new TextEncoder().encode( 'localhost' ) ),
		...[ '127.0.0.1', ...ips ].map( ( ip ) => tlv( 0x87, Uint8Array.from( ip.split( '.' ).map( Number ) ) ) ),
	);
	const ecdsaSha256 = seq( oid( '1.2.840.10045.4.3.2' ) );
	const tbs = seq(
		explicit( 0, uint( Uint8Array.of( 2 ) ) ), // v3
		uint( crypto.getRandomValues( new Uint8Array( 16 ) ) ),
		ecdsaSha256,
		name,
		seq( utcTime( new Date( now - 86400e3 ) ), utcTime( new Date( now + DAYS * 86400e3 ) ) ),
		name,
		spki,
		explicit( 3, seq(
			seq( oid( '2.5.29.19' ), bool( true ), octets( seq() ) ), // basicConstraints: не CA
			seq( oid( '2.5.29.37' ), octets( seq( oid( '1.3.6.1.5.5.7.3.1' ) ) ) ), // extKeyUsage: serverAuth
			seq( oid( '2.5.29.17' ), octets( san ) ),
		) ),
	);
	// WebCrypto отдаёт подпись как r‖s по 32 байта, а в сертификате нужна SEQUENCE { r, s }
	const raw = new Uint8Array( await crypto.subtle.sign( { name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, tbs ) );
	const sig = seq( uint( raw.subarray( 0, 32 ) ), uint( raw.subarray( 32 ) ) );
	const cert = seq( tbs, ecdsaSha256, bits( sig ) );
	return { cert: pem( 'CERTIFICATE', cert ), key: pem( 'PRIVATE KEY', pkcs8 ), ips, expires: now + ( DAYS - 1 ) * 86400e3 };

}

// Сертификат из кэша или новый (если истёк или у компьютера появился новый адрес в сети)
export async function devCertificate() {

	const ips = lanAddresses();
	try {

		const c = JSON.parse( fs.readFileSync( CACHE, 'utf8' ) );
		if ( c.expires > Date.now() && ips.every( ( ip ) => c.ips.includes( ip ) ) ) return { cert: c.cert as string, key: c.key as string };

	} catch {

		// кэша нет — создаём

	}

	const c = await generate( ips );
	fs.mkdirSync( path.dirname( CACHE ), { recursive: true } );
	fs.writeFileSync( CACHE, JSON.stringify( c ) );
	return { cert: c.cert, key: c.key };

}
