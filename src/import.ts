// datestamp import: plan where each photo and video goes, then, with --apply,
// copy them. Planning only reads; nothing is written to the library before
// --apply.
import { mkdir, type FileHandle } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { relative } from "node:path";
import { copyIntoLibrary, CopyError, libraryFolder } from "./copy.js";
import { canonicalTimeZone, chooseDate, isKnownTimeZone, type DateChoice } from "./dates.js";
import { readTags, startExifTool, type FileTags } from "./exiftool.js";
import { messageOf, openForReading, scanLibrary, sha256Of, walkSource, type SourceFile } from "./files.js";
import { jsonReport, type RunInfo } from "./json.js";
import { checkManifestPath, createManifest, manifestText, writeManifest } from "./manifest.js";
import { isMediaMime } from "./media.js";
import { targetFor, type NameBook, type Target } from "./names.js";
import { checkPaths, PathRefusal, type ImportPaths } from "./paths.js";
import { NO_PROGRESS, progressText, type Progress } from "./progress.js";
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
  /** The source's modified time when it was read, in milliseconds since 1970. */
  modified: number;
  /** Where the plan puts the file; after --apply, where it went. */
  target: Target;
  /** Problems after the copy was safely in place. */
  warnings: string[];
  /** When --apply put the copy in place. */
  imported?: Date;
}

export interface DuplicateEntry {
  kind: "duplicate";
  relative: string;
  sameAs: { library: string } | { source: string };
  sha256: string;
  size: number;
  /** The source's modified time when it was read, in milliseconds since 1970. */
  modified: number;
}

export type Entry =
  | CopyEntry
  | DuplicateEntry
  | {
      kind: "error";
      relative: string;
      message: string;
      /** Left alone because of its name: `relative` is the name as shown, not one that opens it. */
      badName?: true;
    }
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

interface Hash {
  sha256: string;
  size: number;
  modified: number;
}

