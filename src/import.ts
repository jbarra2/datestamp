// datestamp import: plan where each photo and video goes, then, with --apply,
// copy them. Planning only reads; nothing is written before --apply.
import { mkdir } from "node:fs/promises";
import { relative } from "node:path";
import { copyIntoLibrary, CopyError, libraryFolder } from "./copy.js";
import { canonicalTimeZone, chooseDate, isKnownTimeZone, type DateChoice } from "./dates.js";
import { readTags, startExifTool, type FileTags } from "./exiftool.js";
import { messageOf, openForReading, scanLibrary, sha256Of, walkSource, type SourceFile } from "./files.js";
import { isMediaMime } from "./media.js";
import { targetFor, type NameBook, type Target } from "./names.js";
import { checkPaths, PathRefusal, type ImportPaths } from "./paths.js";
import { countErrors, formatReport, type Report } from "./report.js";
import { printable } from "./text.js";

export type ReadTags = (file: string) => Promise<FileTags>;

export interface CopyEntry {
  kind: "copy";
  relative: string;
  path: string;
  choice: DateChoice;
  sha256: string;
  size: number;
  /** Where the plan puts the file; after --apply, where it went. */
  target: Target;
  /** Problems after the copy was safely in place. */
  warnings: string[];
}

export type Entry =
  | CopyEntry
  | { kind: "duplicate"; relative: string; sameAs: { library: string } | { source: string } }
  | { kind: "error"; relative: string; message: string }
  | { kind: "skipped"; relative: string; reason: string };

export interface Plan {
  paths: ImportPaths;
  entries: Entry[];
  others: Map<string, number>;
  hidden: number;
  folderErrors: { relative: string; message: string }[];
  leftovers: string[];
  /** Names taken in the library, including the ones this plan gives out. */
  names: NameBook;
}

async function hashFile(path: string): Promise<{ sha256: string; size: number }> {
  const opened = await openForReading(path);
  try {
    return { sha256: await sha256Of(opened.handle), size: opened.stats.size };
  } finally {
    await opened.handle.close();
  }
}

/**
 * Finds a library file with given content. Only files of the same size are
 * hashed, each at most once, so a big library costs little.
 */
class LibraryContent {
  readonly #bySize: Map<number, string[]>;
  readonly #byHash = new Map<string, string>();
  readonly #done = new Map<string, Error | undefined>();

  constructor(bySize: Map<number, string[]>) {
    this.#bySize = bySize;
  }

