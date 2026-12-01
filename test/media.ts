// Small synthetic photos and videos for tests, built byte by byte, with
// made-up metadata written by ExifTool. Nothing here is a real photo.
import { writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import type { ExifTool } from "exiftool-vendored";

function segment(marker: number, body: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xff00 | marker, 0);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/**
 * A tiny JPEG: enough structure for ExifTool to read and write its metadata.
 * `seed` changes the image bytes, so two files can have the same date but
 * different content.
 */
export function jpeg(seed = 0): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from("4a46494600010100000100010000", "hex")),
    segment(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from(String(seed), "latin1"),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function crc32(bytes: Buffer): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

/** A 1×1 grey PNG. */
export function png(seed = 0): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, seed & 0xff]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function box(type: string, ...payload: Buffer[]): Buffer {
  const body = Buffer.concat(payload);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
}

/** Seconds from 1904-01-01 (QuickTime's epoch) to 1970-01-01. */
const QUICKTIME_EPOCH = 2_082_844_800;

function movieHeader(createdUtcSeconds: number): Buffer {
  const body = Buffer.alloc(100);
  const stamp = createdUtcSeconds + QUICKTIME_EPOCH;
  body.writeUInt32BE(stamp, 4);
  body.writeUInt32BE(stamp, 8);
  body.writeUInt32BE(600, 12);
  body.writeUInt32BE(0x00010000, 20);
  body.writeUInt16BE(0x0100, 24);
  [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].forEach((v, i) => body.writeUInt32BE(v, 36 + i * 4));
  body.writeUInt32BE(1, 96);
  return box("mvhd", body);
}

export interface MovieOptions {
  /** The QuickTime CreateDate, as a UTC Date. Omit for a zero (unset) date. */
  created?: Date;
  /** "qt  " for a .mov, "isom" for a .mp4. */
  brand?: string;
  /** Put the movie header after the media data, as many phones do. */
  headerAtEnd?: boolean;
  seed?: number;
}

/** A minimal QuickTime or MP4 file with a movie header and some media data. */
export function movie({ created, brand = "qt  ", headerAtEnd = false, seed = 0 }: MovieOptions = {}): Buffer {
  const seconds = created === undefined ? -QUICKTIME_EPOCH : Math.floor(created.getTime() / 1000);
  const fileType = box("ftyp", Buffer.from(brand, "latin1"), Buffer.alloc(4), Buffer.from(brand, "latin1"));
  const header = box("moov", movieHeader(seconds));
  const data = box("mdat", Buffer.alloc(64, seed & 0xff));
  return Buffer.concat(headerAtEnd ? [fileType, data, header] : [fileType, header, data]);
}

/** Writes `bytes` to `path`, then any `tags` with ExifTool. */
export async function writeMedia(
  exiftool: ExifTool,
  path: string,
  bytes: Buffer,
  tags: Record<string, string> = {},
): Promise<void> {
  await writeFile(path, bytes);
  if (Object.keys(tags).length > 0) {
    await exiftool.write(path, tags, { writeArgs: ["-overwrite_original"] });
  }
}
