// A ZIP made in the browser, files stored as they are (PNG is already compressed). No dependency.
const TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export const crc32 = (bytes: Uint8Array): number => {
  let c = ~0;
  for (const b of bytes) c = TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return ~c >>> 0;
};

export async function zip(files: readonly (readonly [name: string, data: Blob | string])[], when = new Date()): Promise<Blob> {
  const text = new TextEncoder();
  const out: BlobPart[] = [], directory: BlobPart[] = [];
  let offset = 0, size = 0;
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = (Math.max(0, when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  for (const [name, data] of files) {
    const bytes = typeof data === 'string' ? text.encode(data) : new Uint8Array(await data.arrayBuffer());
    const named = text.encode(name);
    const crc = crc32(bytes);
    const header = (central: boolean): Uint8Array<ArrayBuffer> => {
      const view = new DataView(new ArrayBuffer(central ? 46 : 30));
      let at = 0;
      const two = (v: number) => { view.setUint16(at, v, true); at += 2; };
      const four = (v: number) => { view.setUint32(at, v, true); at += 4; };
      four(central ? 0x02014b50 : 0x04034b50);
      if (central) two(20);
      two(20); two(0x0800); two(0); two(time); two(date);
      four(crc); four(bytes.length); four(bytes.length);
      two(named.length); two(0);
      if (central) { two(0); two(0); two(0); four(0); four(offset); }
      return new Uint8Array(view.buffer as ArrayBuffer);
    };
    const local = header(false);
    directory.push(header(true), named);
    size += 46 + named.length;
    out.push(local, named, bytes);
    offset += local.length + named.length + bytes.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...out, ...directory, end.buffer as ArrayBuffer], { type: 'application/zip' });
}
