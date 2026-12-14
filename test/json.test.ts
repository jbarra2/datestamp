// --json: one JSON document, in plain ASCII, with exact values.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DateChoice } from "../src/dates.ts";
import type { Entry } from "../src/import.ts";
import { asciiJson, JSON_FORMAT, jsonReport, type RunInfo } from "../src/json.ts";
import type { Report } from "../src/report.ts";

const WINDOWS = process.platform === "win32";
const ASCII = /^[\x20-\x7e\n]*$/;

describe("asciiJson", () => {
  // Characters a terminal acts on or shows misleadingly, and ones outside ASCII.
  const nasty = {
    escape: "a\u{1b}[2Jb",
    bell: "\u{7}",
    del: "\u{7f}",
    c1: "\u{9b}31m",
    bidi: "evil\u{202e}gpj.jpg",
    separators: "a\u{2028}b\u{2029}c",
    invisible: "z\u{200b}w\u{feff}j\u{2060}",
    accents: "Día de playa ñ ü",
    emoji: "\u{1f600}\u{200d}\u{1f525}",
    lone: "half \u{d800} pair",
    structure: 'a"b\\c\nd\re\tf',
    ["key \u{202e}"]: ["\u{1b}", 1, null, true],
  };

  it("writes nothing but printable ASCII and the layout's line breaks", () => {
    expect(asciiJson(nasty)).toMatch(ASCII);
  });

  it("reads back exactly", () => {
    expect(JSON.parse(asciiJson(nasty))).toEqual(nasty);
  });

  it("escapes each character outside ASCII as \\u and four hex digits", () => {
    expect(asciiJson("é\u{7f}\u{1f600}")).toBe('"\\u00e9\\u007f\\ud83d\\ude00"');
  });
});

const BASE = join(WINDOWS ? "C:\\" : "/", "data");
const SOURCE = join(BASE, "export");
const LIBRARY = join(BASE, "library");
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const EXIF: DateChoice = {
  kind: "metadata",
  clock: { year: 2026, month: 7, day: 4, hour: 21, minute: 15, second: 2 },
  source: "EXIF DateTimeOriginal",
  fromUtc: false,
};
const MODIFIED = Date.UTC(2026, 6, 10, 12, 34, 56, 789);
const RUN: RunInfo = {
  started: new Date(Date.UTC(2026, 11, 10, 18, 0, 0, 0)),
  finished: new Date(Date.UTC(2026, 11, 10, 18, 1, 7, 250)),
  exitCode: 1,
};

function copy(relative: string, extra: Partial<Entry> = {}): Entry {
  return {
    kind: "copy",
    relative,
    path: join(SOURCE, relative),
    choice: EXIF,
    sha256: HASH_A,
    size: 1234,
    modified: MODIFIED,
    target: { folder: ["2026", "07"], name: "2026-07-04_211502.jpg" },
    warnings: [],
    ...extra,
  } as Entry;
}

function report(entries: Entry[], apply = false, extra: Partial<Report> = {}): Report {
  return {
    paths: { source: SOURCE, library: LIBRARY, libraryExists: true },
    entries,
    others: new Map(),
    hidden: 0,
    folderErrors: [],
    leftovers: [],
    apply,
    zone: "America/Los_Angeles",
    ...extra,
  };
}

const parsed = (text: string): Record<string, unknown> => {
  expect(text.endsWith("}\n")).toBe(true);
  expect(text).toMatch(ASCII);
  return JSON.parse(text) as Record<string, unknown>;
};

