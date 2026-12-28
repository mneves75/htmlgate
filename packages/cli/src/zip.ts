import { crc32, deflateRawSync } from "node:zlib";

export const SITE_LIMITS = {
  zipBytes: 10 * 1024 * 1024,
  files: 1000,
  fileBytes: 5 * 1024 * 1024,
  totalBytes: 25 * 1024 * 1024,
  pathBytes: 512,
} as const;

export interface ZipFile {
  path: string;
  data: Uint8Array;
}

const UTF8_NAMES = 0x0800;
const MADE_BY_UNIX = (3 << 8) | 20;
const REGULAR_FILE = (0o100644 << 16) >>> 0;
const DOS_DATE_1980 = (0 << 9) | (1 << 5) | 1;
const ENC = new TextEncoder();

export function writeZip(files: ZipFile[]): Uint8Array {
  const prepared = files.map((f) => {
    const name = ENC.encode(f.path);
    const deflated = deflateRawSync(f.data);
    const method = deflated.length < f.data.length ? 8 : 0;
    const body = method === 8 ? deflated : f.data;
    const crc = crc32(f.data);
    return { name, method, body, crc, size: f.data.length };
  });
  let cdOffset = 0;
  let cdSize = 0;
  for (const e of prepared) {
    cdOffset += 30 + e.name.length + e.body.length;
    cdSize += 46 + e.name.length;
  }
  const zip = new Uint8Array(cdOffset + cdSize + 22);
  const view = new DataView(zip.buffer);
  let localAt = 0;
  let centralAt = cdOffset;
  for (const e of prepared) {
    const offset = localAt;
    view.setUint32(localAt, 0x04034b50, true);
    view.setUint16(localAt + 4, 20, true);
    view.setUint16(localAt + 6, UTF8_NAMES, true);
    view.setUint16(localAt + 8, e.method, true);
    view.setUint16(localAt + 12, DOS_DATE_1980, true);
    view.setUint32(localAt + 14, e.crc, true);
    view.setUint32(localAt + 18, e.body.length, true);
    view.setUint32(localAt + 22, e.size, true);
    view.setUint16(localAt + 26, e.name.length, true);
    zip.set(e.name, localAt + 30);
    zip.set(e.body, localAt + 30 + e.name.length);
    localAt += 30 + e.name.length + e.body.length;

    view.setUint32(centralAt, 0x02014b50, true);
    view.setUint16(centralAt + 4, MADE_BY_UNIX, true);
    view.setUint16(centralAt + 6, 20, true);
    view.setUint16(centralAt + 8, UTF8_NAMES, true);
    view.setUint16(centralAt + 10, e.method, true);
    view.setUint16(centralAt + 14, DOS_DATE_1980, true);
    view.setUint32(centralAt + 16, e.crc, true);
    view.setUint32(centralAt + 20, e.body.length, true);
    view.setUint32(centralAt + 24, e.size, true);
    view.setUint16(centralAt + 28, e.name.length, true);
    view.setUint32(centralAt + 38, REGULAR_FILE, true);
    view.setUint32(centralAt + 42, offset, true);
    zip.set(e.name, centralAt + 46);
    centralAt += 46 + e.name.length;
  }
  const endAt = cdOffset + cdSize;
  view.setUint32(endAt, 0x06054b50, true);
  view.setUint16(endAt + 8, files.length, true);
  view.setUint16(endAt + 10, files.length, true);
  view.setUint32(endAt + 12, cdSize, true);
  view.setUint32(endAt + 16, cdOffset, true);
  return zip;
}
