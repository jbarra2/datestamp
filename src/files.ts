// Walking the source and the library, and reading files without changing them.
import { createHash, randomBytes } from "node:crypto";
import { constants, type Dirent, type Stats } from "node:fs";
import { lstat, open, readdir, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { isHiddenName, isMediaName, otherKind } from "./media.js";
import { NameBook } from "./names.js";

/** A photo or video found in the source. */
export interface SourceFile {
  /** Absolute path. */
  path: string;
  /** Path under the source folder, for messages. */
  relative: string;
  name: string;
}

/** What the walk of the source found. Paths are relative to the source. */
export interface SourceScan {
  media: SourceFile[];
  /** Files that aren't photos or videos, counted by extension. */
  others: Map<string, number>;
  /** Hidden files and folders, left alone without looking inside. */
  hidden: string[];
  /** Links (symbolic links, junctions), never followed. */
  links: string[];
  /** Named pipes, sockets and devices, never opened. */
  special: string[];
  /** Folders that couldn't be listed. */
  unreadable: { relative: string; message: string }[];
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Sorts by code unit, the same on every machine and in every locale. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Lists the photos and videos under `root`, sorted by path. Links are listed
 * but never followed, so the walk stays inside the source.
 */
export async function walkSource(root: string): Promise<SourceScan> {
  const scan: SourceScan = { media: [], others: new Map(), hidden: [], links: [], special: [], unreadable: [] };
  const folders = [""];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    let entries: Dirent[];
    try {
      entries = await readdir(join(root, folder), { withFileTypes: true });
    } catch (error) {
      scan.unreadable.push({ relative: folder, message: messageOf(error) });
      continue;
    }
    for (const entry of entries) {
      const relative = folder === "" ? entry.name : join(folder, entry.name);
      if (isHiddenName(entry.name)) scan.hidden.push(relative);
      else if (entry.isSymbolicLink()) scan.links.push(relative);
      else if (entry.isDirectory()) folders.push(relative);
      else if (!entry.isFile()) scan.special.push(relative);
      else if (isMediaName(entry.name)) scan.media.push({ path: join(root, relative), relative, name: entry.name });
      else scan.others.set(otherKind(entry.name), (scan.others.get(otherKind(entry.name)) ?? 0) + 1);
    }
  }
  scan.media.sort((a, b) => byText(a.relative, b.relative));
  scan.hidden.sort(byText);
  scan.links.sort(byText);
  scan.special.sort(byText);
  scan.unreadable.sort((a, b) => byText(a.relative, b.relative));
  return scan;
}

const TEMP_NAME = /^\.datestamp-[0-9a-f]{16}\.tmp$/;

/** A new name for a temporary file in the library: hidden and random. */
export function tempName(): string {
  return `.datestamp-${randomBytes(8).toString("hex")}.tmp`;
}

/** Is this one of datestamp's temporary files? */
export function isTempName(name: string): boolean {
  return TEMP_NAME.test(name);
}

/** What is already in the library. */
export interface LibraryScan {
  /** Absolute paths of the library's files, by size, to find duplicates. */
  bySize: Map<number, string[]>;
  /** Every name in every library folder, so no copy overwrites one. */
  names: NameBook;
  /** Temporary files left by an earlier run that stopped part way. */
  leftovers: string[];
}

/**
 * Indexes the library. Links are named but never followed. A folder that
 * can't be read stops the run, since a duplicate could hide in it.
 */
export async function scanLibrary(root: string, exists: boolean): Promise<LibraryScan> {
  const scan: LibraryScan = { bySize: new Map(), names: new NameBook(), leftovers: [] };
  if (!exists) return scan;
  const folders: string[][] = [[]];
  for (let segments = folders.pop(); segments !== undefined; segments = folders.pop()) {
    const folder = join(root, ...segments);
    let entries: Dirent[];
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch (error) {
      throw new Error(`couldn't read the library folder ${folder}: ${messageOf(error)}`);
    }
    for (const entry of entries) {
      // A link is neither a folder nor a file here, so it is never followed.
      scan.names.take(segments, entry.name);
      if (entry.isDirectory()) {
        folders.push([...segments, entry.name]);
        continue;
      }
      if (!entry.isFile()) continue;
      const path = join(folder, entry.name);
      if (isTempName(entry.name)) {
        scan.leftovers.push(path);
        continue;
      }
      const { size } = await lstat(path);
      const same = scan.bySize.get(size);
      if (same === undefined) scan.bySize.set(size, [path]);
      else same.push(path);
    }
  }
  scan.leftovers.sort(byText);
  return scan;
}

// Read only. O_NOFOLLOW refuses a link put in the file's place, and
// O_NONBLOCK never waits on a named pipe, where the system has them.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** Opens a regular file for reading only. Anything else is refused and closed. */
export async function openForReading(path: string): Promise<{ handle: FileHandle; stats: Stats }> {
  const handle = await open(path, READ_FLAGS);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error(`${path} isn't a regular file`);
    return { handle, stats };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

const CHUNK = 1024 * 1024;

/** The SHA-256 of an open file, read a piece at a time from the start. */
export async function sha256Of(handle: FileHandle): Promise<string> {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(CHUNK);
  for (let position = 0; ; ) {
    const { bytesRead } = await handle.read(buffer, 0, CHUNK, position);
    if (bytesRead === 0) return hash.digest("hex");
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
}
