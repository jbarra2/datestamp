// A big enough import to read dates in parallel, run the way a user runs it:
// every name and suffix must come out as one reader would give them. (How
// many ExifTool processes start depends on timing; reads are parallel
// either way, and test/plan-progress.test.ts checks the order with a reader
// that answers out of order.)
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { ExifTool } from "exiftool-vendored";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { startExifTool } from "../src/exiftool.ts";
import { PARALLEL_FROM } from "../src/import.ts";
import { datestamp } from "./command.ts";
import { jpeg, writeMedia } from "./media.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const COUNT = PARALLEL_FROM + 12;
let root = "";
let source = "";

beforeAll(async () => {
  if (inject("distBuilt") !== true) throw new Error("dist/ wasn't built in this run: start the tests with npm test");
  root = await makeTempDir();
  source = join(root, "export");
  await mkdir(source);
  const exiftool: ExifTool = startExifTool();
  try {
    // Every photo from the same second, so each needs the next suffix.
    for (let n = 0; n < COUNT; n++) {
      await writeMedia(exiftool, join(source, `IMG_${String(n).padStart(4, "0")}.JPG`), jpeg(n), {
        "EXIF:DateTimeOriginal": "2026:07:04 21:15:02",
      });
    }
  } finally {
    await exiftool.end();
  }
}, 120_000);

afterAll(async () => {
  await removeTempDir(root);
});

it("names a big import's photos in path order, the same every time", async () => {
  const library = join(root, "library");
  const first = await datestamp(["import", source, library]);
  expect(first.code).toBe(0);
  const plan = first.stdout.split("\n").filter((line) => line.startsWith("copy "));
  expect(plan).toEqual(
    Array.from({ length: COUNT }, (_, n) => {
      const name = n === 0 ? "2026-07-04_211502.jpg" : `2026-07-04_211502_${n}.jpg`;
      return `copy       IMG_${String(n).padStart(4, "0")}.JPG -> ${join("2026", "07", name)} (EXIF DateTimeOriginal)`;
    }),
  );
  expect((await datestamp(["import", source, library])).stdout).toBe(first.stdout);
});
