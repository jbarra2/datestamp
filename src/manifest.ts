// --manifest: one CSV row for each photo or video the import handled, for a
// person to review in a spreadsheet or a script to read. The file must be
// new, and outside the source and the library.
import { lstat, open, realpath, stat, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isWindowsDeviceName } from "./files.js";
import { pathNesting, PathRefusal, realNesting, type ImportPaths } from "./paths.js";
import { fileRecords } from "./records.js";
import type { Report } from "./report.js";

export const MANIFEST_HEADER: readonly string[] = Object.freeze([
  "action",
  "source_path",
  "size",
  "modified",
  "sha256",
  "library_path",
  "date_from",
  "imported",
  "note",
]);

const WINDOWS = process.platform === "win32";

// A spreadsheet runs a cell that starts with one of these as a formula. The
// full-width forms count in some locales.
const FORMULA = "[=+\\-@\\t\\r\\u{ff1d}\\u{ff0b}\\u{ff0d}\\u{ff20}]";
const FORMULA_START = new RegExp(`^${FORMULA}`, "u");
// Excel set to split columns at ; (as in much of Europe) starts a new cell
// after every ;, and can read a line break as a new row, quotes or not. A
// quote there opens a quoted part Excel closes at the next quote and then
// reads on, so ;"=1+1 would become the cell =1+1: a quote counts too.
const FORMULA_AFTER_BREAK = new RegExp(`(?<=[;\\r\\n])(?=${FORMULA}|")`, "gu");

/**
 * One CSV cell, in double quotes with any quote doubled, so commas and line
 * breaks stay inside it. Wherever a spreadsheet could start a formula (at
 * the start, or after a ; or a line break), a ' goes first, so it reads as
 * text.
 */
export function csvCell(value: string): string {
  const broken = value.replace(FORMULA_AFTER_BREAK, "'");
  const text = FORMULA_START.test(broken) ? `'${broken}` : broken;
  return `"${text.replaceAll('"', '""')}"`;
}

/** One CSV row, ended with CRLF as the CSV standard (RFC 4180) has it. */
export function csvRow(cells: readonly string[]): string {
  return `${cells.map(csvCell).join(",")}\r\n`;
}

/**
 * The manifest: a byte-order mark, so spreadsheets read it as UTF-8, the
 * header, then a row for each folder that couldn't be read and each file in
 * the report, in the report's order. Paths are absolute, times are UTC; a
 * value that isn't there is an empty cell.
 */
export function manifestText(report: Report): string {
  const empty = ["", "", "", "", "", ""];
  const cell = (value: string | number | null): string => (value === null ? "" : String(value));
  const rows = [
    ...report.folderErrors.map((folder) => [
      "error",
      join(report.paths.source, folder.relative),
      ...empty,
      `couldn't read the folder: ${folder.message}`,
    ]),
    ...fileRecords(report).map((r) => [
      r.action,
      r.source_path,
      cell(r.size),
      cell(r.modified),
      cell(r.sha256),
      cell(r.library_path),
      cell(r.date_from),
      cell(r.imported),
      cell(r.note),
    ]),
  ];
  return `\u{feff}${csvRow(MANIFEST_HEADER)}${rows.map(csvRow).join("")}`;
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/**
 * Resolves the --manifest path against `cwd` and checks it can be written:
 * nothing is there yet (not even a link), its folder exists, and it is
 * outside the source and the library, both as given and by the real folders.
 * Throws PathRefusal when it can't be used. Creates nothing.
 */
export async function checkManifestPath(manifestArg: string, paths: ImportPaths, cwd = process.cwd()): Promise<string> {
  if (manifestArg.trim() === "") throw new PathRefusal("No manifest file was given.");
  // `--manifest --apply` would be a dry run writing a file named --apply.
  if (manifestArg.startsWith("-")) {
    throw new PathRefusal(`The manifest name ${manifestArg} looks like an option. If it really is the file, write it as ./${manifestArg}`);
  }
  const manifest = resolve(cwd, manifestArg);
  const name = basename(manifest);
  // Windows opens these as a device, as another name (it drops a final dot
  // or space), or as a hidden stream of another file (after a colon).
  if (WINDOWS && (/[. ]$/.test(name) || name.includes(":") || isWindowsDeviceName(name))) {
    throw new PathRefusal(`The name ${name} can't be used for the manifest: Windows would open something else.`);
  }

  const inSource = `The manifest is inside the source folder. Choose a file outside ${paths.source}`;
  const inLibrary = `The manifest is inside the library. Choose a file outside ${paths.library}`;
  if (pathNesting(manifest, paths.source) !== undefined) throw new PathRefusal(inSource);
  if (pathNesting(manifest, paths.library) !== undefined) throw new PathRefusal(inLibrary);
  // A file where a library yet to be made would go stops --apply making it.
  if (pathNesting(paths.library, manifest) !== undefined) {
    throw new PathRefusal(`The library ${paths.library} would be made inside the manifest's path. Choose another name for the manifest.`);
  }

  let taken: boolean;
  try {
    await lstat(manifest);
    taken = true;
  } catch (error) {
    const code = errorCode(error);
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    taken = false;
  }
  if (taken) throw new PathRefusal(`The manifest file already exists, and datestamp never overwrites a file: ${manifest}`);

  const folder = dirname(manifest);
  let isFolder: boolean;
  try {
    isFolder = (await stat(folder)).isDirectory();
  } catch (error) {
    const code = errorCode(error);
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    isFolder = false;
  }
  if (!isFolder) throw new PathRefusal(`The folder for the manifest doesn't exist or isn't a folder: ${folder}`);

  const realFolder = await realpath(folder);
  if ((await realNesting(realFolder, paths.source)) !== undefined) throw new PathRefusal(inSource);
  if (paths.libraryExists && (await realNesting(realFolder, paths.library)) !== undefined) throw new PathRefusal(inLibrary);
  return manifest;
}

/**
 * Creates the manifest file, refusing one that exists (or a link) even if it
 * appeared after checkManifestPath: the create and the check are one step.
 */
export async function createManifest(path: string): Promise<FileHandle> {
  return open(path, "wx");
}

/**
 * Writes the whole manifest, flushes it to disk and closes it. If the write
 * fails, the file is emptied, since rows written before the failure would
 * read as a whole, shorter list.
 */
export async function writeManifest(handle: FileHandle, text: string): Promise<void> {
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } catch (error) {
    await handle.truncate(0).catch(() => undefined);
    throw error;
  } finally {
    await handle.close();
  }
}
