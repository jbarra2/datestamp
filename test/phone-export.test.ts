// A whole made-up phone export, run through the built command: a dry run,
// --apply, and a second dry run. The files carry the names and metadata
// iPhone, Pixel, Samsung, WhatsApp and Google Takeout are believed to write,
// with the odd cases a real export has. Nothing here is a real photo.
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, utimes, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { ExifTool } from "exiftool-vendored";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { startExifTool } from "../src/exiftool.ts";
import { datestamp, tree } from "./command.ts";
import { readManifest } from "./csv.ts";
import { jpeg, movie, png } from "./media.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const ZONE = "America/Los_Angeles";
const UTC_TO = `, UTC to ${ZONE}`;
const MODIFIED = new Date(Date.UTC(2026, 6, 10, 12, 34, 56, 789));

type Expected =
  | { kind: "copy"; target: string; how: string }
  | { kind: "duplicate"; of: string }
  | { kind: "error" }
  | { kind: "left alone" };

const copyTo = (target: string, how: string): Expected => ({ kind: "copy", target, how });
const exif = (when: string, ...extra: string[]): string[] => [`-EXIF:DateTimeOriginal=${when}`, `-EXIF:CreateDate=${when}`, ...extra];
const at = (iso: string): Date => new Date(iso);
const APPLE = ["-EXIF:Make=Apple", "-EXIF:Model=iPhone 15"];

let exiftool: ExifTool;
let root = "";
let source = "";
let library = "";
const expected = new Map<string, Expected>();

const native = (relative: string): string => join(...relative.split("/"));
const slashed = (path: string): string => path.split(sep).join("/");

async function put(relative: string, bytes: Buffer, args: string[], expect: Expected): Promise<void> {
  const path = join(source, native(relative));
  await mkdir(dirname(path), { recursive: true });
  // ExifTool writes by content, so a photo saved under another extension
  // (a JPEG named .HEIC) gets its tags under a name that matches, then moves.
  const writeAs = /\.(?:jpe?g|png|mov|mp4)$/i.test(relative) ? path : `${path}.jpg`;
  await writeFile(writeAs, bytes);
  if (args.length > 0) await exiftool.write(writeAs, {}, { writeArgs: [...args, "-overwrite_original"] });
  if (writeAs !== path) await rename(writeAs, path);
  await utimes(path, MODIFIED, MODIFIED);
  expected.set(relative, expect);
}

async function same(relative: string, as: string, expect: Expected): Promise<void> {
  const path = join(source, native(relative));
  await mkdir(dirname(path), { recursive: true });
  await copyFile(join(source, native(as)), path);
  await utimes(path, MODIFIED, MODIFIED);
  expected.set(relative, expect);
}

