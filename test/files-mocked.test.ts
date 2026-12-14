// What a folder listing says an entry is can be wrong, or out of date by the
// time it's used. On Windows a listing calls every reparse point a link,
// including OneDrive and iCloud placeholders that are ordinary files and
// folders. These tests make the listing, or lstat, say something else, and
// check that datestamp goes by what the entry really is.
import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { mkdir, open, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openForReading, scanLibrary, walkSource } from "../src/files.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const fake = vi.hoisted(() => ({
  /** Names the listing calls a link. */
  asLink: new Set<string>(),
  /** Names the listing calls a folder. */
  asFolder: new Set<string>(),
  /** lstat of the key answers for the value instead. */
  lstatOf: new Map<string, string>(),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const typed = (name: unknown, link: boolean, folder: boolean): object => ({
    name,
    isSymbolicLink: () => link,
    isDirectory: () => folder,
    isFile: () => !link && !folder,
  });
  return {
    ...real,
    readdir: async (path: string, options?: { withFileTypes?: boolean }) => {
      const entries = (await real.readdir(path, options as never)) as unknown[];
      if (options?.withFileTypes !== true) return entries;
      return entries.map((entry) => {
        const name = (entry as { name: Buffer | string }).name;
        const text = name.toString();
        if (fake.asLink.has(text)) return typed(name, true, false);
        if (fake.asFolder.has(text)) return typed(name, false, true);
        return entry;
      });
    },
    lstat: async (path: string, options?: object) => real.lstat(fake.lstatOf.get(String(path)) ?? path, options as never),
  };
});

let root = "";

beforeEach(async () => {
  root = await makeTempDir();
});

afterEach(async () => {
  fake.asLink.clear();
  fake.asFolder.clear();
  fake.lstatOf.clear();
  await removeTempDir(root);
});

describe("a listing that calls a file or folder a link (cloud placeholders on Windows)", () => {
  it("imports from the source what lstat says is a file or a folder", async () => {
    const src = join(root, "src");
    await mkdir(join(src, "Camera"), { recursive: true });
    await writeFile(join(src, "photo.jpg"), "a");
    await writeFile(join(src, "Camera", "b.jpg"), "b");
    fake.asLink.add("photo.jpg").add("Camera");

    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual([join("Camera", "b.jpg"), "photo.jpg"]);
    expect(scan.links).toEqual([]);
  });

  it("indexes such files in the library, so they are found as duplicates", async () => {
    const lib = join(root, "lib");
    await mkdir(join(lib, "2026", "11"), { recursive: true });
    await writeFile(join(lib, "2026", "11", "x.jpg"), "1234567");
    fake.asLink.add("2026").add("x.jpg");

    const scan = await scanLibrary(lib, true);
    expect(scan.bySize.get(7)).toEqual([join(lib, "2026", "11", "x.jpg")]);
  });

  it("still never follows a real link", async () => {
    const src = join(root, "src");
    await mkdir(join(root, "outside"), { recursive: true });
    await writeFile(join(root, "outside", "private.jpg"), "p");
    await mkdir(src);
    await symlink(join(root, "outside"), join(src, "linked"), "junction");
    fake.asLink.add("linked");

    const scan = await walkSource(src);
    expect(scan.media).toEqual([]);
    expect(scan.links).toEqual(["linked"]);
  });
});

describe("a listing that calls a link a folder", () => {
  it("is caught before the folder is listed: nothing behind the link is read", async () => {
    const src = join(root, "src");
    await mkdir(join(root, "outside"), { recursive: true });
    await writeFile(join(root, "outside", "private.jpg"), "p");
    await mkdir(src);
    await writeFile(join(src, "real.jpg"), "r");
    await symlink(join(root, "outside"), join(src, "linked"), "junction");
    fake.asFolder.add("linked");

    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["real.jpg"]);
    expect(scan.links).toEqual(["linked"]);
  });

  it("is caught in the library too", async () => {
    const lib = join(root, "lib");
    await mkdir(join(root, "outside"), { recursive: true });
    await writeFile(join(root, "outside", "private.jpg"), "1234567");
    await mkdir(lib);
    await symlink(join(root, "outside"), join(lib, "2026"), "junction");
    fake.asFolder.add("2026");

    const scan = await scanLibrary(lib, true);
    expect(scan.bySize.get(7)).toBeUndefined();
  });
});

