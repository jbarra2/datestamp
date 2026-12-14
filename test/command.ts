// Running the built command the way a user runs it, node dist/cli.js ...,
// and looking at folders before and after.
import { execFile, type ExecFileException } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

export async function datestamp(args: string[], env: Record<string, string> = {}, cwd?: string): Promise<Run> {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      // Under the test's own 30-second limit, so a hung run ends with its test.
      timeout: 25_000,
      env: { ...process.env, ...env },
      ...(cwd === undefined ? {} : { cwd }),
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as ExecFileException & { stdout?: string; stderr?: string };
    if (typeof failed.code !== "number") throw error;
    return { code: failed.code, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
}

export const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

/** Every entry under `root`: files with their hash, size and modified time. */
export async function tree(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(folder: string, prefix: string): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) out[key] = "link";
      else if (entry.isDirectory()) {
        out[key] = "folder";
        await walk(path, key);
      } else {
        const info = await stat(path, { bigint: true });
        out[key] = `${sha256(await readFile(path))} ${info.size} ${info.mtimeNs}`;
      }
    }
  }
  await walk(root, "");
  return out;
}
