// --json: the result as one JSON document on stdout, for scripts and
// monitoring, in place of the report. Values are as datestamp read them
// (paths unchanged, unlike the manifest's), and the text is plain ASCII: any
// other character is written as a \u escape, so a terminal can't be steered
// by a file name and a JSON parser still reads the name back as it was.
import { join } from "node:path";
import { fileRecords } from "./records.js";
import { problems, summaryCounts, type Report } from "./report.js";

/** The document's layout version. A change a script could trip on raises it. */
export const JSON_FORMAT = 1;

/** How the run went, beyond the report itself. */
export interface RunInfo {
  started: Date;
  finished: Date;
  /** The exit code the run returns. */
  exitCode: number;
  /** With --manifest: its path, and why it couldn't be written, if it couldn't. */
  manifest?: { path: string; error?: string };
}

/** `value` as JSON text in plain ASCII, laid out with two-space indents. */
export function asciiJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(/[^\x20-\x7e\n]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** The whole result as one JSON document, ending with a line break. */
export function jsonReport(report: Report, run: RunInfo): string {
  const counts = summaryCounts(report);
  const document = {
    format: JSON_FORMAT,
    ok: run.exitCode === 0,
    apply: report.apply,
    started: run.started.toISOString(),
    finished: run.finished.toISOString(),
    source: report.paths.source,
    library: report.paths.library,
    library_existed: report.paths.libraryExists,
    zone: report.zone,
    manifest:
      run.manifest === undefined
        ? null
        : { path: run.manifest.path, written: run.manifest.error === undefined, error: run.manifest.error ?? null },
    summary: {
      copies: counts.copies,
      duplicates: counts.duplicates,
      dates_from_file_names: counts.datesFromFileNames,
      unknown_dates: counts.unknownDates,
      errors: counts.errors,
      other_files: Object.fromEntries(counts.others),
      hidden: counts.hidden,
      links: counts.links,
      special_files: counts.special,
    },
    files: fileRecords(report),
    errors: problems(report).map((problem) => ({ path: join(report.paths.source, problem.relative), message: problem.message })),
    leftovers: report.leftovers,
  };
  return `${asciiJson(document)}\n`;
}