// Windows' lstat calls a junction a folder when its target isn't written as a
// drive letter (a volume GUID, for one). Only the real path shows where it
// leads.
describe("a link that lstat calls a folder or a file", () => {
  it("is never walked: its real path is outside the source", async () => {
    const src = join(root, "src");
    await mkdir(join(root, "outside"), { recursive: true });
    await writeFile(join(root, "outside", "private.jpg"), "p");
    await mkdir(src);
    await writeFile(join(src, "real.jpg"), "r");
    await symlink(join(root, "outside"), join(src, "Trip"), "junction");
    fake.lstatOf.set(join(src, "Trip"), join(root, "outside"));

    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["real.jpg"]);
    expect(scan.links).toEqual(["Trip"]);
  });

  it("is never imported as a file: its real path is outside the source", async (context) => {
    const src = join(root, "src");
    await mkdir(join(root, "outside"), { recursive: true });
    await writeFile(join(root, "outside", "private.jpg"), "p");
    await mkdir(src);
    try {
      await symlink(join(root, "outside", "private.jpg"), join(src, "photo.jpg"), "file");
    } catch {
      context.skip(); // Windows without Developer Mode can't make file links
    }
    fake.lstatOf.set(join(src, "photo.jpg"), join(root, "outside", "private.jpg"));

    const scan = await walkSource(src);
    expect(scan.media).toEqual([]);
    expect(scan.links).toEqual(["photo.jpg"]);
  });

  it("is never walked when it leads back to the source itself", async () => {
    const src = join(root, "src");
    await mkdir(src);
    await writeFile(join(src, "real.jpg"), "r");
    await symlink(src, join(src, "Loop"), "junction");
    fake.lstatOf.set(join(src, "Loop"), src);

    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["real.jpg"]);
    expect(scan.links).toEqual(["Loop"]);
  });

  it("is never indexed in the library", async () => {
    const lib = join(root, "lib");
    await mkdir(join(root, "outside"), { recursive: true });
    await writeFile(join(root, "outside", "private.jpg"), "1234567");
    await mkdir(lib);
    await symlink(join(root, "outside"), join(lib, "2026"), "junction");
    fake.lstatOf.set(join(lib, "2026"), join(root, "outside"));

    const scan = await scanLibrary(lib, true);
    expect(scan.bySize.get(7)).toBeUndefined();
  });
});

describe("a file swapped between lstat and open", () => {
  it("is refused: the opened file must be the one lstat saw", async () => {
    await writeFile(join(root, "photo.jpg"), "photo");
    await writeFile(join(root, "other.jpg"), "other");
    fake.lstatOf.set(join(root, "photo.jpg"), join(root, "other.jpg"));
    await expect(openForReading(join(root, "photo.jpg"))).rejects.toThrow(/changed while it was being opened/);
  });

  // Opening a named pipe for reading waits for a writer, unless O_NONBLOCK.
  it.runIf(process.platform !== "win32")("is refused at once when it is now a named pipe", async () => {
    const pipe = join(root, "pipe.jpg");
    execFileSync("mkfifo", [pipe]);
    await writeFile(join(root, "other.jpg"), "other");
    fake.lstatOf.set(pipe, join(root, "other.jpg"));
    try {
      const outcome = await Promise.race([
        openForReading(pipe).then(
          () => "opened",
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        ),
        new Promise<string>((done) => setTimeout(() => done("still waiting"), 2000)),
      ]);
      expect(outcome).toMatch(/changed while it was being opened/);
    } finally {
      // Let any open still waiting on the pipe finish.
      const writer = await open(pipe, constants.O_WRONLY | constants.O_NONBLOCK).catch(() => undefined);
      await writer?.close();
    }
  });
});
