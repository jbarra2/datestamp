// datestamp import --manifest, run the way a user runs it, on synthetic
// photos and videos in temporary folders.
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ExifTool } from "exiftool-vendored";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { startExifTool } from "../src/exiftool.ts";
import { datestamp, sha256, tree } from "./command.ts";
import { readManifest } from "./csv.ts";
import { jpeg, writeMedia } from "./media.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const WINDOWS = process.platform === "win32";
const MODIFIED = new Date(Date.UTC(2026, 6, 10, 12, 34, 56, 789));
// The Takeout copy's own modified time, so its row can't borrow the original's.
const COPY_MODIFIED = new Date(Date.UTC(2025, 0, 2, 3, 4, 5, 600));

let exiftool: ExifTool;
let root = "";
let source = "";
let library = "";
let manifest = "";

beforeAll(() => {
  if (inject("distBuilt") !== true) throw new Error("dist/ wasn't built in this run: start the tests with npm test");
  exiftool = startExifTool();
});

afterAll(async () => {
  await exiftool.end();
});

beforeEach(async () => {
  root = await makeTempDir();
  source = join(root, "export");
  library = join(root, "library");
  manifest = join(root, "manifest.csv");
  await mkdir(source);
});

afterEach(async () => {
  await removeTempDir(root);
});

async function put(relative: string, bytes: Buffer, tags: Record<string, string> = {}): Promise<string> {
  const path = join(source, ...relative.split("/"));
  await mkdir(dirname(path), { recursive: true });
  await writeMedia(exiftool, path, bytes, tags);
  await utimes(path, MODIFIED, MODIFIED);
  return path;
}

const src = (relative: string): string => join(source, ...relative.split("/"));
const lib = (relative: string): string => join(library, ...relative.split("/"));
const HASH = (bytes: Buffer): string => sha256(bytes);

