// The progress line: one line on stderr, rewritten in place, only on a
// terminal, never more often than every 200 ms, and gone before the report.
import { describe, expect, it } from "vitest";
import { clearActiveProgress, NO_PROGRESS, progressFor, progressLine, progressText } from "../src/progress.ts";

/** A terminal that records what was written, with a clock the test moves. */
function terminal(columns = 80): { writes: string[]; stream: { write(text: string): boolean; isTTY: boolean; columns: number } } {
  const writes: string[] = [];
  return { writes, stream: { write: (text: string) => writes.push(text) > 0, isTTY: true, columns } };
}

describe("progressLine", () => {
  it("rewrites one line in place, blanking what a longer line left behind", () => {
    const { writes, stream } = terminal();
    let now = 0;
    const line = progressLine(stream, () => now);
    line.show("Checking files: 10 of 100");
    now = 1000;
    line.show("Reading dates: 2 of 9");
    expect(writes).toEqual(["\rChecking files: 10 of 100", "\rReading dates: 2 of 9    "]);
  });

  it("shows at most one line every 200 ms, unless told to", () => {
    const { writes, stream } = terminal();
    let now = 1000;
    const line = progressLine(stream, () => now);
    line.show("a");
    now = 1199;
    line.show("b");
    expect(writes).toEqual(["\ra"]);
    line.show("c", true);
    now = 1398;
    line.show("d");
    now = 1399;
    line.show("e");
    expect(writes).toEqual(["\ra", "\rc", "\re"]);
  });

  it("clears the line, so what comes next starts at the left on a clean line", () => {
    const { writes, stream } = terminal();
    const line = progressLine(stream, () => 0);
    line.show("Copying: 1 of 2 files");
    line.clear();
    expect(writes.at(-1)).toBe(`\r${" ".repeat("Copying: 1 of 2 files".length)}\r`);
    line.clear();
    expect(writes).toHaveLength(2);
  });

  it("writes nothing to clear when nothing was shown", () => {
    const { writes, stream } = terminal();
    progressLine(stream, () => 0).clear();
    expect(writes).toEqual([]);
  });

  // A line that wraps can't be rewritten in place.
  it("cuts a line to the terminal's width less one", () => {
    const { writes, stream } = terminal(12);
    progressLine(stream, () => 0).show("Checking files: 10 of 100");
    expect(writes).toEqual(["\rChecking fi"]);
  });
});

// The crash handler writes straight to stderr: it clears the line first.
describe("clearActiveProgress", () => {
  it("clears the line last shown on a terminal, once", () => {
    const { writes, stream } = terminal();
    const line = progressLine(stream, () => 0);
    line.show("Reading dates: 1 of 2");
    clearActiveProgress();
    expect(writes.at(-1)).toBe(`\r${" ".repeat("Reading dates: 1 of 2".length)}\r`);
    clearActiveProgress();
    line.clear();
    expect(writes).toHaveLength(2);
  });

  it("does nothing once the line was cleared", () => {
    const { writes, stream } = terminal();
    const line = progressLine(stream, () => 0);
    line.show("x");
    line.clear();
    clearActiveProgress();
    expect(writes).toHaveLength(2);
  });
});

describe("progressFor", () => {
  it("shows progress on a terminal", () => {
    const { writes, stream } = terminal();
    progressFor(stream).show("x", true);
    expect(writes).toEqual(["\rx"]);
  });

  // A pipe, a file or a scheduled job's log gets nothing.
  it.each([false, undefined])("shows nothing when the stream isn't a terminal (isTTY %j)", (isTTY) => {
    const writes: string[] = [];
    const progress = progressFor({ write: (text: string) => writes.push(text) > 0, isTTY });
    progress.show("x", true);
    progress.clear();
    expect(progress).toBe(NO_PROGRESS);
    expect(writes).toEqual([]);
  });
});

describe("progressText", () => {
  it("says what is happening in plain numbers", () => {
    expect(progressText.finding(12345)).toBe("Looking for photos and videos: 12,345 found");
    expect(progressText.library(54321)).toBe("Looking at the library: 54,321 files");
    expect(progressText.library(1)).toBe("Looking at the library: 1 file");
    expect(progressText.checking(1234, 5000)).toBe("Checking files: 1,234 of 5,000");
    expect(progressText.dates(800, 4900)).toBe("Reading dates: 800 of 4,900");
  });

  it.each([
    [120, 3000, 2_100_000_000, 9_840_000_000, "Copying: 120 of 3,000 files (2.1 of 9.8 GB)"],
    [1, 2, 1_500_000, 340_000_000, "Copying: 1 of 2 files (1.5 of 340.0 MB)"],
    [0, 1, 0, 0, "Copying: 0 of 1 files (0.0 of 0.0 MB)"],
  ])("counts copies and their size: %d of %d", (done, total, bytes, totalBytes, text) => {
    expect(progressText.copying(done, total, bytes, totalBytes)).toBe(text);
  });
});
