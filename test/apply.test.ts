// --apply after a full disk: the file that hit it is reported, and no other
// copy is tried. The copy is replaced so the disk can be "full" on cue.
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CopyError, copyIntoLibrary } from "../src/copy.ts";
import type { FileTags } from "../src/exiftool.ts";
import { applyPlan, makePlan } from "../src/import.ts";
import { checkPaths } from "../src/paths.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

vi.mock("../src/copy.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/copy.ts")>();
  return { ...real, copyIntoLibrary: vi.fn(real.copyIntoLibrary) };
});

let root = "";

beforeEach(async () => {
  root = await makeTempDir();
});

afterEach(async () => {
  vi.mocked(copyIntoLibrary).mockReset();
  await removeTempDir(root);
});

const tagsFor = (day: number): FileTags => ({
  dateTimeOriginal: `2026:11:${String(day).padStart(2, "0")} 10:00:00`,
  mimeType: "image/jpeg",
  errors: [],
});

it("stops copying after the disk is full", async () => {
  const source = join(root, "export");
  await mkdir(source);
  for (const day of [1, 2, 3]) await writeFile(join(source, `day${day}.jpg`), `photo ${day}`);
  const paths = await checkPaths(source, join(root, "library"));
  const plan = await makePlan(paths, "America/Los_Angeles", async (file) => tagsFor(Number(/day(\d)/.exec(file)?.[1])));
  vi.mocked(copyIntoLibrary).mockRejectedValueOnce(new CopyError("the disk is full: ENOSPC", true));

  const results = await applyPlan(plan);
  expect(results.map((r) => [r.kind, r.relative, "message" in r ? r.message : ""])).toEqual([
    ["error", "day1.jpg", "couldn't copy: the disk is full: ENOSPC"],
    ["error", "day2.jpg", "not copied: the disk is full"],
    ["error", "day3.jpg", "not copied: the disk is full"],
  ]);
  expect(copyIntoLibrary).toHaveBeenCalledTimes(1);
});

it("goes on after any other failed copy", async () => {
  const source = join(root, "export");
  await mkdir(source);
  for (const day of [1, 2]) await writeFile(join(source, `day${day}.jpg`), `photo ${day}`);
  const paths = await checkPaths(source, join(root, "library"));
  const plan = await makePlan(paths, "America/Los_Angeles", async (file) => tagsFor(Number(/day(\d)/.exec(file)?.[1])));
  vi.mocked(copyIntoLibrary).mockRejectedValueOnce(new CopyError("EIO: bad sector"));

  const results = await applyPlan(plan);
  expect(results.map((r) => r.kind)).toEqual(["error", "copy"]);
  expect(await readdir(join(root, "library", "2026", "11"))).toEqual(["2026-11-02_100000.jpg"]);
});