  async find(size: number, sha256: string): Promise<string | undefined> {
    for (const path of this.#bySize.get(size) ?? []) {
      if (!this.#done.has(path)) {
        try {
          const hashed = await hashFile(path);
          if (!this.#byHash.has(hashed.sha256)) this.#byHash.set(hashed.sha256, path);
          this.#done.set(path, undefined);
        } catch (error) {
          this.#done.set(path, new Error(`couldn't read the library file ${path}: ${messageOf(error)}`));
        }
      }
      const failed = this.#done.get(path);
      if (failed !== undefined) throw failed;
    }
    return this.#byHash.get(sha256);
  }
}

const BAD_NAME =
  process.platform === "win32"
    ? "its name isn't valid UTF-8, or ends in a dot or a space, so it was left alone"
    : "its name isn't valid UTF-8, so it was left alone";

/** Sorts by path with / separators, so every system plans in the same order. */
function byPath(a: { relative: string }, b: { relative: string }): number {
  const x = a.relative.replaceAll("\\", "/");
  const y = b.relative.replaceAll("\\", "/");
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Reads the source and the library and decides what happens to each file. Writes nothing. */
export async function makePlan(paths: ImportPaths, zone: string, read: ReadTags): Promise<Plan> {
  const scan = await walkSource(paths.source);
  const library = await scanLibrary(paths.library, paths.libraryExists);
  const content = new LibraryContent(library.bySize);
  const planned = new Map<string, string>();
  const entries: Entry[] = [];

  async function planFile(file: SourceFile): Promise<Entry> {
    const error = (message: string): Entry => ({ kind: "error", relative: file.relative, message });
    let hashed: { sha256: string; size: number };
    try {
      hashed = await hashFile(file.path);
    } catch (e) {
      return error(`couldn't read it: ${messageOf(e)}`);
    }
    // An empty file is never a photo, and must not match an empty library file.
    if (hashed.size === 0) return error("it's empty");
    try {
      const inLibrary = await content.find(hashed.size, hashed.sha256);
      if (inLibrary !== undefined) {
        return { kind: "duplicate", relative: file.relative, sameAs: { library: relative(paths.library, inLibrary) } };
      }
    } catch (e) {
      return error(`couldn't check the library for a copy of it: ${messageOf(e)}`);
    }
    const earlier = planned.get(hashed.sha256);
    if (earlier !== undefined) return { kind: "duplicate", relative: file.relative, sameAs: { source: earlier } };

    let tags: FileTags;
    try {
      tags = await read(file.path);
    } catch (e) {
      return error(`ExifTool couldn't read it: ${messageOf(e)}`);
    }
    if (tags.errors.length > 0) return error(`ExifTool couldn't read it: ${tags.errors.join("; ")}`);
    if (!isMediaMime(tags.mimeType)) {
      return error(`it isn't a photo or video (ExifTool reads it as ${String(tags.mimeType ?? "an unknown type")})`);
    }
    const choice = chooseDate(tags, file.name, zone);
    let target: Target;
    try {
      target = targetFor(choice, file.name);
    } catch (e) {
      return error(messageOf(e));
    }
    target = { folder: target.folder, name: library.names.claim(target.folder, target.name) };
    planned.set(hashed.sha256, file.relative);
    return { kind: "copy", relative: file.relative, path: file.path, choice, ...hashed, target, warnings: [] };
  }

  for (const file of [...scan.media].sort(byPath)) entries.push(await planFile(file));
  for (const link of scan.links) entries.push({ kind: "skipped", relative: link, reason: "a link, not followed" });
  for (const odd of scan.special) entries.push({ kind: "skipped", relative: odd, reason: "not a regular file" });
  for (const bad of scan.badNames) {
    entries.push({ kind: "error", relative: bad, message: BAD_NAME });
  }
  entries.sort(byPath);

  return {
    paths,
    entries,
    others: scan.others,
    hidden: scan.hidden.length,
    folderErrors: scan.unreadable,
    leftovers: library.leftovers,
    names: library.names,
  };
}

/**
 * Copies every planned file, in plan order. A file that can't be copied is
 * reported and the rest go on, except after a full disk, when the rest stop.
 */
export async function applyPlan(plan: Plan): Promise<Entry[]> {
  const { paths } = plan;
  // Check the folders again before anything is created, since they can change
  // while a big plan is made, and again once the library exists.
  await checkPaths(paths.source, paths.library);
  await mkdir(paths.library, { recursive: true });
  await checkPaths(paths.source, paths.library);

  const results: Entry[] = [];
  const failed = new Set<string>();
  let diskFull = false;
  for (const entry of plan.entries) {
    if (entry.kind === "duplicate" && "source" in entry.sameAs && failed.has(entry.sameAs.source)) {
      const message = `not copied: it's the same as ${entry.sameAs.source}, whose copy failed`;
      results.push({ kind: "error", relative: entry.relative, message });
      continue;
    }
    if (entry.kind !== "copy") {
      results.push(entry);
      continue;
    }
    if (diskFull) {
      failed.add(entry.relative);
      results.push({ kind: "error", relative: entry.relative, message: "not copied: the disk is full" });
      continue;
    }
    const { folder, name } = entry.target;
    try {
      const real = await libraryFolder(paths.library, folder);
      const isTaken = (candidate: string): boolean =>
        candidate.toLowerCase() !== name.toLowerCase() && plan.names.isTaken(folder, candidate);
      const copied = await copyIntoLibrary(
        { source: entry.path, sha256: entry.sha256, size: entry.size, folder: real, name },
        isTaken,
      );
      results.push({ ...entry, target: { folder, name: copied.name }, warnings: copied.warnings });
    } catch (error) {
      if (error instanceof CopyError && error.diskFull) diskFull = true;
      failed.add(entry.relative);
      results.push({ kind: "error", relative: entry.relative, message: `couldn't copy: ${messageOf(error)}` });
    }
  }
  return results;
}

export interface ImportOptions {
  apply: boolean;
  /** The time zone for dates stored in UTC, as given with --tz. */
  zone: string;
}

export interface Output {
  out(text: string): void;
  err(text: string): void;
}

/** Runs datestamp import and returns the exit code: 0 when every file was handled. */
export async function runImport(sourceArg: string, libraryArg: string, options: ImportOptions, io: Output): Promise<number> {
  const fail = (message: string): number => {
    io.err(`datestamp: ${printable(message)}\n`);
    return 1;
  };
  if (!isKnownTimeZone(options.zone)) {
    return fail(`${JSON.stringify(options.zone)} isn't a time zone. Use a name like America/Los_Angeles.`);
  }
  const zone = canonicalTimeZone(options.zone);

  let paths: ImportPaths;
  try {
    paths = await checkPaths(sourceArg, libraryArg);
  } catch (error) {
    if (error instanceof PathRefusal) return fail(error.message);
    return fail(`couldn't check the folders: ${messageOf(error)}`);
  }

  const exifTool = startExifTool();
  try {
    try {
      await exifTool.version();
    } catch (error) {
      return fail(`ExifTool couldn't start: ${messageOf(error)}`);
    }
    const plan = await makePlan(paths, zone, (file) => readTags(exifTool, file));
    const entries = options.apply ? await applyPlan(plan) : plan.entries;
    const report: Report = { ...plan, apply: options.apply, zone, entries };
    io.out(formatReport(report));
    return countErrors(report) > 0 ? 1 : 0;
  } catch (error) {
    return fail(messageOf(error));
  } finally {
    await exifTool.end();
  }
}
