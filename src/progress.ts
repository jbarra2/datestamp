// Progress while a big import runs, so it never looks hung: one line on
// stderr, rewritten in place, and only when stderr is a terminal (a pipe, a
// file or a scheduled job's log gets nothing). Only counts are shown, never
// file names.

/** Where the line goes: a terminal stream such as process.stderr. */
export interface ProgressStream {
  write(text: string): unknown;
  isTTY?: boolean | undefined;
  columns?: number | undefined;
}

export interface Progress {
  /** Shows `text` in place of the last line: at most every 200 ms, unless `force`. */
  show(text: string, force?: boolean): void;
  /** Removes the line, so what is printed next starts on a clean line. */
  clear(): void;
}

/** Shows nothing: for output that isn't a terminal. */
export const NO_PROGRESS: Progress = Object.freeze({
  show(): void {},
  clear(): void {},
});

const INTERVAL_MS = 200;

/** The line on screen now, if any, so the crash handler can clear it. */
let active: Progress | undefined;

/** Clears the progress line on screen, if there is one: before a crash message. */
export function clearActiveProgress(): void {
  active?.clear();
}

/**
 * A progress line on `stream`, rewritten in place. The clock is one that
 * never steps back, so a change to the system time can't hold the line.
 */
export function progressLine(stream: ProgressStream, now: () => number = () => performance.now()): Progress {
  let shown = 0;
  let last = Number.NEGATIVE_INFINITY;
  const line: Progress = {
    show(text: string, force = false): void {
      const at = now();
      if (!force && at - last < INTERVAL_MS) return;
      last = at;
      // A line that wraps can't be rewritten in place.
      const width = Math.max(1, (stream.columns ?? 80) - 1);
      const cut = text.length > width ? text.slice(0, width) : text;
      stream.write(`\r${cut.padEnd(shown)}`);
      shown = cut.length;
      active = line;
    },
    clear(): void {
      if (shown === 0) return;
      stream.write(`\r${" ".repeat(shown)}\r`);
      shown = 0;
      if (active === line) active = undefined;
    },
  };
  return line;
}

/** A progress line on `stream` if it is a terminal, otherwise none. */
export function progressFor(stream: ProgressStream): Progress {
  return stream.isTTY === true ? progressLine(stream) : NO_PROGRESS;
}

const count = (n: number): string => n.toLocaleString("en-US");

/** Bytes in the unit of `total`: MB below a gigabyte, GB from there. */
function sizes(done: number, total: number): string {
  const [unit, scale] = total >= 1e9 ? ["GB", 1e9] : ["MB", 1e6];
  return `${(done / scale).toFixed(1)} of ${(total / scale).toFixed(1)} ${unit}`;
}

/** What each phase says. */
export const progressText = Object.freeze({
  finding: (found: number): string => `Looking for photos and videos: ${count(found)} found`,
  library: (seen: number): string => `Looking at the library: ${count(seen)} ${seen === 1 ? "file" : "files"}`,
  checking: (done: number, total: number): string => `Checking files: ${count(done)} of ${count(total)}`,
  dates: (done: number, total: number): string => `Reading dates: ${count(done)} of ${count(total)}`,
  copying: (done: number, total: number, bytes: number, totalBytes: number): string =>
    `Copying: ${count(done)} of ${count(total)} files (${sizes(bytes, totalBytes)})`,
});