async function buildExport(): Promise<void> {
  // iPhone: EXIF local time, Apple's CreationDate with its offset, Live
  // Photos, edits with their .AAE, and a screenshot dated only in XMP.
  await put("DCIM/100APPLE/IMG_0101.JPG", jpeg(101), exif("2026:07:04 21:15:02", "-EXIF:OffsetTimeOriginal=-07:00", ...APPLE),
    copyTo("2026/07/2026-07-04_211502.jpg", "EXIF DateTimeOriginal"));
  await put("DCIM/100APPLE/IMG_0102.HEIC", jpeg(102), exif("2026:07:04 21:16:40", ...APPLE),
    copyTo("2026/07/2026-07-04_211640.heic", "EXIF DateTimeOriginal"));
  await put("DCIM/100APPLE/IMG_0103.JPG", jpeg(103), exif("2026:07:04 21:20:10", ...APPLE),
    copyTo("2026/07/2026-07-04_212010.jpg", "EXIF DateTimeOriginal"));
  await put("DCIM/100APPLE/IMG_0103.MOV", movie({ created: at("2026-07-05T04:20:11Z"), seed: 103 }), ["-Keys:CreationDate#=2026-07-04T21:20:11-0700"],
    copyTo("2026/07/2026-07-04_212011.mov", "QuickTime CreationDate"));
  await put("DCIM/100APPLE/IMG_0104.MOV", movie({ created: at("2026-12-25T02:05:00Z"), seed: 104 }), ["-Keys:CreationDate#=2026-12-24T18:05:00-0800"],
    copyTo("2026/12/2026-12-24_180500.mov", "QuickTime CreationDate"));
  await put("DCIM/100APPLE/IMG_0105.JPG", jpeg(105), exif("2026:08:01 10:00:00", ...APPLE),
    copyTo("2026/08/2026-08-01_100000.jpg", "EXIF DateTimeOriginal"));
  await put("DCIM/100APPLE/IMG_E0105.JPG", jpeg(1051), exif("2026:08:01 10:00:00", ...APPLE),
    copyTo("2026/08/2026-08-01_100000_1.jpg", "EXIF DateTimeOriginal"));
  await put("DCIM/100APPLE/IMG_0105.AAE", Buffer.from("<plist/>"), [], { kind: "left alone" });
  await put("DCIM/100APPLE/IMG_0106.JPG", jpeg(106), exif("2026:09:10 09:30:00", "-EXIF:OffsetTimeOriginal=+02:00", ...APPLE),
    copyTo("2026/09/2026-09-10_093000.jpg", "EXIF DateTimeOriginal"));
  await put("DCIM/100APPLE/IMG_0107.PNG", png(107), ["-XMP-photoshop:DateCreated=2026:10:01 12:00:00"],
    copyTo("unknown-date/IMG_0107.PNG", "no date found"));
  await put("DCIM/100APPLE/IMG_0108.MOV", movie({ created: at("2026-06-01T19:00:00Z"), seed: 108 }), ["-Keys:CreationDate#=2026-06-01T19:00:00Z"],
    copyTo("2026/06/2026-06-01_120000.mov", `QuickTime CreationDate${UTC_TO}`));

  // Pixel: PXL_ names are UTC; motion, night and edited copies.
  await put("DCIM/Camera/PXL_20260704_041502123.jpg", jpeg(201), exif("2026:07:03 21:15:02", "-EXIF:OffsetTimeOriginal=-07:00"),
    copyTo("2026/07/2026-07-03_211502.jpg", "EXIF DateTimeOriginal"));
  await put("DCIM/Camera/PXL_20260704_041530456.MP.jpg", jpeg(202), exif("2026:07:03 21:15:30"),
    copyTo("2026/07/2026-07-03_211530.jpg", "EXIF DateTimeOriginal"));
  await put("DCIM/Camera/PXL_20260704_041610789.mp4", movie({ created: at("2026-07-04T04:16:10Z"), brand: "isom", headerAtEnd: true, seed: 203 }), [],
    copyTo("2026/07/2026-07-03_211610.mp4", `QuickTime CreateDate${UTC_TO}`));
  await put("DCIM/Camera/PXL_20260704_041502123~2.jpg", jpeg(204), [],
    copyTo("2026/07/2026-07-03_211502_1.jpg", `file name${UTC_TO}`));
  await put("DCIM/Camera/PXL_20261225_003000000.NIGHT.jpg", jpeg(205), [],
    copyTo("2026/12/2026-12-24_163000.jpg", `file name${UTC_TO}`));
  await put("DCIM/Camera/PXL_20260101_075959999.jpg", jpeg(206), [],
    copyTo("2025/12/2025-12-31_235959.jpg", `file name${UTC_TO}`));

  // Screenshots and Samsung: local time in the name.
  await put("Pictures/Screenshots/Screenshot_20260703-211700.png", png(31), [], copyTo("2026/07/2026-07-03_211700.png", "file name"));
  await put("Pictures/Screenshots/Screenshot_20260703-211800_Chrome.jpg", jpeg(302), [], copyTo("2026/07/2026-07-03_211800.jpg", "file name"));
  await put("Samsung/DCIM/Camera/20260801_143000.jpg", jpeg(401), exif("2026:08:01 14:30:00", "-EXIF:OffsetTimeOriginal=-07:00"),
    copyTo("2026/08/2026-08-01_143000.jpg", "EXIF DateTimeOriginal"));
  await put("Samsung/DCIM/Camera/20260801_143500.mp4", movie({ created: at("2026-08-01T21:35:00Z"), brand: "isom", seed: 402 }), [],
    copyTo("2026/08/2026-08-01_143500.mp4", `QuickTime CreateDate${UTC_TO}`));
  await put("Samsung/DCIM/Camera/20260801_150000(0).jpg", jpeg(403), [], copyTo("2026/08/2026-08-01_150000.jpg", "file name"));

  // WhatsApp: a date but no time in the name, no metadata.
  await put("WhatsApp/Media/WhatsApp Images/IMG-20260705-WA0001.jpg", jpeg(501), [],
    copyTo("2026/07/2026-07-05_IMG-20260705-WA0001.jpg", "file name, date only"));
  await put("WhatsApp/Media/WhatsApp Images/Sent/IMG-20260705-WA0002.jpg", jpeg(502), [],
    copyTo("2026/07/2026-07-05_IMG-20260705-WA0002.jpg", "file name, date only"));
  await put("WhatsApp/Media/WhatsApp Video/VID-20260705-WA0003.mp4", movie({ brand: "isom", seed: 503 }), [],
    copyTo("2026/07/2026-07-05_VID-20260705-WA0003.mp4", "file name, date only"));
  await put("WhatsApp/Media/.Statuses/status1.jpg", jpeg(504), [], { kind: "left alone" });

  // Copies: a Takeout copy of a camera photo, and a backup of a screenshot,
  // which is filed under the screenshot's dated name though "Backup" sorts first.
  await same("Takeout/Google Photos/Photos from 2026/IMG_0101.JPG", "DCIM/100APPLE/IMG_0101.JPG", { kind: "duplicate", of: "DCIM/100APPLE/IMG_0101.JPG" });
  await put("Takeout/Google Photos/Photos from 2026/IMG_0101.JPG.json", Buffer.from('{"title":"IMG_0101.JPG"}'), [], { kind: "left alone" });
  await same("Backup/photo.png", "Pictures/Screenshots/Screenshot_20260703-211700.png", { kind: "duplicate", of: "Pictures/Screenshots/Screenshot_20260703-211700.png" });

  // The night the clocks go back: two videos an hour apart share a local time.
  await put("Videos/DST-a.mp4", movie({ created: at("2026-11-01T08:30:00Z"), brand: "isom", seed: 601 }), [],
    copyTo("2026/11/2026-11-01_013000.mp4", `QuickTime CreateDate${UTC_TO}`));
  await put("Videos/DST-b.mp4", movie({ created: at("2026-11-01T09:30:00Z"), brand: "isom", seed: 602 }), [],
    copyTo("2026/11/2026-11-01_013000_1.mp4", `QuickTime CreateDate${UTC_TO}`));

  // An old camera that writes zeros for a date it doesn't know.
  await put("old-camera/DSC00001.JPG", jpeg(701), ["-EXIF:DateTimeOriginal#=0000:00:00 00:00:00", "-EXIF:CreateDate=2026:05:05 10:10:10"],
    copyTo("2026/05/2026-05-05_101010.jpg", "EXIF CreateDate"));
  await put("old-camera/DSC00002.JPG", jpeg(702), ["-EXIF:DateTimeOriginal#=0000:00:00 00:00:00"],
    copyTo("unknown-date/DSC00002.JPG", "no date found"));

  // Odd names, no dates, and files that aren't photos.
  await put("Día de playa.jpg", jpeg(801), exif("2026:08:15 16:45:00"), copyTo("2026/08/2026-08-15_164500.jpg", "EXIF DateTimeOriginal"));
  await put("Downloads/unnamed.jpg", jpeg(802), [], copyTo("unknown-date/unnamed.jpg", "no date found"));
  await put("unnamed.jpg", jpeg(803), [], copyTo("unknown-date/unnamed_1.jpg", "no date found"));
  await put("Thumbs.db", Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), [], { kind: "left alone" });
  await put("clip.avi", Buffer.from("RIFF\0\0\0\0AVI LIST"), [], { kind: "left alone" });
  await put("DCIM/.thumbnails/1234.jpg", jpeg(901), [], { kind: "left alone" });
  await put(".trashed-1767225600-IMG_0999.jpg", jpeg(902), [], { kind: "left alone" });
  await put("empty.jpg", Buffer.alloc(0), [], { kind: "error" });
  await put("notes.jpg", Buffer.from("not a photo\n"), [], { kind: "error" });
}

