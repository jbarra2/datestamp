// Walking the source and the library, and reading files without changing them.
import { createHash, randomBytes } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, readdir, realpath, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { isHiddenName, isMediaName, isSystemName, otherKind } from "./media.js";
import { NameBook } from "./names.js";
import { pathNesting } from "./paths.js";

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
  /** Hidden files and folders, and the system's own folders, left alone without looking inside. */
  hidden: string[];
  /** Links (symbolic links, junctions), never followed. */
  links: string[];
  /** Named pipes, sockets and devices, never opened. */
  special: string[];
  /**
   * Entries whose names can't be used as they are, left alone: not valid
   * UTF-8 (shown with U+FFFD), or, on Windows, ending in a dot or a space.
   */
  badNames: string[];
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

type Kind = "folder" | "file" | "link" | "special";

interface Listed {
  name: string;
  /** "bad" when the name isn't valid UTF-8; `name` then has U+FFFD in it. */
  kind: Kind | "bad";
}

function kindOf(info: Stats): Kind {
  if (info.isSymbolicLink()) return "link";
  if (info.isDirectory()) return "folder";
  if (info.isFile()) return "file";
  return "special";
}

const WINDOWS = process.platform === "win32";
// ignoreBOM keeps a leading U+FEFF in a name, where it belongs: without it a
// name starting with one would be read as a different name.
const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const LOOSE_UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });

// Names Windows opens as a device (CON, NUL, COM1 …), with or without an
// extension. Node reads the real file, but ExifTool would open the device.
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9\u{b9}\u{b2}\u{b3}]|lpt[0-9\u{b9}\u{b2}\u{b3}])(?:\..*)?$/iu;

/** Is this a name Windows opens as a device, like CON, NUL or COM1.jpg? */
export function isWindowsDeviceName(name: string): boolean {
  return WINDOWS_DEVICE.test(name);
}

/**
 * Lists a folder. Each name is read as raw bytes and must be valid UTF-8:
 * otherwise Node would show it with U+FFFD, and that text could name a
 * different entry, so such an entry is only ever reported, never opened. So
 * is a Windows name that ends in a dot or a space, which Windows (and so
 * ExifTool) opens as a different name. An entry the listing calls a link is
 * checked with lstat, since Windows lists every reparse point as a link,
 * including OneDrive and iCloud files.
 */
async function listFolder(path: string): Promise<Listed[]> {
  const listed: Listed[] = [];
  for (const entry of await readdir(path, { withFileTypes: true, encoding: "buffer" })) {
    let name: string;
    try {
      name = STRICT_UTF8.decode(entry.name);
    } catch {
      listed.push({ name: LOOSE_UTF8.decode(entry.name), kind: "bad" });
      continue;
    }
    if (WINDOWS && (/[. ]$/.test(name) || isWindowsDeviceName(name))) {
      listed.push({ name, kind: "bad" });
      continue;
    }
    let kind: Kind = entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "folder" : entry.isFile() ? "file" : "special";
    if (kind === "link") kind = await lstat(join(path, name)).then(kindOf, () => "special" as const);
    listed.push({ name, kind });
  }
  return listed;
}

/**
 * What a folder found in a listing is now, checked just before it is listed:
 * a listing can be wrong, or out of date. Only a real folder is listed.
 */
async function stillAFolder(path: string): Promise<Kind> {
  return kindOf(await lstat(path));
}

/**
 * Does `path` really lead somewhere strictly inside `realRoot`? lstat can
 * call a link a folder (Windows does for a junction to a volume GUID), so
 * the real path decides. A path that can't be resolved doesn't count.
 */
async function leadsInside(realRoot: string, path: string): Promise<boolean> {
  try {
    return pathNesting(await realpath(path), realRoot) === "inside";
  } catch {
    return false;
  }
}

/**
 * Lists the photos and videos under `root`, sorted by path. Links are listed
 * but never followed, and every folder walked and every file listed must
 * really be inside `root`, so the walk stays inside the source. `found` hears
 * how many photos and videos there are so far, after each one it finds.
 */
