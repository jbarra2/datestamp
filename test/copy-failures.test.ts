// The copy when the disk says no: no hard links, a full disk, a flush or
// clean-up that fails. node:fs/promises is wrapped so a test can make one
// call fail; every other call goes to the real one.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, open, readdir, readFile, stat, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyIntoLibrary, CopyError, type CopyJob } from "../src/copy.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const failures = vi.hoisted(() => ({ link: "", unlink: "" }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const fail = (code: string): never => {
    throw Object.assign(new Error(`${code}: made to fail by the test`), { code });
  };
  return {
    ...real,
    link: async (from: string, to: string) => (failures.link === "" ? real.link(from, to) : fail(failures.link)),
    unlink: async (path: string) => (failures.unlink === "" ? real.unlink(path) : fail(failures.unlink)),
  };
});

let root = "";
let folder = "";
const sha256 = (bytes: string): string => createHash("sha256").update(bytes).digest("hex");

beforeEach(async () => {
  root = await makeTempDir();
  folder = join(root, "library", "2026", "11");
  await mkdir(folder, { recursive: true });
});

afterEach(async () => {
  failures.link = "";
  failures.unlink = "";
  vi.restoreAllMocks();
  await removeTempDir(root);
});

async function job(content = "photo bytes"): Promise<CopyJob> {
  const source = join(root, "IMG_1234.JPG");
  await writeFile(source, content);
  return { source, sha256: sha256(content), size: content.length, folder, name: "2026-11-25_142233.jpg" };
}

async function fileHandlePrototype(): Promise<FileHandle> {
  const probe = await open(root, "r");
  await probe.close();
  return Object.getPrototypeOf(probe) as FileHandle;
}

describe("a disk without hard links (FAT, exFAT, some shares)", () => {
  it.each(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EISDIR", "EXDEV", "EINVAL"])(
    "falls back to a rename when linking fails with %s",
    async (code) => {
      failures.link = code;
      const copied = await copyIntoLibrary(await job(), () => false);
      expect(copied.name).toBe("2026-11-25_142233.jpg");
      expect(await readFile(copied.path, "utf8")).toBe("photo bytes");
      expect(await readdir(folder)).toEqual(["2026-11-25_142233.jpg"]);
      expect(copied.warnings).toEqual([]);
    },
  );

  it("flushes the copy before the rename, and the copy's own folder after", async () => {
    failures.link = "EPERM";
    const copyJob = await job();
    const final = join(folder, copyJob.name);
    const prototype = await fileHandlePrototype();
    const realSync = prototype.sync;
    const flushes: { id: string; named: boolean }[] = [];
    vi.spyOn(prototype, "sync").mockImplementation(async function (this: FileHandle) {
      const info = await this.stat({ bigint: true });
      flushes.push({ id: `${info.dev}:${info.ino}`, named: existsSync(final) });
      return realSync.call(this);
    });
    const copied = await copyIntoLibrary(copyJob, () => false);
    const idOf = async (path: string): Promise<string> => {
      const info = await stat(path, { bigint: true });
      return `${info.dev}:${info.ino}`;
    };
    expect(flushes).toEqual([
      { id: await idOf(copied.path), named: false },
      { id: await idOf(folder), named: true },
    ]);
  });

  it("still never overwrites: a taken name gets the next suffix", async () => {
    failures.link = "EPERM";
    await writeFile(join(folder, "2026-11-25_142233.jpg"), "someone else's photo");
    const copied = await copyIntoLibrary(await job(), () => false);
    expect(copied.name).toBe("2026-11-25_142233_1.jpg");
    expect(await readFile(join(folder, "2026-11-25_142233.jpg"), "utf8")).toBe("someone else's photo");
    expect(copied.warnings).toEqual([]);
  });

  it("gives up on any other link error, and removes its temporary file", async () => {
    failures.link = "EACCES";
    await expect(copyIntoLibrary(await job(), () => false)).rejects.toThrow(/EACCES/);
    expect(await readdir(folder)).toEqual([]);
  });
});

