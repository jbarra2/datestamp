// runImport turns any error it meets into one escaped line and exit code 1,
// and returns: the command never has to fall back on the crash handler. The
// library scan, ExifTool's start, or writing the manifest is made to fail on cue.
import { existsSync } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PARALLEL_READS, runImport } from "../src/import.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const fail = vi.hoisted(() => ({
  scan: false,
  start: false,
  check: false,
  create: false,
  write: false,
  text: false,
  closeRejects: false,
  endRejects: false,
  maxProcs: undefined as number | undefined,
  ended: 0,
  closed: 0,
}));

vi.mock("../src/manifest.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/manifest.ts")>();
  return {
    ...real,
    checkManifestPath: async (...args: Parameters<typeof real.checkManifestPath>) => {
      if (fail.check) throw new Error("EACCES: permission denied, lstat\u{1b}[2J");
      return real.checkManifestPath(...args);
    },
    // The real file, with its closes counted.
    createManifest: async (...args: Parameters<typeof real.createManifest>) => {
      if (fail.create) throw new Error("EROFS: read-only file system\u{1b}[2J");
      const handle = await real.createManifest(...args);
      const close = handle.close.bind(handle);
      handle.close = async () => {
        fail.closed += 1;
        await close();
        if (fail.closeRejects) throw new Error("EIO: i/o error, close");
      };
      return handle;
    },
    manifestText: (...args: Parameters<typeof real.manifestText>) => {
      if (fail.text) throw new RangeError("Invalid time value\u{1b}[2J");
      return real.manifestText(...args);
    },
    writeManifest: async (...args: Parameters<typeof real.writeManifest>) => {
      if (!fail.write) return real.writeManifest(...args);
      await args[0].close();
      throw new Error("ENOSPC: no space left on device\u{1b}[2J");
    },
  };
});

vi.mock("../src/files.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/files.ts")>();
  return {
    ...real,
    scanLibrary: async (...args: Parameters<typeof real.scanLibrary>) => {
      if (fail.scan) throw new Error("couldn't read the library folder 2026: EACCES\u{1b}[2J");
      return real.scanLibrary(...args);
    },
  };
});

vi.mock("../src/exiftool.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/exiftool.ts")>();
  return {
    ...real,
    startExifTool: (maxProcs?: number) => {
      fail.maxProcs = maxProcs;
      if (!fail.start) {
        const exifTool = real.startExifTool(maxProcs);
        if (fail.endRejects) {
          const end = exifTool.end.bind(exifTool);
          exifTool.end = async () => {
            await end();
            throw new Error("ExifTool didn't exit\u{1b}[2J");
          };
        }
        return exifTool;
      }
      return {
        version: async () => {
          throw new Error("Perl must be installed\u{1b}[2J");
        },
        end: async () => {
          fail.ended += 1;
        },
      };
    },
  };
});

let root = "";

beforeEach(async () => {
  root = await makeTempDir();
  await mkdir(join(root, "export"));
});

afterEach(async () => {
  fail.scan = false;
  fail.start = false;
  fail.check = false;
  fail.create = false;
  fail.write = false;
  fail.text = false;
  fail.closeRejects = false;
  fail.endRejects = false;
  fail.ended = 0;
  fail.closed = 0;
  await removeTempDir(root);
});

/** What runImport did, in order: "out", "err", "show" and "clear". */
let events: string[] = [];

async function run(apply: boolean, manifest?: string, json = false): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  events = [];
  const code = await runImport(
    join(root, "export"),
    join(root, "library"),
    { apply, zone: "America/Los_Angeles", json, ...(manifest === undefined ? {} : { manifest }) },
    {
      out: (text) => {
        events.push("out");
        out.push(text);
      },
      err: (text) => {
        events.push("err");
        err.push(text);
      },
      progress: {
        show: () => {
          events.push("show");
        },
        clear: () => {
          events.push("clear");
        },
      },
    },
  );
  return { code, out, err };
}

// More processes start only while reads wait, so a small import still uses one.
it("lets ExifTool run as many processes as a big import reads at once", async () => {
  await run(false);
  expect(fail.maxProcs).toBe(PARALLEL_READS);
});

// The progress line shares the terminal with the report and the errors.
it("clears the progress line before printing the report", async () => {
  await writeFile(join(root, "export", "a.jpg"), "not really a photo");
  expect((await run(false)).out).toHaveLength(1);
  expect(events).toContain("show");
  expect(events.at(-1)).toBe("out");
  expect(events.at(-2)).toBe("clear");
});

it("clears the progress line before printing an error", async () => {
  fail.scan = true;
  expect((await run(false)).code).toBe(1);
  expect(events.slice(-2)).toEqual(["clear", "err"]);
});

it("clears the progress line before a warning after the report", async () => {
  fail.endRejects = true;
  await run(false);
  expect(events.slice(-2)).toEqual(["clear", "err"]);
});

