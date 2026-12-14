// datestamp import --json, run the way a user runs it, on synthetic photos
// and videos in temporary folders.
import { existsSync } from "node:fs";
import { mkdir, readFile, utimes, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { ExifTool } from "exiftool-vendored";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { startExifTool } from "../src/exiftool.ts";
import { MANIFEST_HEADER } from "../src/manifest.ts";
import { datestamp, sha256, tree } from "./command.ts";
import { readManifest } from "./csv.ts";
import { jpeg, writeMedia } from "./media.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const WINDOWS = process.platform === "win32";
const ASCII = /^[\x20-\x7e\n]*$/;
const MODIFIED = new Date(Date.UTC(2026, 6, 10, 12, 34, 56, 789));

let exiftool: ExifTool;
let root = "";
let source = "";
let library = "";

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

interface FileRow {
  action: string;
  source_path: string;
  path_is_exact: boolean;
  size: number | null;
  modified: string | null;
  sha256: string | null;
  library_path: string | null;
  date_from: string | null;
  imported: string | null;
  note: string | null;
}

interface Doc {
  format: number;
  ok: boolean;
  apply: boolean;
  started: string;
  finished: string;
  source: string;
  library: string;
  library_existed: boolean;
  zone: string;
  manifest: { path: string; written: boolean; error: string | null } | null;
  summary: Record<string, unknown>;
  files: FileRow[];
  errors: { path: string; message: string }[];
  leftovers: string[];
}

/** stdout as the one JSON document it must be, in plain ASCII. */
function documentOf(stdout: string): Doc {
  expect(stdout).toMatch(ASCII);
  expect(stdout.endsWith("}\n")).toBe(true);
  return JSON.parse(stdout) as Doc;
}

async function smallExport(): Promise<void> {
  await put("IMG_0001.JPG", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
  await put("WhatsApp/IMG-20261125-WA0001.jpg", jpeg(2));
  await put("unnamed.jpg", jpeg(3));
  await put("edits.AAE", Buffer.from("<plist/>"));
  await put(".thumbnails/thumb.jpg", jpeg(4));
}

describe("datestamp import --json", () => {
  it("prints one JSON document for a dry run, and nothing else", async () => {
    await smallExport();
    const before = await tree(source);
    const started = Date.now();
    const run = await datestamp(["import", source, library, "--json"]);
    expect(run.code).toBe(0);
    expect(run.stderr).toBe("");
    const doc = documentOf(run.stdout);
    expect(doc).toMatchObject({
      format: 1,
      ok: true,
      apply: false,
      source,
      library,
      library_existed: false,
      zone: "America/Los_Angeles",
      manifest: null,
      summary: {
        copies: 3,
        duplicates: 0,
        dates_from_file_names: 1,
        unknown_dates: 1,
        errors: 0,
        other_files: { ".aae": 1 },
        hidden: 1,
        links: 0,
        special_files: 0,
      },
      errors: [],
      leftovers: [],
    });
    expect(doc.files).toEqual([
      {
        action: "copy",
        source_path: src("IMG_0001.JPG"),
        path_is_exact: true,
        size: (await readFile(src("IMG_0001.JPG"))).length,
        modified: MODIFIED.toISOString(),
        sha256: sha256(await readFile(src("IMG_0001.JPG"))),
        library_path: lib("2026/11/2026-11-25_142233.jpg"),
        date_from: "EXIF DateTimeOriginal",
        imported: null,
        note: null,
      },
      {
        action: "copy",
        source_path: src("WhatsApp/IMG-20261125-WA0001.jpg"),
        path_is_exact: true,
        size: (await readFile(src("WhatsApp/IMG-20261125-WA0001.jpg"))).length,
        modified: MODIFIED.toISOString(),
        sha256: sha256(await readFile(src("WhatsApp/IMG-20261125-WA0001.jpg"))),
        library_path: lib("2026/11/2026-11-25_IMG-20261125-WA0001.jpg"),
        date_from: "file name, date only",
        imported: null,
        note: null,
      },
      {
        action: "copy",
        source_path: src("unnamed.jpg"),
        path_is_exact: true,
        size: (await readFile(src("unnamed.jpg"))).length,
        modified: MODIFIED.toISOString(),
        sha256: sha256(await readFile(src("unnamed.jpg"))),
        library_path: lib("unknown-date/unnamed.jpg"),
        date_from: "no date found",
        imported: null,
        note: null,
      },
    ]);
    expect(Date.parse(doc.started)).toBeGreaterThanOrEqual(started - 1);
    expect(Date.parse(doc.finished)).toBeGreaterThanOrEqual(Date.parse(doc.started));
    expect(doc.started).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(existsSync(library)).toBe(false);
    expect(await tree(source)).toEqual(before);
  });

  it("records what --apply did, and every file matches the library", async () => {
    await smallExport();
    const started = Date.now();
    const run = await datestamp(["import", source, library, "--apply", "--json"]);
    const ended = Date.now();
    expect(run.code).toBe(0);
    const doc = documentOf(run.stdout);
    expect(doc).toMatchObject({ ok: true, apply: true, summary: { copies: 3, errors: 0 } });
    expect(doc.files.map((f) => f.action)).toEqual(["copied", "copied", "copied"]);
    // The run's times bracket every copy: all three come from the run's own clock.
    expect(Date.parse(doc.started)).toBeGreaterThanOrEqual(started - 1);
    expect(Date.parse(doc.finished)).toBeLessThanOrEqual(ended + 1);
    for (const file of doc.files) {
      const copy = await readFile(file.library_path ?? "");
      expect(sha256(copy)).toBe(file.sha256);
      expect(sha256(await readFile(file.source_path))).toBe(file.sha256);
      expect(copy.length).toBe(file.size);
      expect(Date.parse(file.imported ?? "")).toBeGreaterThanOrEqual(Date.parse(doc.started));
      expect(Date.parse(file.imported ?? "")).toBeLessThanOrEqual(Date.parse(doc.finished));
    }
    expect(Date.parse(doc.finished)).toBeGreaterThan(Date.parse(doc.started));
  });

  it("points a file already in the library at the library's copy", async () => {
    await smallExport();
    await datestamp(["import", source, library, "--apply"]);
    const doc = documentOf((await datestamp(["import", source, library, "--json"])).stdout);
    expect(doc.summary).toMatchObject({ copies: 0, duplicates: 3 });
    expect(doc.files.find((f) => f.source_path === src("IMG_0001.JPG"))).toMatchObject({
      action: "duplicate",
      library_path: lib("2026/11/2026-11-25_142233.jpg"),
      note: `same as ${join("2026", "11", "2026-11-25_142233.jpg")} in the library`,
    });
  });

  // The manifest changes odd names to guard spreadsheets; --json keeps them.
  it("keeps every name exact, and prints only plain ASCII", async () => {
    const names = [
      "a;=1+1;b.jpg",
      "Día de playa ñ.jpg",
      "emoji \u{1f600}.jpg",
      "evil\u{202e}gpj.jpg",
      "zero\u{200b}width.jpg",
      ...(WINDOWS ? [] : ["esc\u{1b}[2J.jpg", 'quote"and\\back.jpg', "two\nlines.jpg", "del\u{7f}.jpg"]),
    ];
    for (const [i, name] of names.entries()) await put(name, jpeg(10 + i));
    const run = await datestamp(["import", source, library, "--json"]);
    const doc = documentOf(run.stdout);
    expect(doc.files.map((f) => f.source_path).sort()).toEqual(names.map((name) => src(name)).sort());
  });

  // A name that isn't valid UTF-8 is shown with U+FFFD, which can be another
  // file's real name: the row says its path isn't exact.
  it("tells a file left alone because of its name from a real file that prints the same", async () => {
    const badBytes = WINDOWS ? [0x61, 0xed, 0xa0, 0x80] : [0x61, 0xff];
    const lookalike = `${WINDOWS ? "a\u{fffd}\u{fffd}\u{fffd}" : "a\u{fffd}"}.jpg`;
    await writeFile(Buffer.concat([Buffer.from(source + sep), Buffer.from(badBytes), Buffer.from(".jpg")]), jpeg(1));
    await put(lookalike, jpeg(2));
    const doc = documentOf((await datestamp(["import", source, library, "--json"])).stdout);
    expect(doc.files.map((f) => [f.source_path, f.action, f.path_is_exact])).toEqual([
      [src(lookalike), "copy", true],
      [src(lookalike), "error", false],
    ]);
  });

  it("says it isn't ok, lists each error, and exits 1", async () => {
    await smallExport();
    await put("empty.jpg", Buffer.alloc(0));
    await put("notes.jpg", Buffer.from("not a photo\n"));
    const run = await datestamp(["import", source, library, "--json"]);
    expect(run.code).toBe(1);
    const doc = documentOf(run.stdout);
    expect(doc.ok).toBe(false);
    expect(doc.summary["errors"]).toBe(2);
    expect(doc.errors).toEqual([
      { path: src("empty.jpg"), message: "it's empty" },
      { path: src("notes.jpg"), message: "it isn't a photo or video (ExifTool reads it as text/plain)" },
    ]);
    expect(doc.files.filter((f) => f.action === "error").map((f) => f.note)).toEqual(doc.errors.map((e) => e.message));
  });

  // The manifest and the document are made from the same records: they agree.
  it("says where it wrote the manifest, which holds the same files", async () => {
    await smallExport();
    const manifest = join(root, "plan.csv");
    const doc = documentOf((await datestamp(["import", source, library, "--json", "--manifest", manifest])).stdout);
    expect(doc.manifest).toEqual({ path: manifest, written: true, error: null });
    const rows = readManifest(await readFile(manifest, "utf8"));
    expect(rows).toHaveLength(3);
    const asCells = (file: FileRow): Record<string, string> =>
      Object.fromEntries(MANIFEST_HEADER.map((key) => [key, String(file[key as keyof FileRow] ?? "")]));
    expect(rows).toEqual(doc.files.map(asCells));
  });

  it("names the time zone it used, and converts UTC dates to it", async () => {
    await put("PXL_20261126_010000000.jpg", jpeg(5));
    const doc = documentOf((await datestamp(["import", source, library, "--json", "--tz", "Europe/London"])).stdout);
    expect(doc.zone).toBe("Europe/London");
    expect(doc.files).toMatchObject([
      { library_path: lib("2026/11/2026-11-26_010000.jpg"), date_from: "file name, UTC to Europe/London" },
    ]);
  });

  it.each([
    ["a manifest that exists", async (): Promise<string[]> => {
      await writeFile(join(root, "plan.csv"), "keep me");
      return ["--manifest", join(root, "plan.csv")];
    }, /already exists/],
    ["a time zone it doesn't know", async (): Promise<string[]> => ["--tz", "Mars/Phobos"], /isn't a time zone/],
    ["a library inside the source", async (): Promise<string[]> => {
      library = join(source, "library");
      return [];
    }, /library is inside the source/],
  ])("prints nothing on stdout when it refuses %s", async (_label, extra, message) => {
    await smallExport();
    const args = await extra();
    const run = await datestamp(["import", source, library, "--json", "--apply", ...args]);
    expect(run).toMatchObject({ code: 1, stdout: "" });
    expect(run.stderr).toMatch(message);
  });

  it("is the same whatever the machine's time zone, but for the run's own times", async () => {
    await smallExport();
    const utc = documentOf((await datestamp(["import", source, library, "--json"], { TZ: "UTC" })).stdout);
    const tokyo = documentOf((await datestamp(["import", source, library, "--json"], { TZ: "Asia/Tokyo" })).stdout);
    const without = (doc: Doc): Partial<Doc> => {
      const rest: Partial<Doc> = { ...doc };
      delete rest.started;
      delete rest.finished;
      return rest;
    };
    expect(utc.files).toHaveLength(3);
    expect(without(tokyo)).toEqual(without(utc));
  });

  it("is documented in the help", async () => {
    const run = await datestamp(["import", "--help"]);
    expect(run.stdout).toContain("--json");
  });
});