describe("a full disk", () => {
  it.each(["ENOSPC", "EDQUOT"])("stops with %s, says the disk is full, and removes its temporary file", async (code) => {
    const prototype = await fileHandlePrototype();
    vi.spyOn(prototype, "write").mockRejectedValue(Object.assign(new Error(`${code}: no space`), { code }));
    const error = await copyIntoLibrary(await job(), () => false).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CopyError);
    expect((error as CopyError).diskFull).toBe(true);
    expect(await readdir(folder)).toEqual([]);
  });

  it("other write errors don't count as a full disk", async () => {
    const prototype = await fileHandlePrototype();
    vi.spyOn(prototype, "write").mockRejectedValue(Object.assign(new Error("EIO: bad sector"), { code: "EIO" }));
    const error = await copyIntoLibrary(await job(), () => false).catch((e: unknown) => e);
    expect((error as CopyError).diskFull).toBe(false);
    expect(await readdir(folder)).toEqual([]);
  });
});

describe("after the copy has its name", () => {
  it("reports a temporary file it couldn't remove, and keeps the copy", async () => {
    failures.unlink = "EBUSY";
    const copied = await copyIntoLibrary(await job(), () => false);
    expect(existsSync(copied.path)).toBe(true);
    expect(copied.warnings).toEqual([expect.stringMatching(/couldn't remove the temporary file .*EBUSY/)]);
  });

  it("reports a folder it couldn't flush, and keeps the copy", async () => {
    const prototype = await fileHandlePrototype();
    const realSync = prototype.sync;
    vi.spyOn(prototype, "sync").mockImplementation(async function (this: FileHandle) {
      if ((await this.stat()).isDirectory()) throw Object.assign(new Error("EINVAL: can't flush"), { code: "EINVAL" });
      return realSync.call(this);
    });
    const copied = await copyIntoLibrary(await job(), () => false);
    expect(existsSync(copied.path)).toBe(true);
    expect(copied.warnings).toEqual([expect.stringMatching(/couldn't flush the folder .*EINVAL/)]);
  });
});

describe("a write that corrupts the bytes", () => {
  it("is caught by reading the copy back: nothing is named, and the temporary file is removed", async () => {
    const copyJob = await job();
    const prototype = await fileHandlePrototype();
    // The one form of write() the copy uses: buffer, offset, length, position.
    const realWrite = prototype.write as (
      this: FileHandle,
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
    ) => Promise<{ bytesWritten: number; buffer: Buffer }>;
    vi.spyOn(prototype, "write").mockImplementation(async function (
      this: FileHandle,
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
    ) {
      const flipped = Buffer.from(buffer.subarray(offset, offset + length));
      flipped[0] = (flipped[0] ?? 0) ^ 0xff;
      return realWrite.call(this, flipped, 0, length, position);
    } as FileHandle["write"]);
    const error = await copyIntoLibrary(copyJob, () => false).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CopyError);
    expect((error as CopyError).message).toMatch(/the copy doesn't match the source/);
    expect(await readdir(folder)).toEqual([]);
  });
});

describe("a temporary file that can't be removed after a failure", () => {
  it("is named in the error when the copy fails", async () => {
    const copyJob = await job();
    const prototype = await fileHandlePrototype();
    vi.spyOn(prototype, "write").mockRejectedValue(Object.assign(new Error("EIO: bad sector"), { code: "EIO" }));
    failures.unlink = "EBUSY";
    await expect(copyIntoLibrary(copyJob, () => false)).rejects.toThrow(
      /EIO: bad sector; couldn't remove the temporary file .*\.datestamp-[0-9a-f]{16}\.tmp: EBUSY/,
    );
  });

  it("is named in the error when naming the copy fails", async () => {
    const copyJob = await job();
    failures.link = "EACCES";
    failures.unlink = "EBUSY";
    await expect(copyIntoLibrary(copyJob, () => false)).rejects.toThrow(
      /EACCES.*; couldn't remove the temporary file .*\.datestamp-[0-9a-f]{16}\.tmp: EBUSY/,
    );
  });
});
