// The --manifest file: its CSV, the rows it holds, and where it may be written.
import { chmod, lstat, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DateChoice } from "../src/dates.ts";
import type { Entry } from "../src/import.ts";
import { checkManifestPath, createManifest, csvCell, csvRow, MANIFEST_HEADER, manifestText, writeManifest } from "../src/manifest.ts";
import { checkPaths, PathRefusal, type ImportPaths } from "../src/paths.ts";
import type { Report } from "../src/report.ts";
import { sha256, tree } from "./command.ts";
import { readCsv, readManifest } from "./csv.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const WINDOWS = process.platform === "win32";
const ROOT_USER = typeof process.getuid === "function" && process.getuid() === 0;

describe("csvCell", () => {
  it.each([
    ["plain", '"plain"'],
    ["", '""'],
    ['say "hi"', '"say ""hi"""'],
    ["a,b", '"a,b"'],
    ["two\r\nlines\nand\rmore", '"two\r\nlines\nand\rmore"'],
    ["a=b+c-d@e", '"a=b+c-d@e"'],
    ["'quoted already", `"'quoted already"`],
    [" =padded", '" =padded"'],
  ])("writes %j as %j", (value, cell) => {
    expect(csvCell(value)).toBe(cell);
  });

  // A spreadsheet runs a cell that starts with one of these as a formula. The
  // full-width forms count in some locales.
  it.each(["=", "+", "-", "@", "\t", "\r", "\u{ff1d}", "\u{ff0b}", "\u{ff0d}", "\u{ff20}"])(
    "puts a ' before a cell that starts with %j, so it reads as text",
    (start) => {
      expect(csvCell(`${start}HYPERLINK("x")`)).toBe(`"'${start}HYPERLINK(""x"")"`);
    },
  );

  // Excel set to split at ; starts a new cell after each one, and can read a
  // line break as a new row, so those are starts too.
  it.each([
    ["a;=1+1;b.jpg", `"a;'=1+1;b.jpg"`],
    ["=a;+b", `"'=a;'+b"`],
    ["x\n@SUM(1)", `"x\n'@SUM(1)"`],
    ["x\r\n-1", `"x\r\n'-1"`],
    ["x\r=1", `"x\r'=1"`],
    [";\t=", `";'\t="`],
    ["a;\u{ff1d}b", `"a;'\u{ff1d}b"`],
    ["a;b; c;-", `"a;b; c;'-"`],
    ["a; =b", '"a; =b"'],
    ["a,=b", '"a,=b"'],
    // A quote there would open a quoted part Excel closes at once, then read
    // the rest, =1+1, as the cell.
    ['a;"=1+1;b.jpg', `"a;'""=1+1;b.jpg"`],
    ['x\n"=1,y', `"x\n'""=1,y"`],
    ['x\r"@A1', `"x\r'""@A1"`],
    ['a;"b', `"a;'""b"`],
    // Every place in the cell, not only the first.
    ["a;=1;=2\n@3", `"a;'=1;'=2\n'@3"`],
  ])("guards a formula after a ; or a line break: %j as %j", (value, cell) => {
    expect(csvCell(value)).toBe(cell);
  });
});

describe("csvRow", () => {
  it("quotes every cell, separates them with commas and ends with CRLF", () => {
    expect(csvRow(["a", "", 'b"c', "=d"])).toBe(`"a","","b""c","'=d"\r\n`);
  });
});

const BASE = join(WINDOWS ? "C:\\" : "/", "data");
const SOURCE = join(BASE, "export");
const LIBRARY = join(BASE, "library");
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const EXIF: DateChoice = {
  kind: "metadata",
  clock: { year: 2026, month: 7, day: 4, hour: 21, minute: 15, second: 2 },
  source: "EXIF DateTimeOriginal",
  fromUtc: false,
};
const PIXEL: DateChoice = {
  kind: "filename",
  clock: { year: 2026, month: 7, day: 3, hour: 21, minute: 15, second: 2 },
  pattern: "PXL_YYYYMMDD_HHMMSSmmm",
  fromUtc: true,
};
const MODIFIED = Date.UTC(2026, 6, 10, 12, 34, 56, 789) + 0.25;

