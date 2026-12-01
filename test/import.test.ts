// datestamp import, run the way a user runs it: node dist/cli.js import ...
// on synthetic photos and videos in temporary folders.
import { execFile, execFileSync, type ExecFileException } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { ExifTool } from "exiftool-vendored";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { startExifTool } from "../src/exiftool.ts";
import { jpeg, movie, png, writeMedia } from "./media.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const WINDOWS = process.platform === "win32";
const ROOT_USER = typeof process.getuid === "function" && process.getuid() === 0;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

async function datestamp(args: string[], env: Record<string, string> = {}): Promise<Run> {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      // Under the test's own 30-second limit, so a hung run ends with its test.
      timeout: 25_000,
      env: { ...process.env, ...env },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as ExecFileException & { stdout?: string; stderr?: string };
    if (typeof failed.code !== "number") throw error;
    return { code: failed.code, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Every entry under `root`: files with their hash, size and modified time. */
async function tree(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(folder: string, prefix: string): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) out[key] = "link";
      else if (entry.isDirectory()) {
        out[key] = "folder";
        await walk(path, key);
      } else {
        const info = await stat(path, { bigint: true });
        out[key] = `${sha256(await readFile(path))} ${info.size} ${info.mtimeNs}`;
      }
    }
  }
  await walk(root, "");
  return out;
}

/** The library's files as "relative/path": "sha256", folders left out. */
async function libraryFiles(library: string): Promise<Record<string, string>> {
  const all = await tree(library);
  return Object.fromEntries(
    Object.entries(all)
      .filter(([, value]) => value !== "folder")
      .map(([key, value]) => [key, value.split(" ")[0] ?? ""]),
  );
}

async function hashOf(path: string): Promise<string> {
  return sha256(await readFile(path));
}

/** A plan or result line, with the paths written the way this OS writes them. */
function line(label: string, from: string, rest: string): string {
  return `${label.padEnd(10)} ${join(...from.split("/"))}${rest}`;
}
const lib = (path: string): string => join(...path.split("/"));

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
  await chmod(source, 0o755).catch(() => undefined);
  await removeTempDir(root);
});

async function put(relative: string, bytes: Buffer, tags: Record<string, string> = {}): Promise<string> {
  const path = join(source, ...relative.split("/"));
  await mkdir(dirname(path), { recursive: true });
  await writeMedia(exiftool, path, bytes, tags);
  return path;
}

