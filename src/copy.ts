// Safety rules 2, 3 and 5: each copy goes to a temporary file in the library,
// is checked against the source's SHA-256 and flushed to disk, and only then
// gets its name, without ever replacing a file that has it.
import { createHash } from "node:crypto";
import { link, lstat, mkdir, open, realpath, rename, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { messageOf, openForReading, sha256Of, tempName } from "./files.js";
import { withSuffix } from "./names.js";

/** One file to copy, as the plan saw it. */
export interface CopyJob {
  /** Absolute path of the source file. */
  source: string;
  /** The source's SHA-256 when the plan was made. */
  sha256: string;
  size: number;
  /** The real path of an existing library folder (from libraryFolder). */
  folder: string;
  /** The name the plan gave the copy. */
  name: string;
}

export interface Copied {
  path: string;
  /** The name the copy got: the planned one, or one with a suffix. */
  name: string;
  /** Problems after the copy was safely in place. */
  warnings: string[];
}

/** A copy that didn't happen. Its temporary file has been removed. */
export class CopyError extends Error {
  override name = "CopyError";
  /** The disk is full, so later copies would fail too. */
  readonly diskFull: boolean;

  constructor(message: string, diskFull = false) {
    super(message);
    this.diskFull = diskFull;
  }
}

const WINDOWS = process.platform === "win32";
const DISK_FULL = new Set(["ENOSPC", "EDQUOT"]);
// What a disk without hard links (FAT, exFAT, some network shares) answers.
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EISDIR", "EXDEV", "EINVAL"]);
const MAX_SUFFIX = 10_000;
const CHUNK = 1024 * 1024;

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function asCopyError(error: unknown): CopyError {
  if (error instanceof CopyError) return error;
  if (DISK_FULL.has(String(codeOf(error)))) return new CopyError(`the disk is full: ${messageOf(error)}`, true);
  return new CopyError(messageOf(error));
}

/** Is `realFolder` anywhere but strictly inside `realLibrary`? Another drive counts as outside. */
export function isOutside(realLibrary: string, realFolder: string): boolean {
  const rel = relative(realLibrary, realFolder);
  return rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/**
 * Creates library/<segments> one folder at a time and returns its real path.
 * A folder that leads outside the library (a link put in the library) is
 * refused before anything is created through it.
 */
export async function libraryFolder(library: string, segments: readonly string[]): Promise<string> {
  const realLibrary = await realpath(library);
  let current = realLibrary;
  for (const segment of segments) {
    const next = join(current, segment);
    await mkdir(next).catch((error: unknown) => {
      // A full disk here is a full disk too, so the rest of the run stops.
      if (codeOf(error) !== "EEXIST") throw asCopyError(error);
    });
    current = await realpath(next);
    if (isOutside(realLibrary, current)) {
      throw new CopyError(`the library folder ${join(library, ...segments)} leads outside the library`);
    }
  }
  return current;
}

/** Creates a new temporary file in `folder`, never reusing an existing name. */
async function createTemp(folder: string): Promise<{ path: string; handle: FileHandle }> {
  for (let attempt = 0; ; attempt++) {
    const path = join(folder, tempName());
    try {
      return { path, handle: await open(path, "wx+") };
    } catch (error) {
      if (codeOf(error) !== "EEXIST" || attempt >= 9) throw error;
    }
  }
}

/** Copies all of `from` into `to` and returns the SHA-256 of what was copied. */
async function copyBytes(from: FileHandle, to: FileHandle): Promise<string> {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(CHUNK);
  for (let position = 0; ; ) {
    const { bytesRead } = await from.read(buffer, 0, CHUNK, position);
    if (bytesRead === 0) return hash.digest("hex");
    hash.update(buffer.subarray(0, bytesRead));
    for (let written = 0; written < bytesRead; ) {
      const { bytesWritten } = await to.write(buffer, written, bytesRead - written, position + written);
      if (bytesWritten === 0) throw new Error("the disk accepted no bytes");
      written += bytesWritten;
    }
    position += bytesRead;
  }
}

/** Writes the checked, flushed temporary copy of `job.source`. */
async function writeTemp(job: CopyJob): Promise<string> {
  let source: Awaited<ReturnType<typeof openForReading>>;
  try {
    source = await openForReading(job.source);
  } catch (error) {
    throw new CopyError(`couldn't open the source: ${messageOf(error)}`);
  }
  let temp: { path: string; handle: FileHandle } | undefined;
  try {
    if (source.stats.size !== job.size) throw new CopyError("the source's size changed since it was read");
    temp = await createTemp(job.folder);
    if ((await copyBytes(source.handle, temp.handle)) !== job.sha256) {
      throw new CopyError("the source changed since it was read");
    }
    if ((await sha256Of(temp.handle)) !== job.sha256) throw new CopyError("the copy doesn't match the source");
    await temp.handle.utimes(source.stats.atimeMs / 1000, source.stats.mtimeMs / 1000);
    await temp.handle.sync();
    await temp.handle.close();
    return temp.path;
  } catch (error) {
    const failure = asCopyError(error);
    if (temp !== undefined) {
      await temp.handle.close().catch(() => undefined);
      await unlink(temp.path).catch((cleanup: unknown) => {
        failure.message += `; couldn't remove the temporary file ${temp?.path}: ${messageOf(cleanup)}`;
      });
    }
    throw failure;
  } finally {
    await source.handle.close();
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return false;
    throw error;
  }
}

/**
 * Gives the temporary file the first free name of job.name, name_1, name_2 …
 * A hard link fails if the name exists, so nothing is ever replaced, even by
 * a file that appeared a moment ago. On a disk without hard links, a rename
 * onto a name that nothing has.
 */
async function giveName(tempPath: string, job: CopyJob, isTaken: (name: string) => boolean): Promise<{ name: string; linked: boolean }> {
  for (let n = 0; n <= MAX_SUFFIX; n++) {
    const name = withSuffix(job.name, n);
    if (isTaken(name)) continue;
    const path = join(job.folder, name);
    try {
      await link(tempPath, path);
      return { name, linked: true };
    } catch (error) {
      const code = codeOf(error);
      if (code === "EEXIST") continue;
      if (!NO_HARD_LINKS.has(String(code))) throw error;
    }
    if (await exists(path)) continue;
    await rename(tempPath, path);
    return { name, linked: false };
  }
  throw new CopyError(`no free name for ${job.name} after ${MAX_SUFFIX} tries`);
}

/** Flushes a folder's entries to disk. Windows needs the folder open for writing. */
async function flushFolder(folder: string): Promise<void> {
  const handle = await open(folder, WINDOWS ? "r+" : "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Copies `job.source` into `job.folder`. `isTaken` says which names the plan
 * has already given out. Throws CopyError when nothing was copied; the
 * temporary file is gone and the source is untouched.
 */
export async function copyIntoLibrary(job: CopyJob, isTaken: (name: string) => boolean): Promise<Copied> {
  const tempPath = await writeTemp(job);
  let named: { name: string; linked: boolean };
  try {
    named = await giveName(tempPath, job, isTaken);
  } catch (error) {
    const failure = asCopyError(error);
    await unlink(tempPath).catch((cleanup: unknown) => {
      failure.message += `; couldn't remove the temporary file ${tempPath}: ${messageOf(cleanup)}`;
    });
    throw failure;
  }
  const path = join(job.folder, named.name);
  const warnings: string[] = [];
  if (named.linked) {
    await unlink(tempPath).catch((error: unknown) => {
      warnings.push(`couldn't remove the temporary file ${tempPath}: ${messageOf(error)}`);
    });
  }
  await flushFolder(job.folder).catch((error: unknown) => {
    warnings.push(`couldn't flush the folder ${job.folder} to disk: ${messageOf(error)}`);
  });
  return { path, name: named.name, warnings };
}
