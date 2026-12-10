// The summary and the error list, from a report built by hand: problems after
// a copy is in place, and folders that couldn't be read, count as errors.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CopyEntry, Entry } from "../src/import.ts";
import { countErrors, formatReport, type Report } from "../src/report.ts";

const copied: CopyEntry = {
  kind: "copy",
  relative: "IMG_0001.JPG",
  path: join("export", "IMG_0001.JPG"),
  choice: { kind: "metadata", clock: { year: 2026, month: 11, day: 25, hour: 14, minute: 22, second: 33 }, source: "EXIF DateTimeOriginal", fromUtc: false },
  sha256: "0".repeat(64),
  size: 10,
  modified: 0,
  target: { folder: ["2026", "11"], name: "2026-11-25_142233.jpg" },
  warnings: [],
};

function report(entries: Entry[], folderErrors: Report["folderErrors"] = []): Report {
  return {
    apply: true,
    zone: "America/Los_Angeles",
    paths: { source: "export", library: "library", libraryExists: true },
    entries,
    others: new Map(),
    hidden: 0,
    folderErrors,
    leftovers: [],
  };
}

describe("errors", () => {
  it("are none for a clean copy", () => {
    const clean = report([copied]);
    expect(countErrors(clean)).toBe(0);
    expect(formatReport(clean)).toMatch(/ {2}Copied: +1\n(?:.*\n){3} {2}Errors: +0\n/);
  });

  it("include a problem after a copy was in place, which still counts as copied", () => {
    const warned = report([{ ...copied, warnings: ["couldn't flush the folder 2026/11 to disk: EINVAL"] }]);
    expect(countErrors(warned)).toBe(1);
    const text = formatReport(warned);
    expect(text).toMatch(/ {2}Copied: +1\n(?:.*\n){3} {2}Errors: +1\n/);
    expect(text).toContain("Errors:\n  IMG_0001.JPG: copied, but couldn't flush the folder 2026/11 to disk: EINVAL\n");
  });

  it("include a folder that couldn't be read, with the source folder itself shown as .", () => {
    const unread = report([], [
      { relative: "", message: "EACCES: permission denied" },
      { relative: "locked", message: "EACCES: permission denied" },
    ]);
    expect(countErrors(unread)).toBe(2);
    expect(formatReport(unread)).toContain(
      "Errors:\n  .: couldn't read the folder: EACCES: permission denied\n  locked: couldn't read the folder: EACCES: permission denied\n",
    );
  });

  it("list other kinds of file in the same order on every system", () => {
    const others = report([]);
    others.others = new Map([
      [".txt", 2],
      [".aae", 1],
    ]);
    expect(formatReport(others)).toMatch(/\n {2}Left alone: +3 other files \(\.aae 1, \.txt 2\)\n/);
  });

  it("include files that weren't handled", () => {
    expect(countErrors(report([{ kind: "error", relative: "a.jpg", message: "it isn't a photo or video" }, copied]))).toBe(1);
  });
});
