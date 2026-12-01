// Walking the source and the library, and reading files safely.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isTempName, openForReading, scanLibrary, sha256Of, tempName, walkSource } from "../src/files.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const WINDOWS = process.platform === "win32";
const ROOT_USER = typeof process.getuid === "function" && process.getuid() === 0;

let root = "";

beforeEach(async () => {
  root = await makeTempDir();
});

afterEach(async () => {
  // Undo any permissions a test took away, so the folder can be removed.
  await chmod(join(root, "src", "locked"), 0o755).catch(() => undefined);
  await chmod(join(root, "lib", "locked"), 0o755).catch(() => undefined);
  await removeTempDir(root);
});

async function put(path: string, content: string | Buffer = "x"): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content);
}

/** Can this machine make a symbolic link to a file? (Windows needs Developer Mode or admin.) */
async function canLinkFiles(at: string): Promise<boolean> {
  try {
    await symlink(join(at, "target"), join(at, "probe"), "file");
    return true;
  } catch {
    return false;
  }
}

describe("walkSource", () => {
  it("lists photos and videos in every folder, sorted, and counts other files by kind", async () => {
    const src = join(root, "src");
    await put(join(src, "b.jpg"));
    await put(join(src, "A.HEIC"));
    await put(join(src, "DCIM", "Camera", "clip.mp4"));
    await put(join(src, "DCIM", "edit.AAE"));
    await put(join(src, "notes.txt"));
    await put(join(src, "more.txt"));
    await put(join(src, "README"));
    await put(join(src, "old.avi"));

    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["A.HEIC", join("DCIM", "Camera", "clip.mp4"), "b.jpg"]);
    expect(scan.media[1]).toEqual({
      path: join(src, "DCIM", "Camera", "clip.mp4"),
      relative: join("DCIM", "Camera", "clip.mp4"),
      name: "clip.mp4",
    });
    expect(Object.fromEntries(scan.others)).toEqual({ ".aae": 1, ".txt": 2, "(no extension)": 1, ".avi": 1 });
    expect(scan.hidden).toEqual([]);
    expect(scan.links).toEqual([]);
    expect(scan.special).toEqual([]);
    expect(scan.unreadable).toEqual([]);
  });

  it("leaves hidden files and folders alone, without looking inside", async () => {
    const src = join(root, "src");
    await put(join(src, ".thumbnails", "thumb.jpg"));
    await put(join(src, ".trashed-1700000000-IMG_1.jpg"));
    await put(join(src, "DCIM", "._IMG_0001.JPG"));
    await put(join(src, "DCIM", "IMG_0001.JPG"));

    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual([join("DCIM", "IMG_0001.JPG")]);
    expect(scan.hidden).toEqual([".thumbnails", ".trashed-1700000000-IMG_1.jpg", join("DCIM", "._IMG_0001.JPG")]);
  });

  it("doesn't follow a folder link: it lists the link and leaves it", async () => {
    const src = join(root, "src");
    const outside = join(root, "outside");
    await put(join(outside, "secret.jpg"));
    await put(join(src, "real.jpg"));
    await symlink(outside, join(src, "linked"), "junction");

    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["real.jpg"]);
    expect(scan.links).toEqual(["linked"]);
  });

  it("doesn't follow a file link", async (context) => {
    const src = join(root, "src");
    await put(join(root, "outside", "secret.jpg"));
    await put(join(src, "real.jpg"));
    if (!(await canLinkFiles(src))) context.skip();
    await symlink(join(root, "outside", "secret.jpg"), join(src, "linked.jpg"), "file");

    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["real.jpg"]);
    expect(scan.links).toContain("linked.jpg");
  });

  it.runIf(!WINDOWS)("lists a named pipe without opening it", async () => {
    const src = join(root, "src");
    await mkdir(src);
    execFileSync("mkfifo", [join(src, "pipe.jpg")]);
    const scan = await walkSource(src);
    expect(scan.media).toEqual([]);
    expect(scan.special).toEqual(["pipe.jpg"]);
  });

  it.runIf(!WINDOWS && !ROOT_USER)("reports a folder it can't read, and carries on", async () => {
    const src = join(root, "src");
    await put(join(src, "locked", "hidden-from-us.jpg"));
    await put(join(src, "ok.jpg"));
    await chmod(join(src, "locked"), 0o000);

    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["ok.jpg"]);
    expect(scan.unreadable).toEqual([{ relative: "locked", message: expect.stringMatching(/EACCES|permission/i) }]);
  });

  it("finds nothing in an empty folder", async () => {
    await mkdir(join(root, "src"));
    expect((await walkSource(join(root, "src"))).media).toEqual([]);
  });
});

