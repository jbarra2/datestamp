// Safety rule 6: refuse a library that is the source or inside it, and the
// other way around, before anything is read or written.
import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/** A source and library that can't be used together. Nothing was done. */
export class PathRefusal extends Error {
  override name = "PathRefusal";
}

export interface ImportPaths {
  /** The source folder, as an absolute path. */
  source: string;
  /** The library folder, as an absolute path. */
  library: string;
  /** False when --apply would create the library folder. */
  libraryExists: boolean;
}

export type Nesting = "same" | "inside" | undefined;

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/**
 * Is `inner` the same folder as `outer`, or inside it, going by the paths as
 * written? On Windows the comparison ignores case, as Windows does.
 */
export function pathNesting(inner: string, outer: string): Nesting {
  const rel = relative(outer, inner);
  if (rel === "") return "same";
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
  return "inside";
}

/**
 * A folder's identity: its device and file ID. Two paths to one folder (a
 * link, a different case on a case-insensitive disk, a Windows short name, a
 * bind mount) share it. A file ID of 0 means the disk gave none.
 */
async function identityOf(folder: string): Promise<string | undefined> {
  const info = await stat(folder, { bigint: true });
  return info.ino === 0n ? undefined : `${info.dev}:${info.ino}`;
}

/** The identities of a real folder and of every folder above it, nearest first. */
async function chainOf(realFolder: string): Promise<(string | undefined)[]> {
  const chain: (string | undefined)[] = [];
  let current = realFolder;
  for (;;) {
    chain.push(await identityOf(current));
    const parent = dirname(current);
    if (parent === current) return chain;
    current = parent;
  }
}

/** The real path of `path`, or of the nearest folder above it that exists. */
async function nearestExisting(path: string): Promise<{ real: string; isPath: boolean }> {
  let current = path;
  for (;;) {
    try {
      return { real: await realpath(current), isPath: current === path };
    } catch (error) {
      const code = errorCode(error);
      const parent = dirname(current);
      if ((code !== "ENOENT" && code !== "ENOTDIR") || parent === current) throw error;
      current = parent;
    }
  }
}

function refuse(libraryInSource: Nesting, sourceInLibrary: Nesting, source: string, library: string): void {
  if (libraryInSource === "same" || sourceInLibrary === "same") {
    throw new PathRefusal(`The source and the library are the same folder: ${source}`);
  }
  if (libraryInSource === "inside") {
    throw new PathRefusal(`The library is inside the source folder. Choose a library outside ${source}`);
  }
  if (sourceInLibrary === "inside") {
    throw new PathRefusal(`The source is inside the library. Choose a source outside ${library}`);
  }
}

/** Where `id` sits in `chain`: the folder itself, a folder above it, or neither. */
function chainNesting(chain: (string | undefined)[], id: string | undefined): Nesting {
  if (id === undefined) return undefined;
  const at = chain.indexOf(id);
  if (at === -1) return undefined;
  return at === 0 ? "same" : "inside";
}

/**
 * Is the real folder `realInner` the folder `outer`, or inside it, going by
 * identity? This sees through links, case and short names. A disk that gives
 * no file ID gives no answer.
 */
export async function realNesting(realInner: string, outer: string): Promise<Nesting> {
  return chainNesting(await chainOf(realInner), await identityOf(outer));
}

/**
 * Resolves the source and library against `cwd` and checks they can be used
 * together. Throws PathRefusal when they can't. Both checks run: the paths as
 * given, and the real folders by identity.
 */
export async function checkPaths(sourceArg: string, libraryArg: string, cwd = process.cwd()): Promise<ImportPaths> {
  if (sourceArg.trim() === "") throw new PathRefusal("No source folder was given.");
  if (libraryArg.trim() === "") throw new PathRefusal("No library folder was given.");
  const source = resolve(cwd, sourceArg);
  const library = resolve(cwd, libraryArg);

  let sourceIsFolder: boolean;
  try {
    sourceIsFolder = (await stat(source)).isDirectory();
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") throw new PathRefusal(`The source folder doesn't exist: ${source}`);
    throw error;
  }
  if (!sourceIsFolder) throw new PathRefusal(`The source isn't a folder: ${source}`);

  const nearest = await nearestExisting(library);
  if (!(await stat(nearest.real)).isDirectory()) throw new PathRefusal(`The library isn't a folder: ${library}`);
  const libraryExists = nearest.isPath;

  // The paths as given. This catches a library named through a link that
  // sits inside the source.
  refuse(pathNesting(library, source), pathNesting(source, library), source, library);

  // The real folders. This catches links, case and short names.
  const sourceChain = await chainOf(await realpath(source));
  const libraryChain = await chainOf(nearest.real);
  const libraryInSource = chainNesting(libraryChain, sourceChain[0]);
  refuse(
    libraryInSource === "same" && !libraryExists ? "inside" : libraryInSource,
    libraryExists ? chainNesting(sourceChain, libraryChain[0]) : undefined,
    source,
    library,
  );

  return { source, library, libraryExists };
}
