// Planning and --apply below the command line: what happens to each file when
// reading, checking or copying it goes wrong. ExifTool is replaced by a reader
// that answers from the file name, and the copy can be made to fail on cue.
import { existsSync } from "node:fs";
import { chmod, mkdir, open, readdir, readFile, symlink, writeFile, type FileHandle } from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CopyError, copyIntoLibrary } from "../src/copy.ts";
import type { FileTags } from "../src/exiftool.ts";
import { applyPlan, makePlan, type Entry, type ReadTags } from "../src/import.ts";
import { checkPaths, PathRefusal } from "../src/paths.ts";
import { countErrors } from "../src/report.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

// mkdir can be given a hook for one path: to fail, or to do something else.
const hooks = vi.hoisted(() => ({ mkdir: undefined as undefined | ((path: string) => Promise<void> | undefined) }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    mkdir: async (path: string, options?: object) => (await hooks.mkdir?.(String(path))) ?? real.mkdir(path, options as never),
  };
});

vi.mock("../src/copy.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/copy.ts")>();
  return { ...real, copyIntoLibrary: vi.fn(real.copyIntoLibrary) };
});

const WINDOWS = process.platform === "win32";
const ROOT_USER = typeof process.getuid === "function" && process.getuid() === 0;
const ZONE = "America/Los_Angeles";

let root = "";
let source = "";

beforeEach(async () => {
  root = await makeTempDir();
  source = join(root, "export");
  await mkdir(source);
});

afterEach(async () => {
  hooks.mkdir = undefined;
  vi.mocked(copyIntoLibrary).mockReset();
  vi.restoreAllMocks();
  await removeTempDir(root);
});

/** A reader that takes the date from names like day2.jpg or day2b.jpg: 2026-11-02 10:00. */
const byName: ReadTags = async (file): Promise<FileTags> => {
  const day = /^day(\d)/.exec(basename(file))?.[1] ?? "1";
  return { dateTimeOriginal: `2026:11:0${day} 10:00:00`, mimeType: "image/jpeg", errors: [] };
};

async function files(names: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(names)) await writeFile(join(source, name), content);
}

async function plan(library = join(root, "library"), read: ReadTags = byName) {
  return makePlan(await checkPaths(source, library), ZONE, read);
}

const summary = (entries: Entry[]): [string, string, string][] =>
  entries.map((e) => [
    e.kind,
    e.relative,
    e.kind === "error" ? e.message : e.kind === "copy" ? e.target.name : e.kind === "duplicate" ? JSON.stringify(e.sameAs) : "",
  ]);

