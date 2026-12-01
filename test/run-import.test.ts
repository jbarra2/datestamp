// runImport turns any error it meets into one escaped line and exit code 1,
// and returns: the command never has to fall back on the crash handler. The
// library scan, or ExifTool's start, is made to fail on cue.
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runImport } from "../src/import.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const fail = vi.hoisted(() => ({ scan: false, start: false, ended: 0 }));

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
    startExifTool: () => {
      if (!fail.start) return real.startExifTool();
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
  fail.ended = 0;
  await removeTempDir(root);
});

async function run(apply: boolean): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runImport(
    join(root, "export"),
    join(root, "library"),
    { apply, zone: "America/Los_Angeles" },
    { out: (text) => out.push(text), err: (text) => err.push(text) },
  );
  return { code, out, err };
}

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