async function hashFile(path: string): Promise<Hash> {
  const opened = await openForReading(path);
  try {
    return { sha256: await sha256Of(opened.handle), size: opened.stats.size, modified: opened.stats.mtimeMs };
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
    ? "its name isn't valid UTF-8, ends in a dot or a space, or is a device name, so it was left alone"
    : "its name isn't valid UTF-8, so it was left alone";

/** How good a date is: metadata, then a full date and time in the name, then a date only. */
const DATE_RANK: Record<DateChoice["kind"], number> = { metadata: 3, filename: 2, "filename-date": 1, unknown: 0 };

/** Sorts by path with / separators, so every system plans in the same order. */
function byPath(a: { relative: string }, b: { relative: string }): number {
  const x = a.relative.replaceAll("\\", "/");
  const y = b.relative.replaceAll("\\", "/");
  return x < y ? -1 : x > y ? 1 : 0;
}

/** How many ExifTool processes read dates at once for a big import: up to 4, no more than the computer has. */
export const PARALLEL_READS = Math.max(1, Math.min(4, availableParallelism()));

/** From how many files (sets of identical files) dates are read in parallel; below it, one process. */
export const PARALLEL_FROM = 50;

type TagResult = { tags: FileTags } | { failed: unknown };

/**
 * Starts reading the tags of `files`, at most `limit` at a time, in order,
 * and returns one result for each, in the same order, as soon as it's known.
 */
function readAhead(files: readonly string[], limit: number, read: ReadTags): Promise<TagResult>[] {
  const settle: ((result: TagResult) => void)[] = [];
  const results = files.map(() => new Promise<TagResult>((resolve) => settle.push(resolve)));
  let next = 0;
  async function worker(): Promise<void> {
    for (let i = next++; i < files.length; i = next++) {
      try {
        settle[i]?.({ tags: await read(files[i] ?? "") });
      } catch (failed) {
        settle[i]?.({ failed });
      }
    }
  }
  for (let w = 0; w < Math.min(limit, files.length); w++) void worker();
  return results;
}

/**
 * Reads the source and the library and decides what happens to each file.
 * Writes nothing. Dates are read in parallel for a big import, but names are
 * given out one set of files at a time, in path order, as with one reader.
 */
export async function makePlan(paths: ImportPaths, zone: string, read: ReadTags, progress: Progress = NO_PROGRESS): Promise<Plan> {
  const scan = await walkSource(paths.source, (found) => progress.show(progressText.finding(found)));
  progress.show(progressText.finding(scan.media.length), true);
  let libraryFiles = 0;
  const library = await scanLibrary(paths.library, paths.libraryExists, (seen) => {
    libraryFiles = seen;
    progress.show(progressText.library(seen));
  });
  if (paths.libraryExists) progress.show(progressText.library(libraryFiles), true);
  const content = new LibraryContent(library.bySize);
  const entries: Entry[] = [];

  interface Hashed extends Hash {
    file: SourceFile;
  }

  /** Hashes a file and checks it against the library: an entry when that settles it. */
  async function check(file: SourceFile): Promise<Entry | Hashed> {
    const error = (message: string): Entry => ({ kind: "error", relative: file.relative, message });
    let hashed: Hash;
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
        return { kind: "duplicate", relative: file.relative, sameAs: { library: relative(paths.library, inLibrary) }, ...hashed };
      }
    } catch (e) {
      return error(`couldn't check the library for a copy of it: ${messageOf(e)}`);
    }
    return { file, ...hashed };
  }

  /**
   * Plans a set of identical source files: one copy, the rest duplicates of
   * it. They share their metadata, but not their names, so the copy is the
   * one whose name gives the best date (the first by path on a tie).
   */
  function planGroup(group: [Hashed, ...Hashed[]], tagged: TagResult): Entry[] {
    const fail = (message: string): Entry[] =>
      group.map(({ file }) => ({ kind: "error", relative: file.relative, message }));
    if ("failed" in tagged) return fail(`ExifTool couldn't read it: ${messageOf(tagged.failed)}`);
    const { tags } = tagged;
    if (tags.errors.length > 0) return fail(`ExifTool couldn't read it: ${tags.errors.join("; ")}`);
    if (!isMediaMime(tags.mimeType)) {
      return fail(`it isn't a photo or video (ExifTool reads it as ${String(tags.mimeType ?? "an unknown type")})`);
    }
    const choices = group.map(({ file }) => chooseDate(tags, file.name, zone));
    let best = 0;
    choices.forEach((choice, i) => {
      if (DATE_RANK[choice.kind] > DATE_RANK[choices[best]?.kind ?? "unknown"]) best = i;
    });
    const keeper = group[best] ?? group[0];
    const choice = choices[best] ?? choices[0];
    if (choice === undefined) return fail("no date could be chosen");
    let target: Target;
    try {
      target = targetFor(choice, keeper.file.name);
    } catch (e) {
      return fail(messageOf(e));
    }
    target = { folder: target.folder, name: library.names.claim(target.folder, target.name) };
    return group.map(({ file, sha256, size, modified }): Entry =>
      file === keeper.file
        ? { kind: "copy", relative: file.relative, path: file.path, choice, sha256, size, modified, target, warnings: [] }
        : { kind: "duplicate", relative: file.relative, sameAs: { source: keeper.file.relative }, sha256, size, modified },
    );
  }

  // Identical files are grouped, and the groups planned in the order of their
  // first file by path, so names are given out the same way on every system.
  const groups = new Map<string, [Hashed, ...Hashed[]]>();
  const media = [...scan.media].sort(byPath);
  progress.show(progressText.checking(0, media.length), true);
  for (const [i, file] of media.entries()) {
    const checked = await check(file);
    progress.show(progressText.checking(i + 1, media.length), i + 1 === media.length);
    if ("kind" in checked) {
      entries.push(checked);
      continue;
    }
    const group = groups.get(checked.sha256);
    if (group === undefined) groups.set(checked.sha256, [checked]);
    else group.push(checked);
  }

  // Each set's dates come from its first file. They are read ahead, several
  // at once for a big import, and the names given out in order.
  const sets = [...groups.values()];
  const limit = sets.length >= PARALLEL_FROM ? PARALLEL_READS : 1;
  const reads = readAhead(
    sets.map((set) => set[0].file.path),
    limit,
    read,
  );
  progress.show(progressText.dates(0, sets.length), true);
  for (const [i, set] of sets.entries()) {
    const result = reads[i];
    if (result === undefined) throw new Error("a date read went missing");
    entries.push(...planGroup(set, await result));
    progress.show(progressText.dates(i + 1, sets.length), i + 1 === sets.length);
  }
  for (const link of scan.links) entries.push({ kind: "skipped", relative: link, reason: "a link, not followed" });
  for (const odd of scan.special) entries.push({ kind: "skipped", relative: odd, reason: "not a regular file" });
  for (const bad of scan.badNames) {
    entries.push({ kind: "error", relative: bad, message: BAD_NAME, badName: true });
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
 * A duplicate of a copy that failed is reported too: it wasn't copied either.
 */
export async function applyPlan(plan: Plan, progress: Progress = NO_PROGRESS): Promise<Entry[]> {
  const { paths } = plan;
  // Check the folders again before anything is created, since they can change
  // while a big plan is made, and again once the library exists.
  await checkPaths(paths.source, paths.library);
  await mkdir(paths.library, { recursive: true });
  await checkPaths(paths.source, paths.library);

  // The copies first, so each duplicate can then say how its copy went.
  const copies = new Map<string, Entry>();
  const planned = plan.entries.filter((entry) => entry.kind === "copy");
  const totalBytes = planned.reduce((sum, entry) => sum + entry.size, 0);
  let done = 0;
  let bytes = 0;
  progress.show(progressText.copying(0, planned.length, 0, totalBytes), true);
  const tick = (size: number): void => {
    done += 1;
    bytes += size;
    progress.show(progressText.copying(done, planned.length, bytes, totalBytes), done === planned.length);
  };
  let diskFull = false;
  for (const entry of planned) {
    if (diskFull) {
      copies.set(entry.relative, { kind: "error", relative: entry.relative, message: "not copied: the disk is full" });
      tick(entry.size);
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
      copies.set(entry.relative, {
        ...entry,
        target: { folder, name: copied.name },
        warnings: copied.warnings,
        imported: new Date(),
      });
    } catch (error) {
      if (error instanceof CopyError && error.diskFull) diskFull = true;
      copies.set(entry.relative, { kind: "error", relative: entry.relative, message: `couldn't copy: ${messageOf(error)}` });
    }
    tick(entry.size);
  }
  return plan.entries.map((entry): Entry => {
    if (entry.kind === "copy") return copies.get(entry.relative) ?? entry;
    if (entry.kind === "duplicate" && "source" in entry.sameAs && copies.get(entry.sameAs.source)?.kind === "error") {
      const message = `not copied: it's the same as ${entry.sameAs.source}, whose copy failed`;
      return { kind: "error", relative: entry.relative, message };
    }
    return entry;
  });
}

export interface ImportOptions {
  apply: boolean;
  /** The time zone for dates stored in UTC, as given with --tz. */
  zone: string;
  /** The file given with --manifest, as given. */
  manifest?: string | undefined;
  /** --json: print the result as one JSON document instead of the report. */
  json?: boolean | undefined;
}

export interface Output {
  out(text: string): void;
  err(text: string): void;
  /** The progress line on the terminal, if there is one. */
  progress?: Progress;
}

/** Runs datestamp import and returns the exit code: 0 when every file was handled. */
export async function runImport(sourceArg: string, libraryArg: string, options: ImportOptions, ioArg: Output): Promise<number> {
  const started = new Date();
  // The progress line shares the terminal: it is cleared before anything else is printed.
  const progress = ioArg.progress ?? NO_PROGRESS;
  const io = {
    out: (text: string): void => {
      progress.clear();
      ioArg.out(text);
    },
    err: (text: string): void => {
      progress.clear();
      ioArg.err(text);
    },
  };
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

  // The manifest is checked and created before anything else is done, so a
  // name that can't be used stops the run at once. It is written at the end;
  // a run that stops before then leaves it empty.
  let manifest: { path: string; handle: FileHandle } | undefined;
  if (options.manifest !== undefined) {
    let path: string;
    try {
      path = await checkManifestPath(options.manifest, paths);
    } catch (error) {
      if (error instanceof PathRefusal) return fail(error.message);
      return fail(`couldn't check the manifest file: ${messageOf(error)}`);
    }
    try {
      manifest = { path, handle: await createManifest(path) };
    } catch (error) {
      return fail(`couldn't create the manifest ${path}: ${messageOf(error)}`);
    }
  }

  // More processes start only while reads wait, which only a big import does.
  const exifTool = startExifTool(PARALLEL_READS);
  let manifestClosed = false;
  try {
    try {
      await exifTool.version();
    } catch (error) {
      return fail(`ExifTool couldn't start: ${messageOf(error)}`);
    }
    const plan = await makePlan(paths, zone, (file) => readTags(exifTool, file), progress);
    const entries = options.apply ? await applyPlan(plan, progress) : plan.entries;
    const report: Report = { ...plan, apply: options.apply, zone, entries };
    if (manifest !== undefined) report.manifest = manifest.path;
    let code = countErrors(report) > 0 ? 1 : 0;
    // The manifest is written before the result is printed, so --json can say
    // whether it was.
    let manifestError: string | undefined;
    if (manifest !== undefined) {
      try {
        const text = manifestText(report);
        manifestClosed = true; // writeManifest closes it, whatever happens
        await writeManifest(manifest.handle, text);
      } catch (error) {
        manifestError = messageOf(error);
        code = 1;
      }
    }
    if (options.json === true) {
      const run: RunInfo = { started, finished: new Date(), exitCode: code };
      if (manifest !== undefined) {
        run.manifest = manifestError === undefined ? { path: manifest.path } : { path: manifest.path, error: manifestError };
      }
      io.out(jsonReport(report, run));
    } else {
      io.out(formatReport(report));
    }
    if (manifest !== undefined && manifestError !== undefined) {
      io.err(`datestamp: ${printable(`couldn't write the manifest ${manifest.path}: ${manifestError}`)}\n`);
    }
    return code;
  } catch (error) {
    return fail(messageOf(error));
  } finally {
    // The result is already decided, and printed (with --json, "ok" in it),
    // so an ExifTool that won't stop is reported, not made a failure.
    await exifTool.end().catch((error: unknown) => {
      io.err(`datestamp: ${printable(`warning: ExifTool didn't stop cleanly: ${messageOf(error)}`)}\n`);
    });
    // The run's own result stands; the empty manifest is all that's left.
    if (manifest !== undefined && !manifestClosed) await manifest.handle.close().catch(() => undefined);
  }
}