function copy(relative: string, choice: DateChoice, folder: string[], name: string, extra: Partial<Entry> = {}): Entry {
  return {
    kind: "copy",
    relative,
    path: join(SOURCE, relative),
    choice,
    sha256: HASH_A,
    size: 1234,
    modified: MODIFIED,
    target: { folder, name },
    warnings: [],
    ...extra,
  } as Entry;
}

function report(entries: Entry[], apply = false, folderErrors: Report["folderErrors"] = []): Report {
  return {
    paths: { source: SOURCE, library: LIBRARY, libraryExists: true },
    entries,
    others: new Map(),
    hidden: 0,
    folderErrors,
    leftovers: [],
    apply,
    zone: "America/Los_Angeles",
  };
}

describe("manifestText", () => {
  it("starts with a byte-order mark and the header", () => {
    const text = manifestText(report([]));
    expect(text).toBe(`\u{feff}${csvRow(MANIFEST_HEADER)}`);
    expect(MANIFEST_HEADER).toEqual([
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
  });

  it("has one row for each file in a dry run, with absolute paths and UTC times", () => {
    const entries: Entry[] = [
      copy("IMG_0001.JPG", EXIF, ["2026", "07"], "2026-07-04_211502.jpg"),
      {
        kind: "duplicate",
        relative: join("Backup", "old.jpg"),
        sameAs: { library: join("2025", "01", "2025-01-01_000000.jpg") },
        sha256: HASH_B,
        size: 10,
        modified: Date.UTC(2025, 0, 1),
      },
      { kind: "duplicate", relative: "copy.jpg", sameAs: { source: "IMG_0001.JPG" }, sha256: HASH_A, size: 1234, modified: MODIFIED },
      { kind: "error", relative: "empty.jpg", message: "it's empty" },
      { kind: "skipped", relative: "linked", reason: "a link, not followed" },
    ];
    const folderErrors = [
      { relative: "", message: "EIO" },
      { relative: join("DCIM", "locked"), message: "EACCES" },
    ];
    expect(readCsv(manifestText(report(entries, false, folderErrors))).slice(1)).toEqual([
      ["error", SOURCE, "", "", "", "", "", "", "couldn't read the folder: EIO"],
      ["error", join(SOURCE, "DCIM", "locked"), "", "", "", "", "", "", "couldn't read the folder: EACCES"],
      ["copy", join(SOURCE, "IMG_0001.JPG"), "1234", "2026-07-10T12:34:56.789Z", HASH_A, join(LIBRARY, "2026", "07", "2026-07-04_211502.jpg"), "EXIF DateTimeOriginal", "", ""],
      [
        "duplicate",
        join(SOURCE, "Backup", "old.jpg"),
        "10",
        "2025-01-01T00:00:00.000Z",
        HASH_B,
        join(LIBRARY, "2025", "01", "2025-01-01_000000.jpg"),
        "",
        "",
        `same as ${join("2025", "01", "2025-01-01_000000.jpg")} in the library`,
      ],
      ["duplicate", join(SOURCE, "copy.jpg"), "1234", "2026-07-10T12:34:56.789Z", HASH_A, join(LIBRARY, "2026", "07", "2026-07-04_211502.jpg"), "", "", "same as IMG_0001.JPG in this import"],
      ["error", join(SOURCE, "empty.jpg"), "", "", "", "", "", "", "it's empty"],
      ["skipped", join(SOURCE, "linked"), "", "", "", "", "", "", "a link, not followed"],
    ]);
  });

  it("records what --apply did: the name each copy got, when, and any warning", () => {
    const entries: Entry[] = [
      copy("PXL_20260704_041502123.jpg", PIXEL, ["2026", "07"], "2026-07-03_211502_1.jpg", {
        imported: new Date(Date.UTC(2026, 11, 10, 18, 0, 1, 5)),
        warnings: ["couldn't flush the folder", "and another"],
      }),
    ];
    expect(readManifest(manifestText(report(entries, true)))).toEqual([
      {
        action: "copied",
        source_path: join(SOURCE, "PXL_20260704_041502123.jpg"),
        size: "1234",
        modified: "2026-07-10T12:34:56.789Z",
        sha256: HASH_A,
        library_path: join(LIBRARY, "2026", "07", "2026-07-03_211502_1.jpg"),
        date_from: "file name, UTC to America/Los_Angeles",
        imported: "2026-12-10T18:00:01.005Z",
        note: "couldn't flush the folder; and another",
      },
    ]);
  });

  it("guards every cell it writes against formulas, notes included", () => {
    const entries: Entry[] = [
      copy("a.jpg", EXIF, ["2026", "07"], "a.jpg", { warnings: ["-1"] }),
      { kind: "error", relative: "b.jpg", message: '=HYPERLINK("x")' },
      { kind: "skipped", relative: "c", reason: "note;@SUM(1)" },
    ];
    const notes = readManifest(manifestText(report(entries))).map((row) => row["note"]);
    expect(notes).toEqual(["'-1", `'=HYPERLINK("x")`, "note;'@SUM(1)"]);
  });

  // A disk can store a modified time JavaScript's dates can't hold (past the
  // year 275760). That cell stays empty; the rest of the manifest is written.
  it.each([8.64e15 + 1, -8.64e15 - 1, Number.NaN])("leaves the modified time %d empty", (modified) => {
    const rows = readManifest(manifestText(report([copy("far.jpg", EXIF, ["2026", "07"], "x.jpg", { modified })])));
    expect(rows[0]?.["modified"]).toBe("");
    expect(rows[0]?.["sha256"]).toBe(HASH_A);
  });

  it("leaves the library path empty for a duplicate whose copy isn't in the plan", () => {
    const entries: Entry[] = [
      { kind: "duplicate", relative: "b.jpg", sameAs: { source: "a.jpg" }, sha256: HASH_A, size: 1, modified: MODIFIED },
    ];
    expect(readManifest(manifestText(report(entries)))[0]?.["library_path"]).toBe("");
  });
});

describe("where the manifest may go", () => {
  let root = "";
  let source = "";
  let library = "";
  let paths: ImportPaths;

  beforeEach(async () => {
    root = await makeTempDir();
    source = join(root, "export");
    library = join(root, "library");
    await mkdir(source);
    await mkdir(library);
    paths = await checkPaths(source, library);
  });

  afterEach(async () => {
    await removeTempDir(root);
  });

  const refused = async (manifest: string, message: RegExp, cwd = root): Promise<void> => {
    const check = checkManifestPath(manifest, paths, cwd);
    await expect(check).rejects.toBeInstanceOf(PathRefusal);
    await expect(check).rejects.toThrow(message);
  };

  it("accepts a new file outside both folders, and doesn't create it", async () => {
    const manifest = join(root, "manifest.csv");
    expect(await checkManifestPath(manifest, paths)).toBe(manifest);
    await expect(lstat(manifest)).rejects.toThrow(/ENOENT/);
  });

  it("resolves a relative path against the folder datestamp runs in", async () => {
    expect(await checkManifestPath("plan.csv", paths, root)).toBe(join(root, "plan.csv"));
  });

  it.each(["", "   "])("refuses the empty name %j", async (manifest) => {
    await refused(manifest, /No manifest file/);
  });

  // `--manifest --apply` would otherwise be a dry run writing a file named --apply.
  it.each(["--apply", "-x.csv", "-"])("refuses %j, which looks like an option", async (manifest) => {
    await refused(manifest, /looks like an option/);
  });

  it("accepts a name starting with - when the path says where it is", async () => {
    expect(await checkManifestPath("./-x.csv", paths, root)).toBe(join(root, "-x.csv"));
  });

  it("refuses the library folder itself, even before it exists", async () => {
    const later = await checkPaths(source, join(root, "new-library"));
    await expect(checkManifestPath(join(root, "new-library"), later)).rejects.toThrow(/inside the library/);
  });

  // A file there would stop --apply from making the library.
  it("refuses a name a library yet to be made would go under", async () => {
    const later = await checkPaths(source, join(root, "new", "lib"));
    const check = checkManifestPath(join(root, "new"), later);
    await expect(check).rejects.toBeInstanceOf(PathRefusal);
    await expect(check).rejects.toThrow(/library .* would be made inside the manifest's path/);
  });

  it.runIf(!WINDOWS && !ROOT_USER)("passes on an error it doesn't expect, such as a folder it can't search", async () => {
    const locked = join(root, "locked");
    await mkdir(locked);
    await chmod(locked, 0o000);
    try {
      const check = checkManifestPath(join(locked, "m.csv"), paths);
      await expect(check).rejects.toThrow(/EACCES/);
      await expect(check).rejects.not.toBeInstanceOf(PathRefusal);
    } finally {
      await chmod(locked, 0o755);
    }
  });

  it("refuses a file that exists, and leaves it alone", async () => {
    const manifest = join(root, "important.csv");
    await writeFile(manifest, "keep me");
    await refused(manifest, /already exists/);
    expect(await readFile(manifest, "utf8")).toBe("keep me");
  });

  it("refuses a folder", async () => {
    await mkdir(join(root, "reports"));
    await refused(join(root, "reports"), /already exists/);
  });

  it.for([
    ["to a file", true],
    ["that leads nowhere", false],
  ] as const)("refuses a link %s", async ([, targetExists], context) => {
    const target = join(root, "target.csv");
    if (targetExists) await writeFile(target, "keep me");
    try {
      await symlink(target, join(root, "link.csv"), "file");
    } catch {
      context.skip("this system needs a privilege to make a file link");
    }
    await refused(join(root, "link.csv"), /already exists/);
    if (targetExists) expect(await readFile(target, "utf8")).toBe("keep me");
    else await expect(lstat(target)).rejects.toThrow(/ENOENT/);
  });

  it.each([
    ["the source folder itself", (): string => source],
    ["a file in the source", (): string => join(source, "manifest.csv")],
    ["a file in a source folder that doesn't exist yet", (): string => join(source, "new", "manifest.csv")],
  ])("refuses %s", async (_label, manifest) => {
    await refused(manifest(), /inside the source/);
  });

  it.each([
    ["a file in the library", (): string => join(library, "manifest.csv")],
    ["a file deeper in the library", (): string => join(library, "2026", "manifest.csv")],
  ])("refuses %s", async (_label, manifest) => {
    await refused(manifest(), /inside the library/);
  });

  it("refuses a file in a library that doesn't exist yet", async () => {
    const later = await checkPaths(source, join(root, "new-library"));
    const check = checkManifestPath(join(root, "new-library", "manifest.csv"), later);
    await expect(check).rejects.toThrow(/inside the library/);
  });

  it.each([
    ["the source", (): string => source, /inside the source/],
    ["the library", (): string => library, /inside the library/],
    ["a folder in the source", (): string => join(source, "DCIM"), /inside the source/],
    ["a folder in the library", (): string => join(library, "2026"), /inside the library/],
  ])("refuses a file in %s reached through a link", async (_label, folder, message) => {
    await mkdir(folder(), { recursive: true });
    const via = join(root, "via");
    await symlink(folder(), via, "junction");
    await refused(join(via, "manifest.csv"), message);
    expect(await tree(folder())).toEqual({});
  });

  it("refuses a folder that doesn't exist", async () => {
    await refused(join(root, "missing", "manifest.csv"), /folder for the manifest doesn't exist/);
  });

  it.each([
    ["is a file", ["notes.txt"]],
    ["is under a file", ["notes.txt", "sub"]],
  ])("refuses a folder that %s", async (_label, folder) => {
    await writeFile(join(root, "notes.txt"), "x");
    await refused(join(root, ...folder, "manifest.csv"), /folder for the manifest doesn't exist or isn't a folder/);
  });

  // Only Windows opens these names as something else.
  it.runIf(!WINDOWS).each(["plan.csv.", "plan.csv ", "plan 12:00.csv", "con.csv", "NUL"])("accepts the name %j on Linux", async (name) => {
    expect(await checkManifestPath(join(root, name), paths)).toBe(join(root, name));
  });

  it.runIf(WINDOWS).each(["NUL", "con.csv", "COM1.csv", "lpt9", "manifest.csv.", "manifest.csv ", "manifest.csv:stream", "photo.jpg:x"])(
    "refuses the name %j, which Windows opens as something else",
    async (name) => {
      await writeFile(join(root, "photo.jpg"), "a photo");
      await refused(join(root, name), /can't be used/);
      expect(await readFile(join(root, "photo.jpg"), "utf8")).toBe("a photo");
    },
  );
});

describe("writing the manifest", () => {
  let root = "";

  beforeEach(async () => {
    root = await makeTempDir();
  });

  afterEach(async () => {
    await removeTempDir(root);
  });

  it("creates the file, writes the text, flushes it to disk and closes it, in that order", async () => {
    const manifest = join(root, "m.csv");
    const handle = await createManifest(manifest);
    expect((await lstat(manifest)).size).toBe(0);
    const calls: string[] = [];
    for (const method of ["writeFile", "sync", "truncate", "close"] as const) {
      const real = (handle[method] as (...args: unknown[]) => Promise<void>).bind(handle);
      (handle as unknown as Record<string, unknown>)[method] = async (...args: unknown[]): Promise<void> => {
        calls.push(method);
        return real(...args);
      };
    }
    await writeManifest(handle, "\u{feff}héllo\r\n");
    expect(calls).toEqual(["writeFile", "sync", "close"]);
    expect(await readFile(manifest, "utf8")).toBe("\u{feff}héllo\r\n");
  });

  // Rows written before a failure would read as a whole, shorter list.
  it("empties the file, and closes it, when a write fails part way", async () => {
    const manifest = join(root, "m.csv");
    const handle = await createManifest(manifest);
    let closed = 0;
    const close = handle.close.bind(handle);
    handle.close = async (): Promise<void> => {
      closed += 1;
      return close();
    };
    handle.writeFile = (async (data: string): Promise<void> => {
      await handle.write(data.slice(0, 6));
      throw new Error("ENOSPC: no space left on device");
    }) as typeof handle.writeFile;
    await expect(writeManifest(handle, "\u{feff}a,b\r\nc,d\r\n")).rejects.toThrow(/ENOSPC/);
    expect(closed).toBe(1);
    expect((await lstat(manifest)).size).toBe(0);
  });

  it("passes on the write's own error when emptying the file fails too", async () => {
    const manifest = join(root, "m.csv");
    const handle = await createManifest(manifest);
    handle.writeFile = (async (): Promise<void> => {
      throw new Error("ENOSPC: no space left on device");
    }) as typeof handle.writeFile;
    handle.truncate = async (): Promise<void> => {
      throw new Error("EIO: i/o error, ftruncate");
    };
    await expect(writeManifest(handle, "x")).rejects.toThrow(/ENOSPC/);
  });

  // A copy not known to be on disk must not read as a finished manifest either.
  it("empties the file, and closes it, when the flush to disk fails", async () => {
    const manifest = join(root, "m.csv");
    const handle = await createManifest(manifest);
    let closed = 0;
    const close = handle.close.bind(handle);
    handle.close = async (): Promise<void> => {
      closed += 1;
      return close();
    };
    handle.sync = async (): Promise<void> => {
      throw new Error("EIO: i/o error, fsync");
    };
    await expect(writeManifest(handle, "\u{feff}a,b\r\n")).rejects.toThrow(/EIO/);
    expect(closed).toBe(1);
    expect((await lstat(manifest)).size).toBe(0);
  });

  // The path check comes first; this holds even if a file appears after it.
  it("never opens a file that exists, even one that appeared after the check", async () => {
    const manifest = join(root, "m.csv");
    await writeFile(manifest, "keep me");
    const before = sha256(await readFile(manifest));
    await expect(createManifest(manifest)).rejects.toThrow(/EEXIST/);
    expect(sha256(await readFile(manifest))).toBe(before);
  });

  it("lets only one of two runs have the same manifest", async () => {
    const manifest = join(root, "m.csv");
    const results = await Promise.allSettled([createManifest(manifest), createManifest(manifest)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    for (const r of results) if (r.status === "fulfilled") await r.value.close();
  });
});
