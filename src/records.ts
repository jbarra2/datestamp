// One record for each photo or video the import handled: what happened to it
// and where it went. The manifest and --json are both made from these, so
// they never disagree.
import { join } from "node:path";
import type { Entry } from "./import.js";
import { howDated, type Report } from "./report.js";

export interface FileRecord {
  /** copy (in a dry run), copied, duplicate, error or skipped. */
  action: "copy" | "copied" | "duplicate" | "error" | "skipped";
  /** The file in the source, as an absolute path. */
  source_path: string;
  /**
   * False for a file left alone because of its name: its path is shown as
   * the report shows it (U+FFFD for bytes that aren't UTF-8), which may not
   * open it and may even be another file's path.
   */
  path_is_exact: boolean;
  size: number | null;
  /** The file's modified time when it was read, ISO 8601 in UTC. */
  modified: string | null;
  sha256: string | null;
  /** Where the copy goes or went; for a duplicate, the copy it matches. */
  library_path: string | null;
  /** Where the date came from, as the report says it. */
  date_from: string | null;
  /** When --apply put the copy in place, ISO 8601 in UTC. */
  imported: string | null;
  /** Why a file is a duplicate, an error or skipped, and any problem after a copy. */
  note: string | null;
}

/** ISO 8601 in UTC, or null for a time past what a Date holds (a disk can store one). */
export function utcTime(ms: number): string | null {
  const at = new Date(ms);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** A record for each file in the report, in the report's order. Paths are absolute. */
export function fileRecords(report: Report): FileRecord[] {
  const { source, library } = report.paths;
  const copies = new Map<string, string>();
  for (const entry of report.entries) {
    if (entry.kind === "copy") copies.set(entry.relative, join(library, ...entry.target.folder, entry.target.name));
  }
  const nothing = { size: null, modified: null, sha256: null, library_path: null, date_from: null, imported: null };

  return report.entries.map((entry: Entry): FileRecord => {
    const source_path = join(source, entry.relative);
    switch (entry.kind) {
      case "copy":
        return {
          action: report.apply ? "copied" : "copy",
          source_path,
          path_is_exact: true,
          size: entry.size,
          modified: utcTime(entry.modified),
          sha256: entry.sha256,
          library_path: copies.get(entry.relative) ?? null,
          date_from: howDated(entry.choice, report.zone),
          imported: entry.imported === undefined ? null : entry.imported.toISOString(),
          note: entry.warnings.length === 0 ? null : entry.warnings.join("; "),
        };
      case "duplicate": {
        // A duplicate points at the copy it matches: the library file, or
        // the copy this import makes of another source file.
        const { sameAs } = entry;
        const inLibrary = "library" in sameAs;
        return {
          action: "duplicate",
          source_path,
          path_is_exact: true,
          size: entry.size,
          modified: utcTime(entry.modified),
          sha256: entry.sha256,
          library_path: inLibrary ? join(library, sameAs.library) : (copies.get(sameAs.source) ?? null),
          date_from: null,
          imported: null,
          note: inLibrary ? `same as ${sameAs.library} in the library` : `same as ${sameAs.source} in this import`,
        };
      }
      case "error":
        return { action: "error", source_path, path_is_exact: entry.badName !== true, ...nothing, note: entry.message };
      case "skipped":
        return { action: "skipped", source_path, path_is_exact: true, ...nothing, note: entry.reason };
    }
  });
}
