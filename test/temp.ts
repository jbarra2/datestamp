// Temporary folders for tests. Each test removes only folders it made here.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PREFIX = join(tmpdir(), "datestamp-test-");

/** A new empty folder under the OS temp folder. */
export async function makeTempDir(): Promise<string> {
  return mkdtemp(PREFIX);
}

/** Removes a folder made by makeTempDir, and refuses anything else. */
export async function removeTempDir(folder: string): Promise<void> {
  if (!folder.startsWith(PREFIX)) throw new Error(`not a test folder: ${folder}`);
  await rm(folder, { recursive: true, force: true });
}