/** A small export with one file for each way a date is found. */
async function typicalExport(): Promise<void> {
  await put("IMG_0001.JPG", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33", "EXIF:CreateDate": "2026:11:25 14:22:40" });
  await put("IMG_0002.JPG", jpeg(2), { "EXIF:CreateDate": "2026:11:25 15:00:00" });
  await put("clip.MOV", movie({ created: new Date(Date.UTC(2026, 10, 25, 22, 22, 34)) }), {
    "Keys:CreationDate": "2026:11:25 14:22:34-08:00",
  });
  await put("VID.mp4", movie({ created: new Date(Date.UTC(2027, 0, 1, 5, 0, 0)), brand: "isom", headerAtEnd: true }));
  await put("PXL_20261126_010000000.jpg", jpeg(3));
  await put("Screenshot_20261125-180000.png", png(4));
  await put("IMG-20261125-WA0001.jpg", jpeg(5));
  await put("DCIM/sub/notes photo.jpg", jpeg(6));
  await put("edits.AAE", Buffer.from("<plist/>"));
  await put(".thumbnails/thumb.jpg", jpeg(7));
}

const TYPICAL_PLAN = [
  line("copy", "DCIM/sub/notes photo.jpg", ` -> ${lib("unknown-date/notes photo.jpg")} (no date found)`),
  line("copy", "IMG-20261125-WA0001.jpg", ` -> ${lib("2026/11/2026-11-25_IMG-20261125-WA0001.jpg")} (file name, date only)`),
  line("copy", "IMG_0001.JPG", ` -> ${lib("2026/11/2026-11-25_142233.jpg")} (EXIF DateTimeOriginal)`),
  line("copy", "IMG_0002.JPG", ` -> ${lib("2026/11/2026-11-25_150000.jpg")} (EXIF CreateDate)`),
  line("copy", "PXL_20261126_010000000.jpg", ` -> ${lib("2026/11/2026-11-25_170000.jpg")} (file name, UTC to America/Los_Angeles)`),
  line("copy", "Screenshot_20261125-180000.png", ` -> ${lib("2026/11/2026-11-25_180000.png")} (file name)`),
  line("copy", "VID.mp4", ` -> ${lib("2026/12/2026-12-31_210000.mp4")} (QuickTime CreateDate, UTC to America/Los_Angeles)`),
  line("copy", "clip.MOV", ` -> ${lib("2026/11/2026-11-25_142234.mov")} (QuickTime CreationDate)`),
];

function planLines(stdout: string): string[] {
  return stdout.split("\n").filter((l) => /^(?:copy|copied|duplicate|error|skipped) /.test(l));
}

describe("datestamp import", () => {
  it("documents itself", async () => {
    const run = await datestamp(["import", "--help"]);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("Usage: datestamp import [options] <source> <library>");
    expect(run.stdout).toContain("--apply");
    expect(run.stdout).toContain("--tz <zone>");
    // Commander wraps the help at 80 columns.
    expect(run.stdout.replace(/\s+/g, " ")).toContain('dates stored in UTC (most videos, Pixel file names) (default: "America/Los_Angeles")');
  });

  it("needs a source and a library", async () => {
    const run = await datestamp(["import", source]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("missing required argument 'library'");
  });

  // An unquoted space, as in import My Photos lib, must not run with the wrong folders.
  it("refuses an extra argument before doing anything", async () => {
    const run = await datestamp(["import", source, library, "extra", "--apply"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("too many arguments");
    await expect(lstat(library)).rejects.toThrow(/ENOENT/);
  });

  it("refuses an option it doesn't know, such as a misspelt --apply", async () => {
    const run = await datestamp(["import", source, library, "--aply"]);
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("unknown option '--aply'");
    await expect(lstat(library)).rejects.toThrow(/ENOENT/);
  });

  describe("dry run", () => {
    it("prints the plan and the summary, and changes nothing anywhere", async () => {
      await typicalExport();
      const sourceBefore = await tree(source);
      const run = await datestamp(["import", source, library]);

      expect(run.stderr).toBe("");
      expect(run.code).toBe(0);
      expect(run.stdout).toContain("Dry run: nothing will be written. Add --apply to copy.");
      expect(run.stdout).toContain(`Library: ${library} (doesn't exist yet)`);
      expect(planLines(run.stdout)).toEqual(TYPICAL_PLAN);
      expect(run.stdout).toMatch(/Summary \(dry run\):\n {2}Would copy: +8\n {2}Duplicates skipped: +0\n {2}Dates from file names: +3\n {2}Unknown dates: +1\n {2}Errors: +0\n/);
      expect(run.stdout).toMatch(/\n {2}Left alone: +1 other file \(\.aae 1\), 1 hidden\n/);
      expect(run.stdout).toContain(`Unknown dates, filed in unknown-date:\n  ${join("DCIM", "sub", "notes photo.jpg")}`);

      expect(await tree(source)).toEqual(sourceBefore);
      await expect(lstat(library)).rejects.toThrow(/ENOENT/);
    });

    it("leaves an existing library exactly as it was", async () => {
      await typicalExport();
      await mkdir(join(library, "2026", "11"), { recursive: true });
      await writeFile(join(library, "2026", "11", "2026-11-25_142233.jpg"), "an older photo");
      const before = await tree(library);
      const run = await datestamp(["import", source, library]);
      expect(run.code).toBe(0);
      expect(planLines(run.stdout)).toContain(line("copy", "IMG_0001.JPG", ` -> ${lib("2026/11/2026-11-25_142233_1.jpg")} (EXIF DateTimeOriginal)`));
      expect(await tree(library)).toEqual(before);
    });

    it.each(["UTC", "America/Los_Angeles", "Asia/Tokyo"])("names every file the same with the machine in %s", async (zone) => {
      await typicalExport();
      const run = await datestamp(["import", source, library], { TZ: zone });
      expect(planLines(run.stdout)).toEqual(TYPICAL_PLAN);
    });

    it("converts only UTC dates with --tz", async () => {
      await typicalExport();
      // Written in lower case: the zone is spelled the canonical way in the output.
      const run = await datestamp(["import", source, library, "--tz", "asia/tokyo"]);
      expect(run.stdout).toContain("Time zone for dates stored in UTC: Asia/Tokyo\n");
      const plan = planLines(run.stdout);
      expect(plan).toContain(line("copy", "VID.mp4", ` -> ${lib("2027/01/2027-01-01_140000.mp4")} (QuickTime CreateDate, UTC to Asia/Tokyo)`));
      expect(plan).toContain(line("copy", "PXL_20261126_010000000.jpg", ` -> ${lib("2026/11/2026-11-26_100000.jpg")} (file name, UTC to Asia/Tokyo)`));
      expect(plan).toContain(line("copy", "IMG_0001.JPG", ` -> ${lib("2026/11/2026-11-25_142233.jpg")} (EXIF DateTimeOriginal)`));
      expect(plan).toContain(line("copy", "clip.MOV", ` -> ${lib("2026/11/2026-11-25_142234.mov")} (QuickTime CreationDate)`));
    });

    it.each(["Mars/Phobos", "", "local"])("refuses the time zone %j before doing anything", async (zone) => {
      await typicalExport();
      const run = await datestamp(["import", source, library, "--tz", zone]);
      expect(run.code).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toMatch(/isn't a time zone/);
    });
  });

  describe("--apply", () => {
    it("copies every file, identical, to its place, and leaves the source alone", async () => {
      await typicalExport();
      await utimes(join(source, "IMG_0001.JPG"), new Date("2026-11-26T08:00:00Z"), new Date("2026-11-26T08:00:00Z"));
      const sourceBefore = await tree(source);
      const run = await datestamp(["import", source, library, "--apply"]);

      expect(run.stderr).toBe("");
      expect(run.code).toBe(0);
      expect(run.stdout).toContain("Copying into the library.");
      expect(planLines(run.stdout)).toEqual(TYPICAL_PLAN.map((l) => l.replace(/^copy {7}/, "copied     ")));
      expect(run.stdout).toMatch(/Summary:\n {2}Copied: +8\n/);
      expect(await tree(source)).toEqual(sourceBefore);

      expect(await libraryFiles(library)).toEqual({
        "unknown-date/notes photo.jpg": await hashOf(join(source, "DCIM", "sub", "notes photo.jpg")),
        "2026/11/2026-11-25_IMG-20261125-WA0001.jpg": await hashOf(join(source, "IMG-20261125-WA0001.jpg")),
        "2026/11/2026-11-25_142233.jpg": await hashOf(join(source, "IMG_0001.JPG")),
        "2026/11/2026-11-25_150000.jpg": await hashOf(join(source, "IMG_0002.JPG")),
        "2026/11/2026-11-25_170000.jpg": await hashOf(join(source, "PXL_20261126_010000000.jpg")),
        "2026/11/2026-11-25_180000.png": await hashOf(join(source, "Screenshot_20261125-180000.png")),
        "2026/12/2026-12-31_210000.mp4": await hashOf(join(source, "VID.mp4")),
        "2026/11/2026-11-25_142234.mov": await hashOf(join(source, "clip.MOV")),
      });
      const copy = await stat(join(library, "2026", "11", "2026-11-25_142233.jpg"));
      expect(copy.mtime.toISOString()).toBe("2026-11-26T08:00:00.000Z");
    });

    it("keeps every tag ExifTool reads", async () => {
      await typicalExport();
      await datestamp(["import", source, library, "--apply"]);
      const everything = ["-G", "-a", "-all"];
      const withoutFileTags = (tags: Record<string, unknown>): Record<string, unknown> =>
        Object.fromEntries(Object.entries(tags).filter(([key]) => !/^(?:File|System|SourceFile)\b/.test(key)));
      for (const [from, to] of [
        ["IMG_0001.JPG", "2026/11/2026-11-25_142233.jpg"],
        ["clip.MOV", "2026/11/2026-11-25_142234.mov"],
      ] as const) {
        const before = await exiftool.readRaw(join(source, from), { readArgs: everything });
        const after = await exiftool.readRaw(join(library, ...to.split("/")), { readArgs: everything });
        expect(withoutFileTags(after as unknown as Record<string, unknown>)).toEqual(
          withoutFileTags(before as unknown as Record<string, unknown>),
        );
      }
    });

    it("copies nothing the second time: every file is already in the library", async () => {
      await typicalExport();
      await datestamp(["import", source, library, "--apply"]);
      const libraryBefore = await tree(library);
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(run.code).toBe(0);
      expect(run.stdout).toMatch(/Copied: +0\n {2}Duplicates skipped: +8\n/);
      expect(planLines(run.stdout)).toContain(
        line("duplicate", "IMG_0001.JPG", ` (same as ${lib("2026/11/2026-11-25_142233.jpg")} in the library)`),
      );
      expect(await tree(library)).toEqual(libraryBefore);
    });

    it("creates a library that doesn't exist yet, folders and all", async () => {
      await put("IMG_0001.JPG", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      const deep = join(root, "new", "deeper", "library");
      const run = await datestamp(["import", source, deep, "--apply"]);
      expect(run.code).toBe(0);
      expect(Object.keys(await libraryFiles(deep))).toEqual(["2026/11/2026-11-25_142233.jpg"]);
    });
  });

  describe("duplicates and collisions", () => {
    it("copies a file that appears twice in the source once", async () => {
      await put("a.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      await mkdir(join(source, "backup"));
      await writeFile(join(source, "backup", "a copy.jpg"), await readFile(join(source, "a.jpg")));
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(planLines(run.stdout)).toEqual([
        line("copied", "a.jpg", ` -> ${lib("2026/11/2026-11-25_142233.jpg")} (EXIF DateTimeOriginal)`),
        line("duplicate", "backup/a copy.jpg", " (same as a.jpg in this import)"),
      ]);
      expect(run.stdout).toMatch(/Copied: +1\n {2}Duplicates skipped: +1\n/);
      expect(Object.keys(await libraryFiles(library))).toEqual(["2026/11/2026-11-25_142233.jpg"]);
    });

    it("finds a duplicate already in the library under any name", async () => {
      await put("a.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      await mkdir(join(library, "old"), { recursive: true });
      await writeFile(join(library, "old", "renamed.jpg"), await readFile(join(source, "a.jpg")));
      await writeFile(join(library, "old", "same-size.jpg"), Buffer.alloc((await stat(join(source, "a.jpg"))).size, 1));
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(planLines(run.stdout)).toEqual([line("duplicate", "a.jpg", ` (same as ${lib("old/renamed.jpg")} in the library)`)]);
    });

    it("gives two different photos from the same second their own names", async () => {
      await put("a.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      await put("b.jpg", jpeg(2), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      await mkdir(join(library, "2026", "11"), { recursive: true });
      await writeFile(join(library, "2026", "11", "2026-11-25_142233.JPG"), "someone else's photo");
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(planLines(run.stdout)).toEqual([
        line("copied", "a.jpg", ` -> ${lib("2026/11/2026-11-25_142233_1.jpg")} (EXIF DateTimeOriginal)`),
        line("copied", "b.jpg", ` -> ${lib("2026/11/2026-11-25_142233_2.jpg")} (EXIF DateTimeOriginal)`),
      ]);
      expect(await readFile(join(library, "2026", "11", "2026-11-25_142233.JPG"), "utf8")).toBe("someone else's photo");
    });

    it("gives out suffixes in the same order on every system", async () => {
      // As raw text, Windows' separator (\) sorts after "[" and Linux's (/) before it.
      await put("x/photo.jpg", jpeg(1));
      await put("x[1]/photo.jpg", jpeg(2));
      const run = await datestamp(["import", source, library]);
      expect(planLines(run.stdout)).toEqual([
        line("copy", "x/photo.jpg", ` -> ${lib("unknown-date/photo.jpg")} (no date found)`),
        line("copy", "x[1]/photo.jpg", ` -> ${lib("unknown-date/photo_1.jpg")} (no date found)`),
      ]);
    });

    it("keeps names apart that differ only in case, the same on every system", async () => {
      await put("IMG.JPG", jpeg(1));
      await put("sub/img.jpg", jpeg(2));
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(planLines(run.stdout)).toEqual([
        line("copied", "IMG.JPG", ` -> ${lib("unknown-date/IMG.JPG")} (no date found)`),
        line("copied", "sub/img.jpg", ` -> ${lib("unknown-date/img_1.jpg")} (no date found)`),
      ]);
    });
  });

  describe("errors", () => {
    it("doesn't copy a file that isn't really a photo, copies the rest, and exits 1", async () => {
      await put("good.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      await put("fake.jpg", Buffer.from("just some text"));
      await put("empty.jpg", Buffer.alloc(0));
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(run.code).toBe(1);
      expect(planLines(run.stdout)).toEqual([
        line("error", "empty.jpg", ": it's empty"),
        line("error", "fake.jpg", ": it isn't a photo or video (ExifTool reads it as text/plain)"),
        line("copied", "good.jpg", ` -> ${lib("2026/11/2026-11-25_142233.jpg")} (EXIF DateTimeOriginal)`),
      ]);
      expect(run.stdout).toMatch(/Copied: +1\n(?:.*\n){3} {2}Errors: +2\n/);
      expect(run.stdout).toContain(`Errors:\n  empty.jpg: it's empty\n  fake.jpg:`);
      expect(Object.keys(await libraryFiles(library))).toEqual(["2026/11/2026-11-25_142233.jpg"]);
    });

    it.runIf(!WINDOWS && !ROOT_USER)("reports a source folder it can't read, copies the rest, and exits 1", async () => {
      await put("good.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      await put("locked/hidden.jpg", jpeg(2));
      await chmod(join(source, "locked"), 0o000);
      try {
        const run = await datestamp(["import", source, library, "--apply"]);
        expect(run.code).toBe(1);
        expect(run.stdout).toMatch(/ {2}Errors: +1\n/);
        expect(run.stdout).toMatch(/Errors:\n {2}locked: couldn't read the folder: .*EACCES/);
        expect(Object.keys(await libraryFiles(library))).toEqual(["2026/11/2026-11-25_142233.jpg"]);
      } finally {
        await chmod(join(source, "locked"), 0o755);
      }
    });

    it("exits 1 for a dry run with errors too", async () => {
      await put("fake.jpg", Buffer.from("just some text"));
      const run = await datestamp(["import", source, library]);
      expect(run.code).toBe(1);
      await expect(lstat(library)).rejects.toThrow(/ENOENT/);
    });
  });

  describe("refuses bad paths before doing anything", () => {
    it.each([
      ["a library inside the source", (): string => join(source, "library"), /library is inside the source/],
      ["the source as the library", (): string => source, /same folder/],
    ])("%s", async (_label, libraryPath, message) => {
      await typicalExport();
      const before = await tree(source);
      const run = await datestamp(["import", source, libraryPath(), "--apply"]);
      expect(run.code).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toMatch(message);
      expect(await tree(source)).toEqual(before);
    });

    it("and escapes the folder names in its message", async () => {
      const odd = join(root, "export\u{202e}gpj");
      await mkdir(odd);
      const run = await datestamp(["import", odd, join(odd, "library"), "--apply"]);
      expect(run.code).toBe(1);
      expect(run.stderr).not.toMatch(/\u{202e}/u);
      expect(run.stderr).toContain("export\\u{202e}gpj");
    });

    it("a source inside the library", async () => {
      const inner = join(library, "incoming");
      await mkdir(inner, { recursive: true });
      await writeFile(join(inner, "a.jpg"), jpeg(1));
      const before = await tree(library);
      const run = await datestamp(["import", inner, library, "--apply"]);
      expect(run.code).toBe(1);
      expect(run.stderr).toMatch(/source is inside the library/);
      expect(await tree(library)).toEqual(before);
    });
  });

  describe("links and odd names", () => {
    it("doesn't follow a folder link out of the source", async () => {
      await put("real.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      const outside = join(root, "outside");
      await mkdir(outside);
      await writeFile(join(outside, "private.jpg"), jpeg(9));
      await symlink(outside, join(source, "linked"), "junction");
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(run.code).toBe(0);
      expect(planLines(run.stdout)).toEqual([
        line("skipped", "linked", " (a link, not followed)"),
        line("copied", "real.jpg", ` -> ${lib("2026/11/2026-11-25_142233.jpg")} (EXIF DateTimeOriginal)`),
      ]);
      expect(run.stdout).toMatch(/\n {2}Left alone: +1 link\n/);
      expect(Object.keys(await libraryFiles(library))).toEqual(["2026/11/2026-11-25_142233.jpg"]);
    });

    it("refuses a library folder that leads outside the library, and writes nothing there", async () => {
      await put("a.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      await put("b.jpg", jpeg(2), { "EXIF:DateTimeOriginal": "2027:01:01 10:00:00" });
      const outside = join(root, "outside");
      await mkdir(outside);
      await mkdir(library);
      await symlink(outside, join(library, "2026"), "junction");
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(run.code).toBe(1);
      expect(planLines(run.stdout)).toEqual([
        line("error", "a.jpg", `: couldn't copy: the library folder ${join(library, "2026", "11")} leads outside the library`),
        line("copied", "b.jpg", ` -> ${lib("2027/01/2027-01-01_100000.jpg")} (EXIF DateTimeOriginal)`),
      ]);
      expect(await readdir(outside)).toEqual([]);
    });

    it("escapes control and direction characters in names it prints", async () => {
      const name = WINDOWS ? "evil\u{202e}gpj.jpg" : "evil\u{1b}[2J\u{202e}gpj.jpg";
      await put(name, jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      const run = await datestamp(["import", source, library]);
      expect(run.stdout).not.toMatch(/[\u{1b}\u{202e}]/u);
      expect(run.stdout).toContain(WINDOWS ? "evil\\u{202e}gpj.jpg" : "evil\\u{1b}[2J\\u{202e}gpj.jpg");
    });

    it.each(["-if 1.jpg", "-@ args.jpg", "--apply.jpg", "photo with  spaces.jpg"])("imports a file named %j like any other", async (name) => {
      await put(name, jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(run.code).toBe(0);
      expect(planLines(run.stdout)).toEqual([line("copied", name, ` -> ${lib("2026/11/2026-11-25_142233.jpg")} (EXIF DateTimeOriginal)`)]);
    });

    it.runIf(!WINDOWS)("leaves a named pipe alone, without opening it", async () => {
      await put("a.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      execFileSync("mkfifo", [join(source, "pipe.jpg")]);
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(run.code).toBe(0);
      expect(planLines(run.stdout)).toEqual([
        line("copied", "a.jpg", ` -> ${lib("2026/11/2026-11-25_142233.jpg")} (EXIF DateTimeOriginal)`),
        line("skipped", "pipe.jpg", " (not a regular file)"),
      ]);
      expect(run.stdout).toMatch(/\n {2}Left alone: +1 special file\n/);
    });

    it.runIf(!WINDOWS && !ROOT_USER)("stops plainly when part of the library can't be read, and changes nothing", async () => {
      await put("a.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      await mkdir(join(library, "2026", "locked"), { recursive: true });
      await writeFile(join(library, "2026", "locked", "old.jpg"), "an older photo");
      const before = await tree(library);
      await chmod(join(library, "2026", "locked"), 0o000);
      let run: Run;
      try {
        run = await datestamp(["import", source, library, "--apply"]);
      } finally {
        await chmod(join(library, "2026", "locked"), 0o755);
      }
      expect(run.code).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toMatch(/^datestamp: couldn't read the library folder .*locked: .*EACCES/);
      expect(run.stderr).not.toMatch(/\n\s+at /);
      expect(await tree(library)).toEqual(before);
    });

    it.runIf(!WINDOWS && !ROOT_USER)("says plainly when it can't check a folder, without a stack trace", async () => {
      const locked = join(root, "locked");
      await mkdir(join(locked, "export"), { recursive: true });
      await chmod(locked, 0o000);
      try {
        const run = await datestamp(["import", join(locked, "export"), library]);
        expect(run.code).toBe(1);
        expect(run.stdout).toBe("");
        expect(run.stderr).toMatch(/^datestamp: couldn't check the folders: .*EACCES/);
        expect(run.stderr).not.toMatch(/\n\s+at /);
      } finally {
        await chmod(locked, 0o755);
      }
    });

    it.runIf(!WINDOWS && !ROOT_USER)("imports from a read-only source folder of read-only files", async () => {
      const file = await put("a.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      await chmod(file, 0o444);
      await chmod(source, 0o555);
      const run = await datestamp(["import", source, library, "--apply"]);
      expect(run.code).toBe(0);
      expect(Object.keys(await libraryFiles(library))).toEqual(["2026/11/2026-11-25_142233.jpg"]);
    });

    it("works with paths longer than Windows' old 260-character limit", async () => {
      let deep = source;
      for (let i = 0; i < 5; i++) deep = join(deep, `a rather long folder name for testing paths ${i}`);
      await mkdir(deep, { recursive: true });
      await writeMedia(exiftool, join(deep, "IMG_20261125_142233.jpg"), jpeg(1));
      expect(join(deep, "IMG_20261125_142233.jpg").length).toBeGreaterThan(260);
      const longLibrary = join(root, `${"library-".repeat(12)}x`, `${"nested-".repeat(12)}x`);
      const run = await datestamp(["import", source, longLibrary, "--apply"]);
      expect(run.code).toBe(0);
      expect(Object.keys(await libraryFiles(longLibrary))).toEqual(["2026/11/2026-11-25_142233.jpg"]);
    });
  });

  it("files a video with no date set in unknown-date", async () => {
    await put("unset.mp4", movie({ brand: "isom" }));
    const run = await datestamp(["import", source, library]);
    expect(run.code).toBe(0);
    expect(planLines(run.stdout)).toEqual([line("copy", "unset.mp4", ` -> ${lib("unknown-date/unset.mp4")} (no date found)`)]);
  });

  it("sets aside temporary files an earlier run left behind", async () => {
    await put("a.jpg", jpeg(1), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
    await mkdir(join(library, "2026", "11"), { recursive: true });
    const leftover = join(library, "2026", "11", ".datestamp-0123456789abcdef.tmp");
    await writeFile(leftover, await readFile(join(source, "a.jpg")));
    const run = await datestamp(["import", source, library, "--apply"]);
    expect(run.code).toBe(0);
    expect(planLines(run.stdout)).toEqual([line("copied", "a.jpg", ` -> ${lib("2026/11/2026-11-25_142233.jpg")} (EXIF DateTimeOriginal)`)]);
    expect(run.stdout).toContain(`Temporary files left by an earlier run (safe to delete):\n  ${leftover}`);
  });
});
