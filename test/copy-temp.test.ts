// The temporary file is always new: if its random name is already in the
// folder, the file there is left alone and another name is drawn.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { copyIntoLibrary } from "../src/copy.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const drawn = vi.hoisted(() => ({ names: [] as string[] }));

vi.mock("../src/files.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/files.ts")>();
  return { ...real, tempName: () => drawn.names.shift() ?? real.tempName() };
});

let root = "";

beforeEach(async () => {
  root = await makeTempDir();
});

afterEach(async () => {
  drawn.names = [];
  await removeTempDir(root);
});

it("never writes into a file that already has the temporary name it drew", async () => {
  const folder = join(root, "library", "2026", "11");
  await mkdir(folder, { recursive: true });
  const taken = ".datestamp-aaaaaaaaaaaaaaaa.tmp";
  await writeFile(join(folder, taken), "not ours");
  drawn.names = [taken, taken];
  const source = join(root, "IMG_1234.JPG");
  await writeFile(source, "photo bytes");

  const copied = await copyIntoLibrary(
    {
      source,
      sha256: createHash("sha256").update("photo bytes").digest("hex"),
      size: 11,
      folder,
      name: "2026-11-25_142233.jpg",
    },
    () => false,
  );
  expect(await readFile(join(folder, taken), "utf8")).toBe("not ours");
  expect(await readFile(copied.path, "utf8")).toBe("photo bytes");
  // Both names were drawn, so the copy really used the stand-in.
  expect(drawn.names).toEqual([]);
});