describe("scanLibrary", () => {
  it("is empty for a library that doesn't exist yet", async () => {
    const scan = await scanLibrary(join(root, "lib"), false);
    expect(scan.bySize.size).toBe(0);
    expect(scan.leftovers).toEqual([]);
  });

  it("indexes every file by size, and every name in every folder", async () => {
    const lib = join(root, "lib");
    await put(join(lib, "2026", "11", "2026-11-25_142233.jpg"), "12345");
    await put(join(lib, "2026", "11", "2026-11-25_142234.jpg"), "abcde");
    await put(join(lib, "unknown-date", "IMG.JPG"), "xy");
    await put(join(lib, ".hidden-but-ours.jpg"), "xy");

    const scan = await scanLibrary(lib, true);
    expect(scan.bySize.get(5)?.sort()).toEqual([
      join(lib, "2026", "11", "2026-11-25_142233.jpg"),
      join(lib, "2026", "11", "2026-11-25_142234.jpg"),
    ]);
    expect(scan.bySize.get(2)?.sort()).toEqual([join(lib, ".hidden-but-ours.jpg"), join(lib, "unknown-date", "IMG.JPG")].sort());
    expect(scan.names.isTaken(["2026", "11"], "2026-11-25_142233.JPG")).toBe(true);
    expect(scan.names.isTaken(["unknown-date"], "img.jpg")).toBe(true);
    expect(scan.names.isTaken(["2026"], "11")).toBe(true);
    expect(scan.names.isTaken(["2026", "11"], "2026-11-25_142235.jpg")).toBe(false);
    // Files only: no folder is indexed as if it were a photo.
    expect([...scan.bySize.values()].flat().sort()).toEqual(
      [
        join(lib, "2026", "11", "2026-11-25_142233.jpg"),
        join(lib, "2026", "11", "2026-11-25_142234.jpg"),
        join(lib, ".hidden-but-ours.jpg"),
        join(lib, "unknown-date", "IMG.JPG"),
      ].sort(),
    );
  });

  it("never reads a trash folder: a photo deleted from the library isn't in it", async () => {
    const lib = join(root, "lib");
    await put(join(lib, ".Trash-1000", "files", "2026-11-25_142233.jpg"), "1234567");
    await put(join(lib, ".Trashes", "501", "x.jpg"), "1234567");
    await put(join(lib, ".Trash", "y.jpg"), "1234567");
    await put(join(lib, ".thumbnails-of-ours", "z.jpg"), "1234567");
    const scan = await scanLibrary(lib, true);
    expect(scan.bySize.get(7)).toEqual([join(lib, ".thumbnails-of-ours", "z.jpg")]);
  });

  it("sets aside temporary files from an earlier run, never treating them as photos", async () => {
    const lib = join(root, "lib");
    const leftover = join(lib, "2026", "11", tempName());
    await put(leftover, "12345");
    await put(join(lib, "2026", "11", ".datestamp-notours.tmp"), "12345");

    const scan = await scanLibrary(lib, true);
    expect(scan.leftovers).toEqual([leftover]);
    expect(scan.bySize.get(5)).toEqual([join(lib, "2026", "11", ".datestamp-notours.tmp")]);
  });

  it("doesn't follow links, but counts their names as taken", async () => {
    const lib = join(root, "lib");
    await put(join(root, "outside", "big.jpg"), "1234567");
    await mkdir(join(lib, "2026"), { recursive: true });
    await symlink(join(root, "outside"), join(lib, "2026", "11"), "junction");

    const scan = await scanLibrary(lib, true);
    expect([...scan.bySize.values()].flat()).toEqual([]);
    expect(scan.names.isTaken(["2026"], "11")).toBe(true);
  });

  it.runIf(!WINDOWS && !ROOT_USER)("refuses to go on when part of the library can't be read", async () => {
    const lib = join(root, "lib");
    await put(join(lib, "locked", "x.jpg"));
    await chmod(join(lib, "locked"), 0o000);
    await expect(scanLibrary(lib, true)).rejects.toThrow(/couldn't read the library folder/);
  });
});

describe("temporary names", () => {
  it("are hidden, random and recognised", () => {
    const a = tempName();
    const b = tempName();
    expect(a).toMatch(/^\.datestamp-[0-9a-f]{16}\.tmp$/);
    expect(a).not.toBe(b);
    expect(isTempName(a)).toBe(true);
    expect(isTempName(".datestamp-0123.tmp")).toBe(false);
    expect(isTempName("2026-11-25_142233.jpg")).toBe(false);
  });
});

describe("reading files", () => {
  it("hashes a file with SHA-256", async () => {
    await put(join(root, "abc.txt"), "abc");
    const opened = await openForReading(join(root, "abc.txt"));
    try {
      expect(await sha256Of(opened.handle)).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
      expect(opened.stats.size).toBe(3);
    } finally {
      await opened.handle.close();
    }
  });

  it("hashes a file bigger than one read in pieces, the same as all at once", async () => {
    const bytes = randomBytes(3 * 1024 * 1024 + 17);
    await put(join(root, "big.bin"), bytes);
    const opened = await openForReading(join(root, "big.bin"));
    try {
      expect(await sha256Of(opened.handle)).toBe(createHash("sha256").update(bytes).digest("hex"));
    } finally {
      await opened.handle.close();
    }
  });

  it("opens a read-only file, since it never asks to write", async () => {
    await put(join(root, "ro.jpg"), "data");
    await chmod(join(root, "ro.jpg"), 0o444);
    const opened = await openForReading(join(root, "ro.jpg"));
    await opened.handle.close();
    await chmod(join(root, "ro.jpg"), 0o644);
  });

  it("refuses a folder", async () => {
    await mkdir(join(root, "folder.jpg"));
    await expect(openForReading(join(root, "folder.jpg"))).rejects.toThrow(/isn't a regular file|EISDIR|EPERM|EACCES/);
  });

  it.runIf(!WINDOWS)("refuses a named pipe without waiting for a writer", async () => {
    execFileSync("mkfifo", [join(root, "pipe.jpg")]);
    await expect(openForReading(join(root, "pipe.jpg"))).rejects.toThrow(/isn't a regular file/);
  });

  it("refuses a link put in the file's place, on every system", async (context) => {
    await put(join(root, "target.jpg"), "data");
    if (!(await canLinkFiles(root))) context.skip();
    await symlink(join(root, "target.jpg"), join(root, "link.jpg"), "file");
    await expect(openForReading(join(root, "link.jpg"))).rejects.toThrow(/link\.jpg isn't a regular file/);
  });
});

describe("names that aren't valid UTF-8", () => {
  // Node turns such a name into text with U+FFFD in place of the bad bytes,
  // so it can print the same as another entry's name: here, a link out of
  // the source. Windows names carry lone surrogates instead of bad bytes.
  const badBytes = WINDOWS ? [0x61, 0xed, 0xa0, 0x80] : [0x61, 0xff];
  const lookalike = WINDOWS ? "a\u{fffd}\u{fffd}\u{fffd}" : "a\u{fffd}";
  const named = (folder: string, bytes: number[]): Buffer => Buffer.concat([Buffer.from(folder + sep), Buffer.from(bytes)]);

  it("are left alone, so a link that prints the same is never followed", async () => {
    const src = join(root, "src");
    const outside = join(root, "outside");
    await put(join(outside, "private.jpg"));
    await put(join(src, "real.jpg"));
    await mkdir(named(src, badBytes));
    await writeFile(named(src, [...badBytes, 0x2e, 0x6a, 0x70, 0x67]), "x");
    await symlink(outside, join(src, lookalike), "junction");

    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["real.jpg"]);
    expect(scan.links).toEqual([lookalike]);
    expect(scan.badNames).toEqual([lookalike, `${lookalike}.jpg`]);
  });

  it("leave a badly named library folder unread, so the scan goes on", async () => {
    const lib = join(root, "lib");
    await mkdir(named(lib, badBytes), { recursive: true });
    await writeFile(Buffer.concat([named(lib, badBytes), Buffer.from(sep + "x.jpg")]), "1234567");
    const scan = await scanLibrary(lib, true);
    expect(scan.bySize.get(7)).toBeUndefined();
  });

  it("are never walked into in the library either", async () => {
    const lib = join(root, "lib");
    await put(join(root, "outside", "private.jpg"), "1234567");
    await mkdir(named(lib, badBytes), { recursive: true });
    await symlink(join(root, "outside"), join(lib, lookalike), "junction");
    const scan = await scanLibrary(lib, true);
    expect(scan.bySize.get(7)).toBeUndefined();
    expect(scan.names.isTaken([], lookalike)).toBe(true);
  });
});

describe("system folders at the root of a drive", () => {
  it("are left alone in the source, so deleted photos in the recycle bin are never imported", async () => {
    const src = join(root, "src");
    await put(join(src, "DCIM", "a.jpg"));
    await put(join(src, "System Volume Information", "x.jpg"));
    await put(join(src, "$RECYCLE.BIN", "S-1-5-21-1", "$RAB12CD.jpg"));
    await put(join(src, "recycler", "y.jpg"));
    await put(join(src, "lost+found", "z.jpg"));
    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual([join("DCIM", "a.jpg")]);
    expect(scan.hidden).toEqual(["$RECYCLE.BIN", "System Volume Information", "lost+found", "recycler"]);
  });

  it("are never read in the library", async () => {
    const lib = join(root, "lib");
    await put(join(lib, "System Volume Information", "x.jpg"), "1234567");
    await put(join(lib, "lost+found", "y.jpg"), "1234567");
    await put(join(lib, "2026", "11", "kept.jpg"), "1234567");
    const scan = await scanLibrary(lib, true);
    expect(scan.bySize.get(7)).toEqual([join(lib, "2026", "11", "kept.jpg")]);
    expect(scan.names.isTaken([], "system volume information")).toBe(true);
  });

  it.runIf(!WINDOWS && !ROOT_USER)("don't stop a library scan when locked, as lost+found is", async () => {
    const lib = join(root, "lib");
    await put(join(lib, "lost+found", "y.jpg"));
    await chmod(join(lib, "lost+found"), 0o000);
    try {
      await expect(scanLibrary(lib, true)).resolves.toMatchObject({ leftovers: [] });
      expect((await walkSource(lib)).unreadable).toEqual([]);
    } finally {
      await chmod(join(lib, "lost+found"), 0o755);
    }
  });
});

describe.runIf(WINDOWS)("names Windows would read differently", () => {
  // Windows drops a trailing dot or space when it opens a path, so ExifTool,
  // which opens paths the Windows way, would read a different folder.
  it("leaves a folder named with a trailing dot alone", async () => {
    const src = join(root, "src");
    await put(join(src, "ok.jpg"));
    await mkdir(join(src, "dir."));
    await writeFile(join(src, "dir.", "x.jpg"), "x");
    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["ok.jpg"]);
    expect(scan.badNames).toEqual(["dir."]);
  });

  it("leaves a folder named with a trailing space alone", async () => {
    const src = join(root, "src");
    await put(join(src, "ok.jpg"));
    await mkdir(join(src, "Camera "));
    await writeFile(join(src, "Camera ", "x.jpg"), "x");
    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["ok.jpg"]);
    expect(scan.badNames).toEqual(["Camera "]);
  });

  // ExifTool would open the device, not the file Node reads.
  it.each(["CON.jpg", "nul.jpg", "Com1.JPG", "LPT9.png", "AUX"])("leaves a file named %s alone", async (name) => {
    const src = join(root, "src");
    await put(join(src, "ok.jpg"));
    await writeFile(join(src, name), "x");
    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.relative)).toEqual(["ok.jpg"]);
    expect(scan.badNames).toEqual([name]);
  });

  it.each(["CONSOLE.jpg", "nullable.jpg", "COM10.jpg", "com.jpg"])("keeps %s, which isn't a device name", async (name) => {
    const src = join(root, "src");
    await put(join(src, name));
    const scan = await walkSource(src);
    expect(scan.badNames).toEqual([]);
    expect(scan.media.map((f) => f.name)).toEqual([name]);
  });
});

describe("a name that starts with a byte order mark", () => {
  it("keeps the mark, so it is never read as the name without it", async () => {
    const src = join(root, "src");
    await put(join(src, "a.jpg"), "plain");
    await writeFile(Buffer.concat([Buffer.from(src + sep), Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("a.jpg")]), "marked");
    const scan = await walkSource(src);
    expect(scan.media.map((f) => f.name).sort()).toEqual(["a.jpg", "\u{feff}a.jpg"]);
    const marked = scan.media.find((f) => f.name !== "a.jpg");
    expect(marked?.path.endsWith("\u{feff}a.jpg")).toBe(true);
  });
});

describe.runIf(!WINDOWS)("the Linux test run", () => {
  // The permission tests skip as root, which would hide them all.
  it("runs as a user without root's powers", () => {
    expect(ROOT_USER).toBe(false);
  });
});