/** A photo with a date, its copy in another folder, an undated photo and an empty file. */
async function smallExport(): Promise<{ photo: string; undated: string }> {
  const photo = await put("IMG_0001.JPG", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
  const takeout = await put("Takeout/IMG_0001.JPG", await readFile(photo));
  await utimes(takeout, COPY_MODIFIED, COPY_MODIFIED);
  const undated = await put("unnamed.jpg", jpeg(2));
  await put("empty.jpg", Buffer.alloc(0));
  return { photo, undated };
}

describe("datestamp import --manifest", () => {
  it("writes the plan as CSV in a dry run, and nothing else", async () => {
    const { photo, undated } = await smallExport();
    const before = await tree(source);
    const run = await datestamp(["import", source, library, "--manifest", manifest]);
    expect(run.code).toBe(1);
    expect(run.stdout).toMatch(/^Dry run: only the manifest will be written\. Add --apply to copy\.\n/);
    expect(run.stdout).toContain(`\nManifest: ${manifest}\n`);
    expect(readManifest(await readFile(manifest, "utf8"))).toEqual([
      {
        action: "copy",
        source_path: src("IMG_0001.JPG"),
        size: String((await stat(photo)).size),
        modified: MODIFIED.toISOString(),
        sha256: HASH(await readFile(photo)),
        library_path: lib("2026/11/2026-11-25_142233.jpg"),
        date_from: "EXIF DateTimeOriginal",
        imported: "",
        note: "",
      },
      {
        action: "duplicate",
        source_path: src("Takeout/IMG_0001.JPG"),
        size: String((await stat(photo)).size),
        modified: COPY_MODIFIED.toISOString(),
        sha256: HASH(await readFile(photo)),
        library_path: lib("2026/11/2026-11-25_142233.jpg"),
        date_from: "",
        imported: "",
        note: "same as IMG_0001.JPG in this import",
      },
      { action: "error", source_path: src("empty.jpg"), size: "", modified: "", sha256: "", library_path: "", date_from: "", imported: "", note: "it's empty" },
      {
        action: "copy",
        source_path: src("unnamed.jpg"),
        size: String((await stat(undated)).size),
        modified: MODIFIED.toISOString(),
        sha256: HASH(await readFile(undated)),
        library_path: lib("unknown-date/unnamed.jpg"),
        date_from: "no date found",
        imported: "",
        note: "",
      },
    ]);
    expect(existsSync(library)).toBe(false);
    expect(await tree(source)).toEqual(before);
  });

  it("records what --apply did, and every row matches the library", async () => {
    await smallExport();
    const before = await tree(source);
    const started = Date.now();
    const run = await datestamp(["import", source, library, "--apply", "--manifest", manifest]);
    const ended = Date.now();
    expect(run.code).toBe(1);
    expect(run.stdout).toContain(`\nManifest: ${manifest}\n`);
    const rows = readManifest(await readFile(manifest, "utf8"));
    expect(rows.map((r) => [r["action"], r["source_path"]])).toEqual([
      ["copied", src("IMG_0001.JPG")],
      ["duplicate", src("Takeout/IMG_0001.JPG")],
      ["error", src("empty.jpg")],
      ["copied", src("unnamed.jpg")],
    ]);
    for (const row of rows.filter((r) => r["action"] !== "error")) {
      const copy = await readFile(row["library_path"] ?? "");
      expect(HASH(copy)).toBe(row["sha256"]);
      expect(HASH(await readFile(row["source_path"] ?? ""))).toBe(row["sha256"]);
      expect(String(copy.length)).toBe(row["size"]);
      // Each row's own file's modified time: the Takeout copy's differs.
      expect(row["modified"]).toBe(new Date((await stat(row["source_path"] ?? "")).mtimeMs).toISOString());
    }
    expect(rows.map((r) => r["modified"])).toEqual([MODIFIED.toISOString(), COPY_MODIFIED.toISOString(), "", MODIFIED.toISOString()]);
    for (const row of rows.filter((r) => r["action"] === "copied")) {
      const imported = Date.parse(row["imported"] ?? "");
      expect(row["imported"]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(imported).toBeGreaterThanOrEqual(started - 1);
      expect(imported).toBeLessThanOrEqual(ended + 1);
    }
    expect(await tree(source)).toEqual(before);
  });

  it("points a file already in the library at the library's copy", async () => {
    await smallExport();
    await datestamp(["import", source, library, "--apply"]);
    await datestamp(["import", source, library, "--manifest", manifest]);
    const rows = readManifest(await readFile(manifest, "utf8"));
    const photo = await readFile(src("IMG_0001.JPG"));
    expect(rows.find((r) => r["source_path"] === src("IMG_0001.JPG"))).toEqual({
      action: "duplicate",
      source_path: src("IMG_0001.JPG"),
      size: String(photo.length),
      modified: MODIFIED.toISOString(),
      sha256: HASH(photo),
      library_path: lib("2026/11/2026-11-25_142233.jpg"),
      date_from: "",
      imported: "",
      note: `same as ${join("2026", "11", "2026-11-25_142233.jpg")} in the library`,
    });
    expect(rows.find((r) => r["source_path"] === src("Takeout/IMG_0001.JPG"))).toMatchObject({
      action: "duplicate",
      modified: COPY_MODIFIED.toISOString(),
      library_path: lib("2026/11/2026-11-25_142233.jpg"),
    });
  });

  it("resolves a relative path against the folder it runs in", async () => {
    await smallExport();
    const run = await datestamp(["import", source, library, "--manifest", "plan.csv"], {}, root);
    expect(run.stdout).toContain(`\nManifest: ${join(root, "plan.csv")}\n`);
    expect(readManifest(await readFile(join(root, "plan.csv"), "utf8"))).toHaveLength(4);
  });

  it("names nothing differently whatever the machine's time zone", async () => {
    await smallExport();
    await datestamp(["import", source, library, "--manifest", join(root, "utc.csv")], { TZ: "UTC" });
    await datestamp(["import", source, library, "--manifest", join(root, "tokyo.csv")], { TZ: "Asia/Tokyo" });
    expect(readManifest(await readFile(join(root, "utc.csv"), "utf8"))).toHaveLength(4);
    expect(await readFile(join(root, "tokyo.csv"), "utf8")).toBe(await readFile(join(root, "utc.csv"), "utf8"));
  });

  it("needs a file name after --manifest", async () => {
    const run = await datestamp(["import", source, library, "--manifest"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toMatch(/argument missing/);
  });

  it("refuses an option where the file name should be, before anything is done", async () => {
    await smallExport();
    const run = await datestamp(["import", source, library, "--manifest", "--apply"], {}, root);
    expect(run).toMatchObject({ code: 1, stdout: "" });
    expect(run.stderr).toMatch(/looks like an option/);
    expect(existsSync(join(root, "--apply"))).toBe(false);
    expect(existsSync(library)).toBe(false);
  });

  describe("refuses a manifest before doing anything, even with --apply", () => {
    it("when the file exists", async () => {
      await smallExport();
      await writeFile(manifest, "keep me");
      const run = await datestamp(["import", source, library, "--apply", "--manifest", manifest]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toBe(`datestamp: The manifest file already exists, and datestamp never overwrites a file: ${manifest}\n`);
      expect(await readFile(manifest, "utf8")).toBe("keep me");
      expect(existsSync(library)).toBe(false);
    });

    it("inside the source", async () => {
      await smallExport();
      const before = await tree(source);
      const run = await datestamp(["import", source, library, "--apply", "--manifest", join(source, "manifest.csv")]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toMatch(/inside the source/);
      expect(await tree(source)).toEqual(before);
      expect(existsSync(library)).toBe(false);
    });

    it("inside the library", async () => {
      await smallExport();
      await mkdir(library);
      const run = await datestamp(["import", source, library, "--apply", "--manifest", join(library, "manifest.csv")]);
      expect(run).toMatchObject({ code: 1, stdout: "" });
      expect(run.stderr).toMatch(/inside the library/);
      expect(await tree(library)).toEqual({});
    });
  });

  // Paths are absolute, so these names never start a cell; a ; in a name is
  // where a spreadsheet that splits at ; would start one.
  it("keeps odd names whole, and leaves no place a spreadsheet could start a formula", async () => {
    const names = [
      "=HYPERLINK(1).jpg",
      "+1,2.jpg",
      "@SUM.jpg",
      "-x.jpg",
      "a;=1+1;b.jpg",
      "c;=1;@2.jpg",
      ...(WINDOWS ? [] : ['say "hi".jpg', "two\nlines.jpg", "tab\tand\rcr.jpg", "row\n=1+1.jpg", 'q;"=1+1;x.jpg']),
    ];
    const guarded: Record<string, string> = {
      "a;=1+1;b.jpg": "a;'=1+1;b.jpg",
      "c;=1;@2.jpg": "c;'=1;'@2.jpg",
      "row\n=1+1.jpg": "row\n'=1+1.jpg",
      'q;"=1+1;x.jpg': `q;'"=1+1;x.jpg`,
    };
    for (const [i, name] of names.entries()) await put(name, jpeg(10 + i));
    await datestamp(["import", source, library, "--manifest", manifest]);
    const rows = readManifest(await readFile(manifest, "utf8"));
    expect(rows.map((r) => r["source_path"]).sort()).toEqual(names.map((name) => src(guarded[name] ?? name)).sort());
    for (const row of rows) {
      for (const cell of Object.values(row)) {
        expect(cell).not.toMatch(/(?:^|[;\r\n])"*[=+\-@\t\r\u{ff1d}\u{ff0b}\u{ff0d}\u{ff20}]/u);
      }
    }
  });
});
