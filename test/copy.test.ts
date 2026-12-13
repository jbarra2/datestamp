// Safety rules 2, 3 and 5: copies are identical and keep the modified time,
// never overwrite, and go through a checked, flushed temporary file.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, open, readdir, readFile, realpath, stat, symlink, utimes, writeFile, type FileHandle } from "node:fs/promises";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyIntoLibrary, CopyError, isOutside, libraryFolder, type CopyJob } from "../src/copy.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

let root = "";
let library = "";
let folder = "";

const sha256 = (bytes: Buffer | string): string => createHash("sha256").update(bytes).digest("hex");
const nothingTaken = (): boolean => false;

beforeEach(async () => {
  root = await makeTempDir();
  library = join(root, "library");
  folder = join(library, "2026", "11");
  await mkdir(folder, { recursive: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await removeTempDir(root);
});

async function sourceFile(name: string, content: string): Promise<CopyJob> {
  const path = join(root, name);
  await writeFile(path, content);
  return { source: path, sha256: sha256(content), size: Buffer.byteLength(content), folder, name: "2026-11-25_142233.jpg" };
}

async function snapshot(path: string): Promise<{ sha256: string; size: number; mtimeNs: bigint }> {
  const info = await stat(path, { bigint: true });
  return { sha256: sha256(await readFile(path)), size: Number(info.size), mtimeNs: info.mtimeNs };
}

async function tempFilesIn(dir: string): Promise<string[]> {
  return (await readdir(dir)).filter((name) => name.startsWith(".datestamp-"));
}

describe("copyIntoLibrary", () => {
  it("makes a bit-for-bit copy under the planned name, and leaves no temporary file", async () => {
    const job = await sourceFile("IMG_1234.JPG", "photo bytes");
    const copied = await copyIntoLibrary(job, nothingTaken);
    expect(copied).toEqual({ path: join(folder, job.name), name: job.name, warnings: [] });
    expect(sha256(await readFile(copied.path))).toBe(job.sha256);
    expect(await tempFilesIn(folder)).toEqual([]);
  });

  it("keeps the source's modified time", async () => {
    const job = await sourceFile("old.jpg", "old photo");
    await utimes(job.source, new Date("2001-02-03T04:05:06.789Z"), new Date("2001-02-03T04:05:06.789Z"));
    const copied = await copyIntoLibrary(job, nothingTaken);
    expect((await stat(copied.path)).mtime.toISOString()).toBe("2001-02-03T04:05:06.789Z");
  });

  it("keeps a modified time with more than millisecond precision to within a microsecond", async () => {
    const job = await sourceFile("fresh.jpg", "fresh photo");
    // 2001-09-09 01:46:40.1234567 UTC: a time with a fraction of a millisecond.
    await utimes(job.source, 1_000_000_000.1234567, 1_000_000_000.1234567);
    const source = await stat(job.source, { bigint: true });
    expect(source.mtimeNs % 1_000_000n, "the source keeps a fraction of a millisecond").not.toBe(0n);
    const copied = await copyIntoLibrary(job, nothingTaken);
    const difference = (await stat(copied.path, { bigint: true })).mtimeNs - source.mtimeNs;
    expect(difference < 1000n && difference > -1000n, `off by ${difference} ns`).toBe(true);
  });

  it("leaves the source exactly as it was, even when it is read-only", async () => {
    const job = await sourceFile("ro.jpg", "read-only photo");
    await chmod(job.source, 0o444);
    const before = await snapshot(job.source);
    await copyIntoLibrary(job, nothingTaken);
    expect(await snapshot(job.source)).toEqual(before);
    await chmod(job.source, 0o644);
  });

  it("never overwrites a file that appeared under the planned name: it takes the next suffix", async () => {
    const job = await sourceFile("new.jpg", "new photo");
    await writeFile(join(folder, job.name), "someone else's photo");
    const copied = await copyIntoLibrary(job, nothingTaken);
    expect(copied.name).toBe("2026-11-25_142233_1.jpg");
    expect(await readFile(join(folder, job.name), "utf8")).toBe("someone else's photo");
    expect(await readFile(copied.path, "utf8")).toBe("new photo");
  });

  it("never overwrites a name that differs only in case", async () => {
    const job = await sourceFile("new.jpg", "new photo");
    await writeFile(join(folder, "2026-11-25_142233.JPG"), "upper-case photo");
    const copied = await copyIntoLibrary(job, (name) => name.toLowerCase() === "2026-11-25_142233.jpg");
    expect(copied.name).toBe("2026-11-25_142233_1.jpg");
    expect(await readFile(join(folder, "2026-11-25_142233.JPG"), "utf8")).toBe("upper-case photo");
  });

  it("skips names the plan has already given out", async () => {
    const job = await sourceFile("new.jpg", "new photo");
    const taken = new Set(["2026-11-25_142233.jpg", "2026-11-25_142233_1.jpg"]);
    expect((await copyIntoLibrary(job, (name) => taken.has(name))).name).toBe("2026-11-25_142233_2.jpg");
    expect(existsSync(join(folder, job.name))).toBe(false);
  });

  it("removes its temporary file and writes nothing when the copy doesn't match", async () => {
    const job = await sourceFile("photo.jpg", "photo bytes");
    const before = await snapshot(job.source);
    const error = await copyIntoLibrary({ ...job, sha256: sha256("different bytes") }, nothingTaken).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CopyError);
    expect((error as CopyError).message).toMatch(/changed since it was read/);
    expect(await readdir(folder)).toEqual([]);
    expect(await snapshot(job.source)).toEqual(before);
  });

  it("refuses a source whose size changed since it was read", async () => {
    const job = await sourceFile("photo.jpg", "photo bytes");
    await writeFile(job.source, "photo bytes, and more");
    await expect(copyIntoLibrary(job, nothingTaken)).rejects.toThrow(/size changed since it was read/);
    expect(await readdir(folder)).toEqual([]);
  });

  it("refuses a source that is no longer a regular file", async () => {
    const job = await sourceFile("photo.jpg", "photo bytes");
    await mkdir(join(root, "folder.jpg"));
    await expect(copyIntoLibrary({ ...job, source: join(root, "folder.jpg") }, nothingTaken)).rejects.toThrow(CopyError);
    expect(await readdir(folder)).toEqual([]);
  });

  it("flushes the copy before it gets its name, and the folder after", async () => {
    const job = await sourceFile("photo.jpg", "photo bytes");
    const final = join(folder, job.name);
    const probe = await open(job.source, "r");
    const prototype = Object.getPrototypeOf(probe) as FileHandle;
    await probe.close();
    const realSync = prototype.sync;
    // Which file or folder each flush was for, by device and file ID.
    const flushes: { id: string; named: boolean }[] = [];
    vi.spyOn(prototype, "sync").mockImplementation(async function (this: FileHandle) {
      const info = await this.stat({ bigint: true });
      flushes.push({ id: `${info.dev}:${info.ino}`, named: existsSync(final) });
      return realSync.call(this);
    });

    const copied = await copyIntoLibrary(job, nothingTaken);
    const idOf = async (path: string): Promise<string> => {
      const info = await stat(path, { bigint: true });
      return `${info.dev}:${info.ino}`;
    };
    // The copy keeps the temporary file's ID: a hard link names the same file.
    expect(flushes).toEqual([
      { id: await idOf(copied.path), named: false },
      { id: await idOf(folder), named: true },
    ]);
  });
});

describe("isOutside", () => {
  const lib = join(sep === "\\" ? "C:\\" : "/", "photos", "library");
  it.each([
    [join(lib, "2026"), false],
    [join(lib, "2026", "11"), false],
    [lib, true],
    [join(lib, ".."), true],
    [join(lib, "..", "elsewhere"), true],
    [`${lib}-old`, true],
  ])("%s is outside: %s", (folder, expected) => {
    expect(isOutside(lib, folder)).toBe(expected);
  });

  it.runIf(sep === "\\")("counts another drive as outside", () => {
    expect(isOutside("C:\\photos\\library", "D:\\photos\\library\\2026")).toBe(true);
  });
});

describe("libraryFolder", () => {
  // The real path, not the path as given: a temp folder named with a Windows
  // short name (C:\Users\RUNNER~1\...) comes back with its long name.
  it("creates the year and month folders and gives their real path", async () => {
    const made = await libraryFolder(library, ["2027", "01"]);
    expect(made).toBe(join(await realpath(library), "2027", "01"));
    expect((await stat(made)).isDirectory()).toBe(true);
  });

  it("gives the real path when the library is named through a link", async () => {
    const named = join(root, "named");
    await symlink(library, named, "junction");
    const made = await libraryFolder(named, ["2027", "01"]);
    expect(made).toBe(join(await realpath(library), "2027", "01"));
    expect((await stat(join(library, "2027", "01"))).isDirectory()).toBe(true);
  });

  it("refuses a folder that leads to the library's parent, before creating anything there", async () => {
    await symlink(root, join(library, "2030"), "junction");
    await expect(libraryFolder(library, ["2030", "01"])).rejects.toThrow(/leads outside the library/);
    expect(existsSync(join(root, "01"))).toBe(false);
  });

  it("refuses a folder that leads back to the library itself", async () => {
    await symlink(library, join(library, "2030"), "junction");
    await expect(libraryFolder(library, ["2030", "01"])).rejects.toThrow(/leads outside the library/);
    expect(existsSync(join(library, "01"))).toBe(false);
  });

  it("refuses a folder that leads outside the library through a link, and writes nothing there", async () => {
    const outside = join(root, "outside");
    await mkdir(outside);
    await symlink(outside, join(library, "2030"), "junction");
    await expect(libraryFolder(library, ["2030", "01"])).rejects.toThrow(/leads outside the library/);
    expect(await readdir(outside)).toEqual([]);
  });
});