it.each([
  ["checked", "check", "couldn't check the manifest file: EACCES: permission denied, lstat\\u{1b}[2J"],
  ["created", "create", "couldn't create the manifest {path}: EROFS: read-only file system\\u{1b}[2J"],
] as const)("returns 1 with the error, before anything is done, when the manifest can't be %s", async (_label, step, message) => {
  fail[step] = true;
  const manifest = join(root, "manifest.csv");
  expect(await run(true, manifest)).toEqual({ code: 1, out: [], err: [`datestamp: ${message.replace("{path}", manifest)}\n`] });
  expect(existsSync(join(root, "library"))).toBe(false);
  expect(existsSync(manifest)).toBe(false);
});

// --manifest "" (say, from an empty variable in a script) must not mean "no manifest".
it("refuses an empty manifest name, before anything is done, even with --apply", async () => {
  expect(await run(true, "")).toEqual({ code: 1, out: [], err: ["datestamp: No manifest file was given.\n"] });
  expect(existsSync(join(root, "library"))).toBe(false);
});

it("leaves the manifest empty, and closed, when the run stops before its end", async () => {
  fail.start = true;
  const manifest = join(root, "manifest.csv");
  const result = await run(true, manifest);
  expect(result.code).toBe(1);
  expect(result.err).toEqual(["datestamp: ExifTool couldn't start: Perl must be installed\\u{1b}[2J\n"]);
  expect((await stat(manifest)).size).toBe(0);
  expect(fail.closed).toBe(1);
});

it("keeps its own result when closing the unwritten manifest fails too", async () => {
  fail.start = true;
  fail.closeRejects = true;
  const result = await run(true, join(root, "manifest.csv"));
  expect(result).toEqual({ code: 1, out: [], err: ["datestamp: ExifTool couldn't start: Perl must be installed\\u{1b}[2J\n"] });
  expect(fail.closed).toBe(1);
});

it("returns 1, and closes the manifest, when its text can't be made", async () => {
  fail.text = true;
  const manifest = join(root, "manifest.csv");
  const result = await run(false, manifest);
  expect(result.code).toBe(1);
  expect(result.err).toEqual([`datestamp: couldn't write the manifest ${manifest}: Invalid time value\\u{1b}[2J\n`]);
  expect((await stat(manifest)).size).toBe(0);
  expect(fail.closed).toBe(1);
});

it("with --json, still prints the document, saying the manifest wasn't written", async () => {
  fail.write = true;
  const manifest = join(root, "manifest.csv");
  const result = await run(false, manifest, true);
  expect(result.code).toBe(1);
  expect(result.out).toHaveLength(1);
  expect(JSON.parse(result.out[0] ?? "")).toMatchObject({
    ok: false,
    manifest: { path: manifest, written: false, error: "ENOSPC: no space left on device\u{1b}[2J" },
  });
  expect(result.err).toEqual([`datestamp: couldn't write the manifest ${manifest}: ENOSPC: no space left on device\\u{1b}[2J\n`]);
});

it("with --json, prints nothing on stdout when the run stops", async () => {
  fail.start = true;
  expect(await run(false, undefined, true)).toEqual({
    code: 1,
    out: [],
    err: ["datestamp: ExifTool couldn't start: Perl must be installed\\u{1b}[2J\n"],
  });
});

// The result is already printed (with --json, "ok" in it), so the exit code
// must agree with it; the stray ExifTool is only reported.
it.each([false, true])("keeps the result's exit code when ExifTool doesn't stop cleanly (--json: %s)", async (json) => {
  fail.endRejects = true;
  const result = await run(false, undefined, json);
  expect(result.code).toBe(0);
  expect(result.out).toHaveLength(1);
  if (json) expect(JSON.parse(result.out[0] ?? "")).toMatchObject({ ok: true });
  expect(result.err).toEqual(["datestamp: warning: ExifTool didn't stop cleanly: ExifTool didn't exit\\u{1b}[2J\n"]);
});

it("closes the manifest once after writing it", async () => {
  const manifest = join(root, "manifest.csv");
  expect((await run(false, manifest)).code).toBe(0);
  expect(fail.closed).toBe(1);
  expect((await stat(manifest)).size).toBeGreaterThan(0);
});

it("returns 1, after the report, when the manifest can't be written", async () => {
  fail.write = true;
  const manifest = join(root, "manifest.csv");
  const result = await run(false, manifest);
  expect(result.code).toBe(1);
  expect(result.out).toHaveLength(1);
  expect(result.out[0]).toContain(`Manifest: ${manifest}\n`);
  expect(result.err).toEqual([`datestamp: couldn't write the manifest ${manifest}: ENOSPC: no space left on device\\u{1b}[2J\n`]);
});

it("returns 1 with the error on stderr, escaped, and prints no report", async () => {
  fail.scan = true;
  expect(await run(false)).toEqual({
    code: 1,
    out: [],
    err: ["datestamp: couldn't read the library folder 2026: EACCES\\u{1b}[2J\n"],
  });
});

it("says plainly when ExifTool can't start, stops it, and writes nothing", async () => {
  fail.start = true;
  expect(await run(true)).toEqual({
    code: 1,
    out: [],
    err: ["datestamp: ExifTool couldn't start: Perl must be installed\\u{1b}[2J\n"],
  });
  expect(fail.ended).toBe(1);
  expect(existsSync(join(root, "library"))).toBe(false);
});
