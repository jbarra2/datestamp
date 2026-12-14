// The command line wires the progress line to stderr, and only when stderr
// is a terminal: stdout keeps nothing but the report.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createProgram } from "../src/program.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

let root = "";
let saved: PropertyDescriptor | undefined;

beforeEach(async () => {
  root = await makeTempDir();
  await mkdir(join(root, "export"));
  saved = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
});

afterEach(async () => {
  if (saved === undefined) delete (process.stderr as { isTTY?: boolean }).isTTY;
  else Object.defineProperty(process.stderr, "isTTY", saved);
  process.exitCode = undefined;
  vi.restoreAllMocks();
  await removeTempDir(root);
});

async function importWith(isTTY: boolean): Promise<{ out: string; err: string }> {
  Object.defineProperty(process.stderr, "isTTY", { value: isTTY, configurable: true, writable: true });
  let out = "";
  let err = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    err += String(chunk);
    return true;
  });
  await createProgram().parseAsync(["import", join(root, "export"), join(root, "library")], { from: "user" });
  vi.restoreAllMocks();
  return { out, err };
}

it("shows progress on stderr when stderr is a terminal, and keeps stdout to the report", async () => {
  const { out, err } = await importWith(true);
  expect(err).toContain("\rLooking for photos and videos: 0 found");
  expect(err.endsWith("\r")).toBe(true);
  expect(out).not.toContain("\r");
  expect(out.startsWith("Dry run: nothing will be written.")).toBe(true);
});

it("shows nothing on stderr when it isn't a terminal", async () => {
  const { out, err } = await importWith(false);
  expect(err).toBe("");
  expect(out.startsWith("Dry run: nothing will be written.")).toBe(true);
});
