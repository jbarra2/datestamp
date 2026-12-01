// Hidden characters in the code: a bidirectional override or a stray control
// character can make code read differently from what runs. Every tracked text
// file writes such characters as escapes instead.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FOLDERS = ["src", "test", "scripts", ".githooks"];
const TOP_FILES = ["package.json", "tsconfig.json", "tsconfig.build.json", "vitest.config.ts", ".npmrc", "CLAUDE.md", "README.md", "LOG.md"];

// Control characters other than tab, newline and carriage return; C1
// controls; bidirectional marks, embeddings, overrides and isolates; line and
// paragraph separators; the byte order mark; and the Arabic letter mark, zero
// width space, word joiner and invisible operators.
const HIDDEN = /[\u{0}-\u{8}\u{b}\u{c}\u{e}-\u{1f}\u{7f}-\u{9f}\u{200e}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}\u{2028}\u{2029}\u{feff}\u{61c}\u{200b}\u{2060}-\u{2064}]/u;

function files(): string[] {
  const out = TOP_FILES.map((name) => join(ROOT, name));
  for (const folder of FOLDERS) {
    for (const name of readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })) {
      const path = join(ROOT, folder, name);
      if (statSync(path).isFile()) out.push(path);
    }
  }
  return out;
}

describe("hidden characters", () => {
  it.each(["a\u{202e}b", "a\u{2066}b", "a\u{1b}[0m", "a\u{0}b", "\u{feff}a", "a\u{2028}b"])("the check spots %j", (text) => {
    expect(HIDDEN.test(text)).toBe(true);
  });

  it.each(["plain text", "tab\tand newline\n", "windows\r\n", "café 写真 😀", `${String.fromCharCode(92)}u{202e} written as an escape`])(
    "the check lets %j through",
    (text) => {
      expect(HIDDEN.test(text)).toBe(false);
    },
  );

  it("finds none in the project's own files", () => {
    const offenders = files()
      .filter((path) => HIDDEN.test(readFileSync(path, "utf8")))
      .map((path) => relative(ROOT, path));
    expect(offenders).toEqual([]);
  });
});
