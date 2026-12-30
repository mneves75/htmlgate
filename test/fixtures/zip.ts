import { crc32, deflateRawSync } from "node:zlib";

/** What a zip says of an entry. A test that wants a zip no tool would write says something else than what is true. */
interface Said {
  path: string | Uint8Array;
  flags: number;
  crc: number;
  csize: number;
  size: number;
  extra: Uint8Array;
}
export interface ZipFile extends Partial<Said> {
  path: string | Uint8Array;
  data?: string | Uint8Array;
  method?: number;
  mode?: number;
  madeBy?: number;
  disk?: number;
  /** Changes the bytes that are stored. */
  stored?: (bytes: Buffer) => Uint8Array;
  /** What only the entry's own header says. */
  local?: Partial<Said>;
  /** Has no bytes of its own: its record names the last this many of the entry before it. */
  last?: number;
}

/** From the version of the format to the length of the extra field, which an entry's own header and its record both have. */
function fields({ path, flags, crc, csize, size, extra }: Said, method: number): Buffer {
  const both = Buffer.alloc(26);
  for (const [at, value] of [[0, 20], [2, flags], [4, method], [8, 0x21], [22, Buffer.from(path).length], [24, extra.length]] as const) both.writeUInt16LE(value, at);
  for (const [at, value] of [[10, crc], [14, csize], [18, size]] as const) both.writeUInt32LE(value, at);
  return both;
}

/** A zip of these files as `zip -r` writes one: names in UTF-8, each file deflated where that is smaller. */
export function writeZip(files: ZipFile[], { before = "", between = "", comment = "", count = files.length }: { before?: string; between?: string; comment?: string | Uint8Array; count?: number } = {}): Uint8Array {
  const parts: Uint8Array[] = [Buffer.from(before)];
  const directory: Uint8Array[] = [];
  const length = (some: Uint8Array[]) => some.reduce((sum, part) => sum + part.length, 0);
  for (const file of files) {
    const data = Buffer.from(file.data ?? "");
    const deflated = deflateRawSync(data);
    const method = file.method ?? (deflated.length < data.length ? 8 : 0);
    const stored = (file.stored ?? ((bytes) => bytes))(method === 8 ? deflated : data);
    const said: Said = { flags: 0x0800, crc: crc32(data), csize: stored.length, size: data.length, extra: new Uint8Array(), ...file };
    const own = { ...said, ...file.local };
    const start = length(parts) - (file.last ?? 0);
    if (!file.last) parts.push(Buffer.from("PK\x03\x04", "latin1"), fields(own, method), Buffer.from(own.path), own.extra, stored);
    const rest = Buffer.alloc(14);
    rest.writeUInt16LE(file.disk ?? 0, 2);
    rest.writeUInt16LE(file.mode ?? 0o100644, 8);
    rest.writeUInt32LE(start, 10);
    directory.push(Buffer.from("PK\x01\x02", "latin1"), Buffer.of(20, file.madeBy ?? 3), fields(said, method), rest, Buffer.from(said.path), said.extra);
  }
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  for (const [at, value] of [[8, count], [10, count], [20, comment.length]] as const) end.writeUInt16LE(value, at);
  end.writeUInt32LE(length(directory), 12);
  end.writeUInt32LE(length(parts), 16);
  return new Uint8Array(Buffer.concat([...parts, ...directory, Buffer.from(between), end, Buffer.from(comment)]));
}
