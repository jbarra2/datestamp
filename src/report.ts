// What datestamp import prints: one line per file, then the summary.
import { join } from "node:path";
import type { DateChoice } from "./dates.js";
import type { Entry, Plan } from "./import.js";
import { UNKNOWN_DATE_FOLDER, type Target } from "./names.js";
import { printable } from "./text.js";

export interface Report extends Omit<Plan, "names"> {
  apply: boolean;
  zone: string;
  /** The manifest file's absolute path, with --manifest. */
  manifest?: string;
}

/** Where a date came from, as the report and the manifest say it. */
export function howDated(choice: DateChoice, zone: string): string {
  const converted = (fromUtc: boolean): string => (fromUtc ? `, UTC to ${zone}` : "");
  switch (choice.kind) {
    case "metadata":
      return `${choice.source}${converted(choice.fromUtc)}`;
    case "filename":
      return `file name${converted(choice.fromUtc)}`;
    case "filename-date":
      return "file name, date only";
    case "unknown":
      return "no date found";
  }
}

const libraryPath = (target: Target): string => join(...target.folder, target.name);

function entryLine(entry: Entry, report: Report): string {
  const label = (text: string): string => text.padEnd(10);
  switch (entry.kind) {
    case "copy":
      return `${label(report.apply ? "copied" : "copy")} ${entry.relative} -> ${libraryPath(entry.target)} (${howDated(entry.choice, report.zone)})`;
    case "duplicate":
      return "library" in entry.sameAs
        ? `${label("duplicate")} ${entry.relative} (same as ${entry.sameAs.library} in the library)`
        : `${label("duplicate")} ${entry.relative} (same as ${entry.sameAs.source} in this import)`;
    case "error":
      return `${label("error")} ${entry.relative}: ${entry.message}`;
    case "skipped":
      return `${label("skipped")} ${entry.relative} (${entry.reason})`;
  }
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Every problem: files that weren't handled, folders that couldn't be read, and trouble after a copy. */
export function errorLines(report: Report): string[] {
  const lines: string[] = [];
  for (const folder of report.folderErrors) {
    lines.push(`${folder.relative === "" ? "." : folder.relative}: couldn't read the folder: ${folder.message}`);
  }
  for (const entry of report.entries) {
    if (entry.kind === "error") lines.push(`${entry.relative}: ${entry.message}`);
    if (entry.kind === "copy") for (const warning of entry.warnings) lines.push(`${entry.relative}: copied, but ${warning}`);
  }
  return lines;
}

export function countErrors(report: Report): number {
  return errorLines(report).length;
}

/** The whole report, every line made safe for a terminal. */
export function formatReport(report: Report): string {
  const copies = report.entries.filter((e) => e.kind === "copy");
  const duplicates = report.entries.filter((e) => e.kind === "duplicate").length;
  const fromNames = copies.filter((e) => e.choice.kind === "filename" || e.choice.kind === "filename-date").length;
  const unknown = copies.filter((e) => e.choice.kind === "unknown");
  const errors = errorLines(report);
  const links = report.entries.filter((e) => e.kind === "skipped" && e.reason.startsWith("a link")).length;
  const special = report.entries.filter((e) => e.kind === "skipped").length - links;
  const otherCount = [...report.others.values()].reduce((sum, n) => sum + n, 0);

  const count = (label: string, n: number | string): string => `  ${`${label}:`.padEnd(23)}${n}`;
  const dryRun =
    report.manifest === undefined
      ? "Dry run: nothing will be written. Add --apply to copy."
      : "Dry run: only the manifest will be written. Add --apply to copy.";
  const lines = [
    report.apply ? "Copying into the library." : dryRun,
    `Source:  ${report.paths.source}`,
    `Library: ${report.paths.library}${report.paths.libraryExists ? "" : report.apply ? " (new)" : " (doesn't exist yet)"}`,
    `Time zone for dates stored in UTC: ${report.zone}`,
    ...(report.manifest === undefined ? [] : [`Manifest: ${report.manifest}`]),
    "",
    ...report.entries.map((entry) => entryLine(entry, report)),
    "",
    report.apply ? "Summary:" : "Summary (dry run):",
    count(report.apply ? "Copied" : "Would copy", copies.length),
    count("Duplicates skipped", duplicates),
    count("Dates from file names", fromNames),
    count("Unknown dates", unknown.length),
    count("Errors", errors.length),
  ];

  const alone: string[] = [];
  if (otherCount > 0) {
    const kinds = [...report.others.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    alone.push(`${plural(otherCount, "other file")} (${kinds.map(([kind, n]) => `${kind} ${n}`).join(", ")})`);
  }
  if (report.hidden > 0) alone.push(`${report.hidden} hidden`);
  if (links > 0) alone.push(plural(links, "link"));
  if (special > 0) alone.push(plural(special, "special file"));
  if (alone.length > 0) lines.push(count("Left alone", alone.join(", ")));

  if (unknown.length > 0) {
    lines.push("", `Unknown dates, filed in ${UNKNOWN_DATE_FOLDER}:`, ...unknown.map((e) => `  ${e.relative}`));
  }
  if (errors.length > 0) lines.push("", "Errors:", ...errors.map((line) => `  ${line}`));
  if (report.leftovers.length > 0) {
    lines.push("", "Temporary files left by an earlier run (safe to delete):", ...report.leftovers.map((p) => `  ${p}`));
  }
  return `${lines.map(printable).join("\n")}\n`;
}