describe("planning", () => {
  it("reports a file ExifTool can't read and plans the rest", async () => {
    await files({ "day1.jpg": "photo 1", "day2.jpg": "photo 2", "day3.jpg": "photo 3" });
    const read: ReadTags = async (file) => {
      if (basename(file) === "day2.jpg") throw new Error("ExifTool timed out");
      return byName(file);
    };
    expect(summary((await plan(undefined, read)).entries)).toEqual([
      ["copy", "day1.jpg", "2026-11-01_100000.jpg"],
      ["error", "day2.jpg", "ExifTool couldn't read it: ExifTool timed out"],
      ["copy", "day3.jpg", "2026-11-03_100000.jpg"],
    ]);
  });

  it("reports a file ExifTool has an error for, even when it calls it a photo", async () => {
    await files({ "day1.jpg": "photo 1", "day2.jpg": "photo 2" });
    const read: ReadTags = async (file) =>
      basename(file) === "day2.jpg" ? { ...(await byName(file)), errors: ["File format error"] } : byName(file);
    expect(summary((await plan(undefined, read)).entries)).toEqual([
      ["copy", "day1.jpg", "2026-11-01_100000.jpg"],
      ["error", "day2.jpg", "ExifTool couldn't read it: File format error"],
    ]);
  });

  it.runIf(!WINDOWS && !ROOT_USER)("reports a source file it can't open and plans the rest", async () => {
    await files({ "day1.jpg": "photo 1", "day2.jpg": "photo 2" });
    await chmod(join(source, "day2.jpg"), 0o000);
    expect(summary((await plan()).entries)).toEqual([
      ["copy", "day1.jpg", "2026-11-01_100000.jpg"],
      ["error", "day2.jpg", expect.stringMatching(/^couldn't read it: .*EACCES/)],
    ]);
  });

  it.runIf(!WINDOWS && !ROOT_USER)("won't copy a file when a library file of its size can't be read", async () => {
    // day1 and day3 both have the locked file's size; day2 doesn't.
    await files({ "day1.jpg": "photo 1", "day2.jpg": "a longer photo 2", "day3.jpg": "photo 3" });
    await mkdir(join(root, "library", "old"), { recursive: true });
    await writeFile(join(root, "library", "old", "x.jpg"), "XXXXXXX");
    await chmod(join(root, "library", "old", "x.jpg"), 0o000);
    expect(summary((await plan()).entries)).toEqual([
      ["error", "day1.jpg", expect.stringMatching(/^couldn't check the library for a copy of it: .*EACCES/)],
      ["copy", "day2.jpg", "2026-11-02_100000.jpg"],
      ["error", "day3.jpg", expect.stringMatching(/^couldn't check the library for a copy of it: .*EACCES/)],
    ]);
  });

  it("files a set of identical files under the name that gives the best date", async () => {
    await mkdir(join(source, "Backup"));
    await mkdir(join(source, "Screenshots"));
    await files({
      [join("Backup", "photo.png")]: "same screenshot",
      [join("Screenshots", "Screenshot_20261125-142233.png")]: "same screenshot",
    });
    const noDate: ReadTags = async () => ({ mimeType: "image/png", errors: [] });
    expect(summary((await plan(undefined, noDate)).entries)).toEqual([
      ["duplicate", join("Backup", "photo.png"), JSON.stringify({ source: join("Screenshots", "Screenshot_20261125-142233.png") })],
      ["copy", join("Screenshots", "Screenshot_20261125-142233.png"), "2026-11-25_142233.png"],
    ]);
  });

  it("files a set of identical files under the first by path when their dates are as good", async () => {
    await files({ "a.jpg": "same", "b.jpg": "same" });
    const noDate: ReadTags = async () => ({ mimeType: "image/jpeg", errors: [] });
    expect(summary((await plan(undefined, noDate)).entries)).toEqual([
      ["copy", "a.jpg", "a.jpg"],
      ["duplicate", "b.jpg", JSON.stringify({ source: "a.jpg" })],
    ]);
  });

  it("reports an empty file as an error, never as a duplicate of an empty library file", async () => {
    await files({ "day1.jpg": "" });
    await mkdir(join(root, "library"), { recursive: true });
    await writeFile(join(root, "library", ".nomedia"), "");
    expect(summary((await plan()).entries)).toEqual([["error", "day1.jpg", "it's empty"]]);
  });

  it("reports a name that isn't valid UTF-8 as an error", async () => {
    const bad = WINDOWS ? [0x61, 0xed, 0xa0, 0x80, 0x2e, 0x6a, 0x70, 0x67] : [0x61, 0xff, 0x2e, 0x6a, 0x70, 0x67];
    await writeFile(Buffer.concat([Buffer.from(source + (WINDOWS ? "\\" : "/")), Buffer.from(bad)]), "photo");
    const entries = (await plan()).entries;
    expect(entries).toEqual([
      {
        kind: "error",
        relative: expect.stringMatching(/^a\u{fffd}+\.jpg$/u),
        message: expect.stringMatching(/^its name isn't valid UTF-8, .*so it was left alone$/),
        badName: true,
      },
    ]);
  });
});

describe("--apply", () => {
  it("stops copying after the disk is full", async () => {
    await files({ "day1.jpg": "photo 1", "day2.jpg": "photo 2", "day3.jpg": "photo 3" });
    const planned = await plan();
    vi.mocked(copyIntoLibrary).mockRejectedValueOnce(new CopyError("the disk is full: ENOSPC", true));
    expect(summary(await applyPlan(planned))).toEqual([
      ["error", "day1.jpg", "couldn't copy: the disk is full: ENOSPC"],
      ["error", "day2.jpg", "not copied: the disk is full"],
      ["error", "day3.jpg", "not copied: the disk is full"],
    ]);
    expect(copyIntoLibrary).toHaveBeenCalledTimes(1);
  });

  it("counts a full disk while making a year or month folder as a full disk", async () => {
    await files({ "day1.jpg": "photo 1", "day2.jpg": "photo 2" });
    const planned = await plan();
    // libraryFolder works on the library's real path, so match the end.
    const year = join("library", "2026");
    hooks.mkdir = async (path) => {
      if (path.endsWith(year)) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      return undefined;
    };
    expect(summary(await applyPlan(planned))).toEqual([
      ["error", "day1.jpg", "couldn't copy: the disk is full: ENOSPC: no space left on device"],
      ["error", "day2.jpg", "not copied: the disk is full"],
    ]);
    expect(copyIntoLibrary).not.toHaveBeenCalled();
  });

  it("doesn't call a file a duplicate of one skipped after a full disk", async () => {
    await files({ "day1.jpg": "photo 1", "day2.jpg": "photo 2", "day2b.jpg": "photo 2" });
    const planned = await plan();
    vi.mocked(copyIntoLibrary).mockRejectedValueOnce(new CopyError("the disk is full: ENOSPC", true));
    expect(summary(await applyPlan(planned))).toEqual([
      ["error", "day1.jpg", "couldn't copy: the disk is full: ENOSPC"],
      ["error", "day2.jpg", "not copied: the disk is full"],
      ["error", "day2b.jpg", "not copied: it's the same as day2.jpg, whose copy failed"],
    ]);
  });

  it("goes on after any other failed copy", async () => {
    await files({ "day1.jpg": "photo 1", "day2.jpg": "photo 2" });
    const planned = await plan();
    vi.mocked(copyIntoLibrary).mockRejectedValueOnce(new CopyError("EIO: bad sector"));
    expect((await applyPlan(planned)).map((r) => r.kind)).toEqual(["error", "copy"]);
    expect(await readdir(join(root, "library", "2026", "11"))).toEqual(["2026-11-02_100000.jpg"]);
  });

  it("doesn't call a file a duplicate of a copy that failed", async () => {
    await files({ "day1.jpg": "same photo", "day1b.jpg": "same photo" });
    const planned = await plan();
    expect(summary(planned.entries)).toEqual([
      ["copy", "day1.jpg", "2026-11-01_100000.jpg"],
      ["duplicate", "day1b.jpg", JSON.stringify({ source: "day1.jpg" })],
    ]);
    vi.mocked(copyIntoLibrary).mockRejectedValueOnce(new CopyError("EIO: bad sector"));
    expect(summary(await applyPlan(planned))).toEqual([
      ["error", "day1.jpg", "couldn't copy: EIO: bad sector"],
      ["error", "day1b.jpg", "not copied: it's the same as day1.jpg, whose copy failed"],
    ]);
  });

  it("knows a copy failed even when its duplicate comes first in the plan", async () => {
    await mkdir(join(source, "Backup"));
    await mkdir(join(source, "Screenshots"));
    await files({
      [join("Backup", "photo.png")]: "same screenshot",
      [join("Screenshots", "Screenshot_20261125-142233.png")]: "same screenshot",
    });
    const planned = await plan(undefined, async () => ({ mimeType: "image/png", errors: [] }));
    vi.mocked(copyIntoLibrary).mockRejectedValueOnce(new CopyError("EIO: bad sector"));
    const shot = join("Screenshots", "Screenshot_20261125-142233.png");
    expect(summary(await applyPlan(planned))).toEqual([
      ["error", join("Backup", "photo.png"), `not copied: it's the same as ${shot}, whose copy failed`],
      ["error", shot, "couldn't copy: EIO: bad sector"],
    ]);
  });

  it("reports the name a copy really got, and keeps the names the plan gave other files", async () => {
    await files({ "day1.jpg": "photo a", "day1b.jpg": "photo b" });
    const planned = await plan();
    expect(summary(planned.entries).map(([, , name]) => name)).toEqual(["2026-11-01_100000.jpg", "2026-11-01_100000_1.jpg"]);
    const folder = join(root, "library", "2026", "11");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "2026-11-01_100000.jpg"), "arrived after the plan");

    expect(summary(await applyPlan(planned))).toEqual([
      ["copy", "day1.jpg", "2026-11-01_100000_2.jpg"],
      ["copy", "day1b.jpg", "2026-11-01_100000_1.jpg"],
    ]);
    expect(await readFile(join(folder, "2026-11-01_100000.jpg"), "utf8")).toBe("arrived after the plan");
    expect(await readFile(join(folder, "2026-11-01_100000_2.jpg"), "utf8")).toBe("photo a");
  });

  it("passes on a problem after a copy was in place, and it counts as an error", async () => {
    await files({ "day1.jpg": "photo 1" });
    const planned = await plan();
    const probe = await open(source, "r");
    const prototype = Object.getPrototypeOf(probe) as FileHandle;
    await probe.close();
    const realSync = prototype.sync;
    vi.spyOn(prototype, "sync").mockImplementation(async function (this: FileHandle) {
      if ((await this.stat()).isDirectory()) throw Object.assign(new Error("EINVAL: can't flush"), { code: "EINVAL" });
      return realSync.call(this);
    });
    const results = await applyPlan(planned);
    expect(results).toEqual([expect.objectContaining({ kind: "copy", warnings: [expect.stringMatching(/couldn't flush the folder/)] })]);
    expect(countErrors({ ...planned, apply: true, zone: ZONE, entries: results })).toBe(1);
  });

  describe("checks the folders again before writing anything", () => {
    it("refuses a library that turned out to be the source once created", async () => {
      await files({ "day1.jpg": "photo 1" });
      const library = join(root, "library");
      const planned = await plan(library);
      hooks.mkdir = async (path) => {
        if (path !== library) return undefined;
        await symlink(source, library, "junction");
      };
      await expect(applyPlan(planned)).rejects.toThrow(PathRefusal);
      expect(copyIntoLibrary).not.toHaveBeenCalled();
      expect(await readdir(source)).toEqual(["day1.jpg"]);
    });

    it("refuses a library that became a link to the source after the plan", async () => {
      await files({ "day1.jpg": "photo 1" });
      const planned = await plan();
      await symlink(source, join(root, "library"), "junction");
      await expect(applyPlan(planned)).rejects.toThrow(PathRefusal);
      expect(copyIntoLibrary).not.toHaveBeenCalled();
      expect(await readdir(source)).toEqual(["day1.jpg"]);
    });

    it("refuses before creating the library, when a folder above it became a link to the source", async () => {
      await files({ "day1.jpg": "photo 1" });
      const planned = await plan(join(root, "above", "library"));
      await symlink(source, join(root, "above"), "junction");
      await expect(applyPlan(planned)).rejects.toThrow(PathRefusal);
      expect(existsSync(join(source, "library"))).toBe(false);
      expect(await readdir(source)).toEqual(["day1.jpg"]);
    });
  });
});
