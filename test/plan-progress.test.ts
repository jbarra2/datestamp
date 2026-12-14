// Planning and --apply with progress, and with dates read by several ExifTool
// processes at once: names must come out exactly as with one. ExifTool is
// replaced by a reader that answers from the file name, out of order on
// purpose.
import { availableParallelism } from "node:os";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FileTags } from "../src/exiftool.ts";
import { applyPlan, makePlan, PARALLEL_FROM, PARALLEL_READS, type ReadTags } from "../src/import.ts";
import { checkPaths } from "../src/paths.ts";
import type { Progress } from "../src/progress.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const ZONE = "America/Los_Angeles";

let root = "";
let source = "";
let library = "";

beforeEach(async () => {
  root = await makeTempDir();
  source = join(root, "export");
  library = join(root, "library");
  await mkdir(source);
});

afterEach(async () => {
  await removeTempDir(root);
});

/** A progress line that records what it was asked to show, and when it was cleared. */
function recorder(): Progress & { shown: [string, boolean][]; cleared: number } {
  const shown: [string, boolean][] = [];
  const progress = {
    shown,
    cleared: 0,
    show: (text: string, force = false): void => {
      shown.push([text, force]);
    },
    clear: (): void => {
      progress.cleared += 1;
    },
  };
  return progress;
}

/**
 * A reader that dates every file 2026-07-04 21:15:02 (so every name collides
 * and needs a suffix), answers files later in the list sooner, and counts how
 * many reads are in flight at once.
 */
function slowReader(count: number): { read: ReadTags; maxInFlight: () => number } {
  let inFlight = 0;
  let max = 0;
  const read: ReadTags = async (file): Promise<FileTags> => {
    inFlight += 1;
    max = Math.max(max, inFlight);
    const n = Number(/(\d+)/.exec(basename(file))?.[1] ?? "0");
    await new Promise((resolve) => setTimeout(resolve, (count - n) % 7));
    inFlight -= 1;
    if (n === 13) throw new Error("ExifTool fell over");
    return { dateTimeOriginal: "2026:07:04 21:15:02", mimeType: "image/jpeg", errors: [] };
  };
  return { read, maxInFlight: () => max };
}

async function photos(count: number): Promise<void> {
  for (let n = 0; n < count; n++) await writeFile(join(source, `f${String(n).padStart(3, "0")}.jpg`), `photo ${n}`);
}

describe("reading dates with several ExifTool processes", () => {
  it(`reads up to ${PARALLEL_READS} files at once from ${PARALLEL_FROM} files on, and names them as one process would`, async () => {
    const count = PARALLEL_FROM + 10;
    await photos(count);
    const reader = slowReader(count);
    const plan = await makePlan(await checkPaths(source, library), ZONE, reader.read);
    // In path order: f000 gets the name, f001 _1, … and f013's read failed.
    let suffix = 0;
    expect(plan.entries.map((e) => [e.relative, e.kind === "copy" ? e.target.name : e.kind])).toEqual(
      Array.from({ length: count }, (_, n) => {
        const name = `f${String(n).padStart(3, "0")}.jpg`;
        if (n === 13) return [name, "error"];
        const target = suffix === 0 ? "2026-07-04_211502.jpg" : `2026-07-04_211502_${suffix}.jpg`;
        suffix += 1;
        return [name, target];
      }),
    );
    expect(reader.maxInFlight()).toBeLessThanOrEqual(PARALLEL_READS);
    if (availableParallelism() > 1) expect(reader.maxInFlight()).toBeGreaterThan(1);
  });

  it.runIf(availableParallelism() > 1)(`reads in parallel from exactly ${PARALLEL_FROM} files`, async () => {
    await photos(PARALLEL_FROM);
    const reader = slowReader(PARALLEL_FROM);
    await makePlan(await checkPaths(source, library), ZONE, reader.read);
    expect(reader.maxInFlight()).toBeGreaterThan(1);
  });

  it(`reads one file at a time below ${PARALLEL_FROM} files`, async () => {
    await photos(PARALLEL_FROM - 1);
    const reader = slowReader(PARALLEL_FROM - 1);
    await makePlan(await checkPaths(source, library), ZONE, reader.read);
    expect(reader.maxInFlight()).toBe(1);
  });

  it("uses at most 4 processes, and never more than the computer has", () => {
    expect(PARALLEL_READS).toBe(Math.max(1, Math.min(4, availableParallelism())));
  });
});

describe("progress", () => {
  const byName: ReadTags = async (file) => ({
    dateTimeOriginal: `2026:11:0${/(\d)/.exec(basename(file))?.[1] ?? "1"} 10:00:00`,
    mimeType: "image/jpeg",
    errors: [],
  });

  it("says how many files it found, checked and read dates for, each phase shown at its start and end", async () => {
    await writeFile(join(source, "day1.jpg"), "one");
    await mkdir(join(source, "sub"));
    await writeFile(join(source, "sub", "day2.jpg"), "two");
    await writeFile(join(source, "sub", "copy.jpg"), "one");
    await writeFile(join(source, "notes.txt"), "not a photo");
    const progress = recorder();
    await makePlan(await checkPaths(source, library), ZONE, byName, progress);
    const forced = progress.shown.filter(([, force]) => force).map(([text]) => text);
    expect(forced).toEqual([
      "Looking for photos and videos: 3 found",
      "Checking files: 0 of 3",
      "Checking files: 3 of 3",
      "Reading dates: 0 of 2",
      "Reading dates: 2 of 2",
    ]);
    expect(progress.shown.map(([text]) => text)).toContain("Checking files: 1 of 3");
    expect(progress.shown.map(([text]) => text)).toContain("Reading dates: 1 of 2");
    // Counted as the walk finds them, not only once it's done.
    expect(progress.shown).toContainEqual(["Looking for photos and videos: 1 found", false]);
    expect(progress.shown).toContainEqual(["Looking for photos and videos: 2 found", false]);
  });

  it("says how many library files it has looked at, when there is a library", async () => {
    await writeFile(join(source, "day1.jpg"), "one");
    await mkdir(join(library, "2026", "11"), { recursive: true });
    await writeFile(join(library, "2026", "11", "a.jpg"), "a");
    await writeFile(join(library, "2026", "11", "b.jpg"), "b");
    const progress = recorder();
    await makePlan(await checkPaths(source, library), ZONE, byName, progress);
    expect(progress.shown).toContainEqual(["Looking at the library: 1 file", false]);
    expect(progress.shown).toContainEqual(["Looking at the library: 2 files", true]);
  });

  it("says how many files and bytes it has copied", async () => {
    await writeFile(join(source, "day1.jpg"), "x".repeat(1_500_000));
    await writeFile(join(source, "day2.jpg"), "y".repeat(500_000));
    const plan = await makePlan(await checkPaths(source, library), ZONE, byName);
    const progress = recorder();
    await applyPlan(plan, progress);
    expect(progress.shown).toEqual([
      ["Copying: 0 of 2 files (0.0 of 2.0 MB)", true],
      ["Copying: 1 of 2 files (1.5 of 2.0 MB)", false],
      ["Copying: 2 of 2 files (2.0 of 2.0 MB)", true],
    ]);
  });
});
