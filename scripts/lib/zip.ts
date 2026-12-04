// Запись ZIP для пакетов .flymap (Bun, без зависимостей). Файлы пишутся сразу на диск, в памяти — только каталог.
// Картинки — без сжатия (store: они уже сжаты, а игра читает их срезом без копирования), остальное — deflate.
import fs from 'node:fs';
import zlib from 'node:zlib';

const LIMIT = 0xfffffff0; // без ZIP64: архив до 4 ГБ

// Фиксированная DOS-метка 1980-01-01 00:00:00 — чтобы повторная упаковка одних и тех же файлов
// давала байт-в-байт одинаковый архив и стабильный SHA-256 (важно для каталогов и кэша CDN).
const FIXED_STAMP = { time: 0, date: ( 1 << 5 ) | 1 };

function dosTime( d: Date ) {

	return {
		time: ( d.getUTCHours() << 11 ) | ( d.getUTCMinutes() << 5 ) | ( d.getUTCSeconds() >> 1 ),
		date: ( ( d.getUTCFullYear() - 1980 ) << 9 ) | ( ( d.getUTCMonth() + 1 ) << 5 ) | d.getUTCDate(),
	};

}

export const isImage = ( name: string ) => /\.(jpe?g|png|webp|ktx2|basis)$/i.test( name );

interface CentralEntry { nameBuf: Buffer; method: number; crc: number; csize: number; size: number; off: number }

export class ZipWriter {

	file: string;
	fd: number;
	offset: number;
	central: CentralEntry[];
	names: Set<string>;
	stamp: { time: number; date: number };

	constructor( file: string, date?: Date ) {

		this.file = file;
		this.fd = fs.openSync( file, 'w' );
		this.offset = 0;
		this.central = [];
		this.names = new Set();
		this.stamp = date ? dosTime( date ) : FIXED_STAMP;

	}

	write( buf: Uint8Array ) {

		fs.writeSync( this.fd, buf );
		this.offset += buf.length;

	}

	// data — Buffer/Uint8Array/строка. store: true — без сжатия (по умолчанию для картинок)
	add( name: string, data: Uint8Array | string, { store = isImage( name ) }: { store?: boolean } = {} ) {

		if ( this.names.has( name ) ) throw new Error( `в архиве уже есть ${name}` );
		if ( name.startsWith( '/' ) || name.includes( '..' ) || name.includes( '\\' ) ) throw new Error( `плохой путь ${name}` );
		this.names.add( name );
		const raw = Buffer.isBuffer( data ) ? data : Buffer.from( data );
		const crc = zlib.crc32( raw );
		let method = 0, out = raw;
		if ( ! store ) {

			const d = zlib.deflateRawSync( raw, { level: 9 } );
			if ( d.length < raw.length ) {

				method = 8;
				out = d;

			}

		}

		if ( this.offset + out.length + 1024 > LIMIT ) throw new Error( 'архив больше 4 ГБ — раздели карту' );
		const nameBuf = Buffer.from( name, 'utf8' );
		const head = Buffer.alloc( 30 );
		head.writeUInt32LE( 0x04034b50, 0 );
		head.writeUInt16LE( 20, 4 ); // версия для распаковки 2.0
		head.writeUInt16LE( 0x0800, 6 ); // имена в UTF-8
		head.writeUInt16LE( method, 8 );
		head.writeUInt16LE( this.stamp.time, 10 );
		head.writeUInt16LE( this.stamp.date, 12 );
		head.writeUInt32LE( crc, 14 );
		head.writeUInt32LE( out.length, 18 );
		head.writeUInt32LE( raw.length, 22 );
		head.writeUInt16LE( nameBuf.length, 26 );
		head.writeUInt16LE( 0, 28 );
		this.central.push( { nameBuf, method, crc, csize: out.length, size: raw.length, off: this.offset } );
		this.write( head );
		this.write( nameBuf );
		this.write( out );

	}

	addFile( name: string, path: string, opts?: { store?: boolean } ) {

		this.add( name, fs.readFileSync( path ), opts );

	}

	close() {

		const cdOff = this.offset;
		for ( const c of this.central ) {

			const h = Buffer.alloc( 46 );
			h.writeUInt32LE( 0x02014b50, 0 );
			h.writeUInt16LE( 20, 4 );
			h.writeUInt16LE( 20, 6 );
			h.writeUInt16LE( 0x0800, 8 );
			h.writeUInt16LE( c.method, 10 );
			h.writeUInt16LE( this.stamp.time, 12 );
			h.writeUInt16LE( this.stamp.date, 14 );
			h.writeUInt32LE( c.crc, 16 );
			h.writeUInt32LE( c.csize, 20 );
			h.writeUInt32LE( c.size, 24 );
			h.writeUInt16LE( c.nameBuf.length, 28 );
			h.writeUInt32LE( c.off, 42 );
			this.write( h );
			this.write( c.nameBuf );

		}

		const cdSize = this.offset - cdOff;
		if ( this.central.length > 0xfffe ) throw new Error( 'больше 65 534 файлов — нужен ZIP64, уменьши число тайлов' );
		const e = Buffer.alloc( 22 );
		e.writeUInt32LE( 0x06054b50, 0 );
		e.writeUInt16LE( this.central.length, 8 );
		e.writeUInt16LE( this.central.length, 10 );
		e.writeUInt32LE( cdSize, 12 );
		e.writeUInt32LE( cdOff, 16 );
		this.write( e );
		fs.closeSync( this.fd );
		return this.offset;

	}

}