interface Line {
  kind: string;
  target?: string;
  how?: string;
  of?: string;
}

/** The plan or result lines, by source path with / separators. */
function lines(stdout: string): Map<string, Line> {
  const found = new Map<string, Line>();
  for (const text of stdout.split("\n")) {
    let m = /^(?:copy|copied) +(.*) -> (.*) \((.*)\)$/.exec(text);
    if (m !== null) {
      found.set(slashed(m[1] ?? ""), { kind: "copy", target: slashed(m[2] ?? ""), how: m[3] ?? "" });
      continue;
    }
    m = /^duplicate +(.*) \(same as (.*) in (?:this import|the library)\)$/.exec(text);
    if (m !== null) {
      found.set(slashed(m[1] ?? ""), { kind: "duplicate", of: slashed(m[2] ?? "") });
      continue;
    }
    m = /^(error|skipped) +(.*?)(?:: | \()/.exec(text);
    if (m !== null) found.set(slashed(m[2] ?? ""), { kind: m[1] ?? "" });
  }
  return found;
}

/** What each expected file should print, and nothing more. */
function expectPlan(stdout: string): void {
  const found = lines(stdout);
  const want = new Map<string, Line>();
  for (const [relative, e] of expected) {
    if (e.kind === "copy") want.set(relative, { kind: "copy", target: e.target, how: e.how });
    else if (e.kind === "duplicate") want.set(relative, { kind: "duplicate", of: e.of });
    else if (e.kind === "error") want.set(relative, { kind: "error" });
  }
  expect(Object.fromEntries(found)).toEqual(Object.fromEntries(want));
}

function summary(stdout: string, label: string): string | undefined {
  return new RegExp(`\\n {2}${label}: +(.*)\\n`).exec(stdout)?.[1];
}

const copies = (): [string, string][] =>
  [...expected].flatMap(([relative, e]) => (e.kind === "copy" ? [[relative, e.target] as [string, string]] : []));

describe("a whole phone export", () => {
  let sourceBefore: Record<string, string>;

  beforeAll(async () => {
    if (inject("distBuilt") !== true) throw new Error("dist/ wasn't built in this run: start the tests with npm test");
    exiftool = startExifTool();
    root = await makeTempDir();
    source = join(root, "export");
    library = join(root, "library");
    await mkdir(source);
    await buildExport();
    sourceBefore = await tree(source);
  }, 60_000);

  afterAll(async () => {
    await exiftool.end();
    await removeTempDir(root);
  });

  it("is planned file by file as expected, with nothing written but the manifest", async () => {
    // A library of its own, so this test doesn't depend on running before --apply.
    const fresh = join(root, "fresh-library");
    const manifest = join(root, "plan.csv");
    const run = await datestamp(["import", source, fresh, "--manifest", manifest]);
    expect(run.code).toBe(1);
    expectPlan(run.stdout);
    expect(summary(run.stdout, "Would copy")).toBe(String(copies().length));
    expect(summary(run.stdout, "Duplicates skipped")).toBe("2");
    expect(summary(run.stdout, "Errors")).toBe("2");
    expect(summary(run.stdout, "Left alone")).toBe("4 other files (.aae 1, .avi 1, .db 1, .json 1), 3 hidden");
    expect(existsSync(fresh)).toBe(false);
    expect(await tree(source)).toEqual(sourceBefore);

    const rows = readManifest(await readFile(manifest, "utf8"));
    expect(rows).toHaveLength(copies().length + 2 + 2);
    for (const [relative, target] of copies()) {
      expect(rows.find((r) => r["source_path"] === join(source, native(relative)))).toMatchObject({
        action: "copy",
        library_path: join(fresh, native(target)),
        modified: MODIFIED.toISOString(),
      });
    }
  });

  it("is planned the same way in --json, with every name exact", async () => {
    const fresh = join(root, "json-library");
    const run = await datestamp(["import", source, fresh, "--json"]);
    expect(run.code).toBe(1);
    expect(run.stdout).toMatch(/^[\x20-\x7e\n]*$/);
    const doc = JSON.parse(run.stdout) as {
      ok: boolean;
      summary: Record<string, unknown>;
      files: { action: string; source_path: string; library_path: string | null; date_from: string | null }[];
    };
    expect(doc.ok).toBe(false);
    expect(doc.summary).toMatchObject({ copies: copies().length, duplicates: 2, errors: 2, hidden: 3 });
    const want: Record<string, unknown> = {};
    for (const [relative, e] of expected) {
      const path = join(source, native(relative));
      if (e.kind === "copy") want[path] = { action: "copy", library_path: join(fresh, native(e.target)), date_from: e.how };
      else if (e.kind === "duplicate") want[path] = { action: "duplicate" };
      else if (e.kind === "error") want[path] = { action: "error" };
    }
    const got: Record<string, unknown> = {};
    for (const f of doc.files) {
      got[f.source_path] =
        f.action === "copy" ? { action: f.action, library_path: f.library_path, date_from: f.date_from } : { action: f.action };
    }
    expect(got).toEqual(want);
    expect(existsSync(fresh)).toBe(false);
  });

  it("is copied as planned, every copy identical with its modified time kept", async () => {
    const run = await datestamp(["import", source, library, "--apply"]);
    expect(run.code).toBe(1);
    expectPlan(run.stdout);
    const libraryAfter = await tree(library);
    const files = Object.entries(libraryAfter).filter(([, value]) => value !== "folder");
    expect(files).toHaveLength(copies().length);
    for (const [relative, target] of copies()) {
      // "sha256 size mtimeNs": the content exactly, the modified time to a microsecond.
      const [copyHash, copySize, copyTime] = (libraryAfter[target] ?? "").split(" ");
      const [sourceHash, sourceSize, sourceTime] = (sourceBefore[relative] ?? "").split(" ");
      expect([copyHash, copySize], `${relative} -> ${target}`).toEqual([sourceHash, sourceSize]);
      const drift = BigInt(copyTime ?? "0") - BigInt(sourceTime ?? "-1000000");
      expect(drift >= -1000n && drift <= 1000n, `${relative}: modified time off by ${drift} ns`).toBe(true);
    }
    expect(await tree(source)).toEqual(sourceBefore);
  });

  it("is all in the library the second time", async () => {
    // The tests run in order as one story; run alone, this one copies first.
    if (!existsSync(library)) await datestamp(["import", source, library, "--apply"]);
    const run = await datestamp(["import", source, library]);
    expect(run.code).toBe(1);
    expect(summary(run.stdout, "Would copy")).toBe("0");
    expect(summary(run.stdout, "Duplicates skipped")).toBe(String(copies().length + 2));
    expect(summary(run.stdout, "Errors")).toBe("2");
    expect(await tree(source)).toEqual(sourceBefore);
  });
});