export async function walkSource(root: string, found: (count: number) => void = () => undefined): Promise<SourceScan> {
  const scan: SourceScan = {
    media: [],
    others: new Map(),
    hidden: [],
    links: [],
    special: [],
    badNames: [],
    unreadable: [],
  };
  const realRoot = await realpath(root);
  const folders = [""];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    let entries: Listed[];
    try {
      if (folder !== "") {
        const kind = await stillAFolder(join(root, folder));
        if (kind === "link" || (kind === "folder" && !(await leadsInside(realRoot, join(root, folder))))) {
          scan.links.push(folder);
          continue;
        }
        if (kind !== "folder") throw new Error("it isn't a folder any more");
      }
      entries = await listFolder(join(root, folder));
    } catch (error) {
      scan.unreadable.push({ relative: folder, message: messageOf(error) });
      continue;
    }
    for (const { name, kind } of entries) {
      const relative = folder === "" ? name : join(folder, name);
      if (kind === "bad") scan.badNames.push(relative);
      else if (isHiddenName(name) || isSystemName(name)) scan.hidden.push(relative);
      else if (kind === "link") scan.links.push(relative);
      else if (kind === "folder") folders.push(relative);
      else if (kind === "special") scan.special.push(relative);
      else if (!isMediaName(name)) scan.others.set(otherKind(name), (scan.others.get(otherKind(name)) ?? 0) + 1);
      else if (await leadsInside(realRoot, join(root, relative))) {
        scan.media.push({ path: join(root, relative), relative, name });
        found(scan.media.length);
      } else scan.links.push(relative);
    }
  }
  scan.media.sort((a, b) => byText(a.relative, b.relative));
  scan.hidden.sort(byText);
  scan.links.sort(byText);
  scan.special.sort(byText);
  scan.badNames.sort(byText);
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
 * Indexes the library. Links are named but never followed, the system's own
 * folders are named but never read, and every folder read must really be
 * inside the library. A folder that can't be read stops the run, since a
 * duplicate could hide in it. `seen` hears how many files it has looked at.
 */
export async function scanLibrary(root: string, exists: boolean, seen: (count: number) => void = () => undefined): Promise<LibraryScan> {
  const scan: LibraryScan = { bySize: new Map(), names: new NameBook(), leftovers: [] };
  if (!exists) return scan;
  let files = 0;
  const realRoot = await realpath(root);
  const folders: string[][] = [[]];
  for (let segments = folders.pop(); segments !== undefined; segments = folders.pop()) {
    const folder = join(root, ...segments);
    let entries: Listed[];
    try {
      if (segments.length > 0 && ((await stillAFolder(folder)) !== "folder" || !(await leadsInside(realRoot, folder)))) {
        continue;
      }
      entries = await listFolder(folder);
    } catch (error) {
      throw new Error(`couldn't read the library folder ${folder}: ${messageOf(error)}`);
    }
    for (const { name, kind } of entries) {
      scan.names.take(segments, name);
      if (kind === "folder" && !isSystemName(name)) folders.push([...segments, name]);
      if (kind !== "file") continue;
      const path = join(folder, name);
      if (isTempName(name)) {
        scan.leftovers.push(path);
        continue;
      }
      const { size } = await lstat(path);
      const same = scan.bySize.get(size);
      if (same === undefined) scan.bySize.set(size, [path]);
      else same.push(path);
      files += 1;
      seen(files);
    }
  }
  scan.leftovers.sort(byText);
  return scan;
}

// Read only. O_NOFOLLOW refuses a link put in the file's place, and
// O_NONBLOCK never waits on a named pipe, where the system has them.
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Opens a regular file for reading only. The path must name a regular file
 * itself, not a link, and the file opened must be the one lstat saw: the
 * same device and file ID. Anything else is refused and closed.
 */
export async function openForReading(path: string): Promise<{ handle: FileHandle; stats: Stats }> {
  const seen = await lstat(path, { bigint: true });
  if (!seen.isFile()) throw new Error(`${path} isn't a regular file`);
  const handle = await open(path, READ_FLAGS);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== seen.dev || opened.ino !== seen.ino) {
      throw new Error(`${path} changed while it was being opened`);
    }
    return { handle, stats: await handle.stat() };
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
