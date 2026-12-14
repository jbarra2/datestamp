// Helpers for the tests that read the source in src/ as text.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SRC = fileURLToPath(new URL("../src", import.meta.url));

/**
 * Every file in src/, whatever its extension, as [path relative to src/ with /
 * separators, text]. The build compiles more than .ts (.tsx, .js with allowJs),
 * so the scans read everything.
 */
export function sourceFiles(): [string, string][] {
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((name) => statSync(join(SRC, name)).isFile())
    .map((name): [string, string] => [name.replaceAll("\\", "/"), readFileSync(join(SRC, name), "utf8")]);
  if (files.length === 0) throw new Error("src/ has no source files");
  return files;
}
