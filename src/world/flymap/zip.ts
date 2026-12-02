// Чтение ZIP прямо из Blob/File — без библиотек и без загрузки всего файла в память:
// читаем каталог в конце архива, а каждый файл — отдельным срезом. Сжатие: store (0) и deflate (8)
// через DecompressionStream. Работает и в браузере, и в Bun (fs.openAsBlob).

const td = new TextDecoder();
const SIG_EOCD = 0x06054b50, SIG_CD = 0x02014b50, SIG_LOCAL = 0x04034b50;

// Файл в архиве. data — где начинаются его байты (−1: ещё не читали локальный заголовок)
export interface ZipEntry { name: string; method: number; crc: number; csize: number; size: number; off: number; data: number }
export type ZipIndex = Map<string, ZipEntry>;

async function view( blob: Blob, start: number, end: number ) {

	return new DataView( await blob.slice( start, end ).arrayBuffer() );

}

// Каталог архива: Map имя → { name, method, csize, size, crc, off }
export async function readZipIndex( blob: Blob ): Promise<ZipIndex> {

	const size = blob.size;
	if ( size < 22 ) throw new Error( 'файл слишком маленький — это не ZIP' );
	const tailLen = Math.min( size, 22 + 65535 );
	const tail = await view( blob, size - tailLen, size );
	let e = - 1;
	for ( let i = tail.byteLength - 22; i >= 0; i -- ) if ( tail.getUint32( i, true ) === SIG_EOCD ) {

		e = i;
		break;

	}

	if ( e < 0 ) throw new Error( 'это не ZIP-архив (.flymap — это ZIP)' );
	const count = tail.getUint16( e + 10, true );
	const cdSize = tail.getUint32( e + 12, true ), cdOff = tail.getUint32( e + 16, true );
	if ( count === 0xffff || cdOff === 0xffffffff || cdSize === 0xffffffff ) throw new Error( 'ZIP64 (больше 4 ГБ) не поддерживается' );
	if ( cdOff + cdSize > size ) throw new Error( 'архив обрезан — докачай файл заново' );
	const cd = await view( blob, cdOff, cdOff + cdSize );
	const entries: ZipIndex = new Map();
	let p = 0;
	for ( let k = 0; k < count; k ++ ) {

		if ( p + 46 > cd.byteLength || cd.getUint32( p, true ) !== SIG_CD ) throw new Error( 'повреждён каталог ZIP' );
		const flags = cd.getUint16( p + 8, true );
		const n = cd.getUint16( p + 28, true ), x = cd.getUint16( p + 30, true ), c = cd.getUint16( p + 32, true );
		const name = td.decode( new Uint8Array( cd.buffer, cd.byteOffset + p + 46, n ) );
		if ( flags & 1 ) throw new Error( `файл ${name} зашифрован — так нельзя` );
		if ( ! name.endsWith( '/' ) ) {

			entries.set( name, {
				name,
				method: cd.getUint16( p + 10, true ),
				crc: cd.getUint32( p + 16, true ),
				csize: cd.getUint32( p + 20, true ),
				size: cd.getUint32( p + 24, true ),
				off: cd.getUint32( p + 42, true ),
				data: - 1,
			} );

		}

		p += 46 + n + x + c;

	}

	return entries;

}

async function dataStart( blob: Blob, en: ZipEntry ) {

	if ( en.data >= 0 ) return en.data;
	const h = await view( blob, en.off, en.off + 30 );
	if ( h.getUint32( 0, true ) !== SIG_LOCAL ) throw new Error( `повреждён заголовок ${en.name}` );
	en.data = en.off + 30 + h.getUint16( 26, true ) + h.getUint16( 28, true );
	return en.data;

}

// Содержимое файла как Blob (несжатые — просто срез, без копирования)
export async function entryBlob( blob: Blob, en: ZipEntry, type = '' ): Promise<Blob> {

	const s = await dataStart( blob, en );
	const raw = blob.slice( s, s + en.csize, type );
	if ( en.method === 0 ) return raw;
	return new Blob( [ await inflate( raw, en ) ], { type } );

}

// Содержимое файла как байты
export async function entryBytes( blob: Blob, en: ZipEntry ): Promise<Uint8Array<ArrayBuffer>> {

	const s = await dataStart( blob, en );
	const raw = blob.slice( s, s + en.csize );
	if ( en.method === 0 ) return new Uint8Array( await raw.arrayBuffer() );
	return inflate( raw, en );

}

async function inflate( raw: Blob, en: ZipEntry ) {

	if ( en.method !== 8 ) throw new Error( `${en.name}: метод сжатия ${en.method} не поддерживается (только store и deflate)` );
	const out = new Uint8Array( await new Response( raw.stream().pipeThrough( new DecompressionStream( 'deflate-raw' ) ) ).arrayBuffer() );
	if ( out.length !== en.size ) throw new Error( `${en.name}: распаковалось ${out.length} байт вместо ${en.size}` );
	return out;

}