describe("jsonReport", () => {
  it("holds the run, the summary, every file, every problem and the leftovers", () => {
    const entries: Entry[] = [
      copy("IMG_0001.JPG"),
      {
        kind: "duplicate",
        relative: join("Backup", "old.jpg"),
        sameAs: { library: join("2025", "01", "2025-01-01_000000.jpg") },
        sha256: HASH_B,
        size: 10,
        modified: Date.UTC(2025, 0, 1),
      },
      { kind: "error", relative: "empty.jpg", message: "it's empty" },
      { kind: "skipped", relative: "linked", reason: "a link, not followed" },
      { kind: "skipped", relative: "pipe.jpg", reason: "not a regular file" },
    ];
    const leftover = join(LIBRARY, ".datestamp-0123456789abcdef.tmp");
    const doc = parsed(
      jsonReport(
        report(entries, false, {
          folderErrors: [{ relative: join("DCIM", "locked"), message: "EACCES" }],
          others: new Map([
            [".avi", 1],
            [".aae", 2],
          ]),
          hidden: 3,
          leftovers: [leftover],
        }),
        RUN,
      ),
    );
    expect(doc).toEqual({
      format: JSON_FORMAT,
      ok: false,
      apply: false,
      started: "2026-12-10T18:00:00.000Z",
      finished: "2026-12-10T18:01:07.250Z",
      source: SOURCE,
      library: LIBRARY,
      library_existed: true,
      zone: "America/Los_Angeles",
      manifest: null,
      summary: {
        copies: 1,
        duplicates: 1,
        dates_from_file_names: 0,
        unknown_dates: 0,
        errors: 2,
        other_files: { ".aae": 2, ".avi": 1 },
        hidden: 3,
        links: 1,
        special_files: 1,
      },
      files: [
        {
          action: "copy",
          source_path: join(SOURCE, "IMG_0001.JPG"),
          path_is_exact: true,
          size: 1234,
          modified: "2026-07-10T12:34:56.789Z",
          sha256: HASH_A,
          library_path: join(LIBRARY, "2026", "07", "2026-07-04_211502.jpg"),
          date_from: "EXIF DateTimeOriginal",
          imported: null,
          note: null,
        },
        {
          action: "duplicate",
          source_path: join(SOURCE, "Backup", "old.jpg"),
          path_is_exact: true,
          size: 10,
          modified: "2025-01-01T00:00:00.000Z",
          sha256: HASH_B,
          library_path: join(LIBRARY, "2025", "01", "2025-01-01_000000.jpg"),
          date_from: null,
          imported: null,
          note: `same as ${join("2025", "01", "2025-01-01_000000.jpg")} in the library`,
        },
        ...[
          ["error", "empty.jpg", "it's empty"],
          ["skipped", "linked", "a link, not followed"],
          ["skipped", "pipe.jpg", "not a regular file"],
        ].map(([action, relative, note]) => ({
          action,
          source_path: join(SOURCE, relative ?? ""),
          path_is_exact: true,
          size: null,
          modified: null,
          sha256: null,
          library_path: null,
          date_from: null,
          imported: null,
          note,
        })),
      ],
      errors: [
        { path: join(SOURCE, "DCIM", "locked"), message: "couldn't read the folder: EACCES" },
        { path: join(SOURCE, "empty.jpg"), message: "it's empty" },
      ],
      leftovers: [leftover],
    });
  });

  // The same on every system: Windows lists names sorted, Linux doesn't.
  it("lists the other files' kinds in sorted order", () => {
    const others = new Map([
      [".zip", 1],
      [".aae", 2],
      [".mkv", 3],
    ]);
    const doc = parsed(jsonReport(report([], false, { others }), RUN));
    expect(Object.keys((doc["summary"] as { other_files: object }).other_files)).toEqual([".aae", ".mkv", ".zip"]);
  });

  // A name left alone because of the name is shown as the report shows it,
  // which can be another file's path: a script can tell these rows apart.
  it("marks the path of a file left alone because of its name as not exact", () => {
    const entries: Entry[] = [
      { kind: "error", relative: "a\u{fffd}.jpg", message: "its name isn't valid UTF-8, so it was left alone", badName: true },
      { kind: "error", relative: "empty.jpg", message: "it's empty" },
      copy("a\u{fffd}.jpg"),
    ];
    expect(parsed(jsonReport(report(entries), RUN))["files"]).toMatchObject([
      { action: "error", path_is_exact: false },
      { action: "error", path_is_exact: true },
      { action: "copy", path_is_exact: true },
    ]);
  });

  it("records what --apply did, and counts a problem after a copy as an error", () => {
    const entries = [copy("IMG_0001.JPG", { imported: new Date(Date.UTC(2026, 11, 10, 18, 0, 30, 5)), warnings: ["a", "b"] })];
    const doc = parsed(jsonReport(report(entries, true), RUN));
    expect(doc["apply"]).toBe(true);
    expect(doc["files"]).toMatchObject([{ action: "copied", imported: "2026-12-10T18:00:30.005Z", note: "a; b" }]);
    expect(doc["errors"]).toEqual([
      { path: join(SOURCE, "IMG_0001.JPG"), message: "copied, but a" },
      { path: join(SOURCE, "IMG_0001.JPG"), message: "copied, but b" },
    ]);
    expect(doc["summary"]).toMatchObject({ copies: 1, errors: 2 });
  });

  it("says ok only when the exit code is 0", () => {
    expect(parsed(jsonReport(report([]), { ...RUN, exitCode: 0 }))["ok"]).toBe(true);
    expect(parsed(jsonReport(report([]), { ...RUN, exitCode: 1 }))["ok"]).toBe(false);
  });

  it.each([
    [{ path: join(BASE, "m.csv") }, { path: join(BASE, "m.csv"), written: true, error: null }],
    [{ path: join(BASE, "m.csv"), error: "ENOSPC" }, { path: join(BASE, "m.csv"), written: false, error: "ENOSPC" }],
  ])("says whether the manifest %j was written", (manifest, expected) => {
    expect(parsed(jsonReport(report([]), { ...RUN, manifest }))["manifest"]).toEqual(expected);
  });

  // The manifest guards formulas by changing odd names; --json never does.
  it("keeps names exact, however odd", () => {
    const odd = "a;=1+1;\u{202e}b\u{1b}.jpg";
    const doc = parsed(jsonReport(report([copy(odd)]), RUN));
    expect(doc["files"]).toMatchObject([{ source_path: join(SOURCE, odd) }]);
  });

  // Different numbers for each count, so two fields swapped would show.
  it("counts each kind apart, as the summary does", () => {
    const dateOnly: DateChoice = { kind: "filename-date", date: { year: 2026, month: 7, day: 5 }, pattern: "IMG-YYYYMMDD-WA" };
    const named: DateChoice = { ...EXIF, kind: "filename", pattern: "PXL_YYYYMMDD_HHMMSSmmm", fromUtc: true } as DateChoice;
    const entries: Entry[] = [
      copy("a.jpg", { choice: dateOnly }),
      copy("b.jpg", { choice: named }),
      copy("c.jpg", { choice: { kind: "unknown" } }),
      copy("d.jpg"),
      copy("e.jpg"),
      { kind: "skipped", relative: "l1", reason: "a link, not followed" },
      { kind: "skipped", relative: "l2", reason: "a link, not followed" },
      { kind: "skipped", relative: "l3", reason: "a link, not followed" },
      { kind: "skipped", relative: "p1", reason: "not a regular file" },
    ];
    expect(parsed(jsonReport(report(entries, false, { hidden: 4 }), RUN))["summary"]).toEqual({
      copies: 5,
      duplicates: 0,
      dates_from_file_names: 2,
      unknown_dates: 1,
      errors: 0,
      other_files: {},
      hidden: 4,
      links: 3,
      special_files: 1,
    });
  });

  it("writes null for a value that isn't there, and points a duplicate at the copy this import makes", () => {
    const entries: Entry[] = [
      copy("a.jpg", { modified: 8.64e15 + 1 }),
      { kind: "duplicate", relative: "b.jpg", sameAs: { source: "a.jpg" }, sha256: HASH_A, size: 1234, modified: MODIFIED },
      { kind: "duplicate", relative: "c.jpg", sameAs: { source: "gone.jpg" }, sha256: HASH_A, size: 1234, modified: MODIFIED },
    ];
    const planned = join(LIBRARY, "2026", "07", "2026-07-04_211502.jpg");
    expect(parsed(jsonReport(report(entries), RUN))["files"]).toMatchObject([
      { source_path: join(SOURCE, "a.jpg"), modified: null, library_path: planned },
      { source_path: join(SOURCE, "b.jpg"), library_path: planned, note: "same as a.jpg in this import" },
      { source_path: join(SOURCE, "c.jpg"), library_path: null, note: "same as gone.jpg in this import" },
    ]);
  });
});
