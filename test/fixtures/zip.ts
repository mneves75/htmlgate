import { crc32, deflateRawSync } from "node:zlib";

/** A zip of these files as `zip -r` writes one: names in UTF-8, each file deflated where that is smaller. */
export function writeZip(files: { path: string; data: Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let at = 0;
  for (const { path, data } of files) {
    const name = Buffer.from(path);
    const deflated = deflateRawSync(data);
    const body = deflated.length < data.length ? deflated : data;
    // What a file's own header and its directory entry both say, from the version it needs to its name's length.
    const both = Buffer.alloc(26);
    both.writeUInt16LE(20, 0);
    both.writeUInt16LE(0x0800, 2);
    both.writeUInt16LE(body === data ? 0 : 8, 4);
    both.writeUInt16LE(0x21, 8);
    both.writeUInt32LE(crc32(data), 10);
    both.writeUInt32LE(body.length, 14);
    both.writeUInt32LE(data.length, 18);
    both.writeUInt16LE(name.length, 22);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE((0o100644 << 16) >>> 0, 6);
    rest.writeUInt32LE(at, 10);
    parts.push(Buffer.from("PK\x03\x04", "latin1"), both, name, body);
    directory.push(Buffer.from("PK\x01\x02\x14\x03", "latin1"), both, rest, name);
    at += 30 + name.length + body.length;
  }
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.reduce((n, part) => n + part.length, 0), 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, ...directory, end]));
}
