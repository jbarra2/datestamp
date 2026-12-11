import { isAbsolute, resolve } from "node:path";
import { DefaultExiftoolArgs, ExifTool } from "exiftool-vendored";
import type { DateTags } from "./dates.js";

/**
 * The one place datestamp starts ExifTool. `-config ""` turns ExifTool's
 * config file off, so a .ExifTool_config file in the folder datestamp runs
 * from, or in a home folder, never runs as code. ExifTool reads -config only
 * as its first arguments. Up to `maxProcs` ExifTool processes run at once;
 * more are started only while reads are waiting, each at most 250 ms after
 * the one before (batch-cluster's own default is 1.5 seconds).
 */
export function startExifTool(maxProcs = 1): ExifTool {
  return new ExifTool({
    maxProcs,
    minDelayBetweenSpawnMillis: 250,
    exiftoolArgs: ["-config", "", ...DefaultExiftoolArgs],
  });
}

/**
 * The arguments datestamp reads tags with. They are fixed: nothing in them
 * comes from a file name or from metadata, and none of them runs Perl, reads
 * another file, or writes anything. -G0 names each tag by its family
 * (EXIF:CreateDate, QuickTime:CreateDate). Apple's Keys:CreationDate comes
 * back as QuickTime:CreationDate. -fast skips trailers at the end of a JPEG
 * but still reads a movie header placed after the media data.
 */
export const READ_ARGS: readonly string[] = Object.freeze([
  "-G0",
  "-fast",
  "-api",
  "LargeFileSupport=1",
  "-EXIF:DateTimeOriginal",
  "-EXIF:CreateDate",
  "-Keys:CreationDate",
  "-QuickTime:CreateDate",
  "-File:MIMEType",
  "-ExifTool:Error",
]);

/**
 * Do two absolute paths name the same file, as ExifTool writes them back?
 * ExifTool turns backslashes into slashes; Windows ignores case.
 */
function samePath(a: string, b: string): boolean {
  const normal = (path: string): string => {
    const slashed = path.replaceAll("\\", "/");
    return process.platform === "win32" ? slashed.toLowerCase() : slashed;
  };
  return normal(a) === normal(b);
}

/** The tags datestamp uses from one file, as ExifTool printed them. */
export interface FileTags extends DateTags {
  mimeType: unknown;
  /** ExifTool's errors for this file. Empty when it read the file. */
  errors: string[];
}

/**
 * Reads the date tags and the MIME type of `file`. The path must be absolute,
 * so ExifTool can never read it as an option. Rejects when ExifTool can't
 * open the file at all.
 */
export async function readTags(exifTool: ExifTool, file: string): Promise<FileTags> {
  if (!isAbsolute(file)) throw new Error(`ExifTool needs an absolute path, not ${file}`);
  const tags = (await exifTool.readRaw(file, { readArgs: [...READ_ARGS] })) as unknown as Record<string, unknown>;
  // ExifTool names the file each answer is for. An answer that names another
  // file (a tag can hold the text that marks the end of an answer) is refused.
  const answered = tags["SourceFile"];
  if (typeof answered !== "string" || !samePath(answered, resolve(file))) {
    throw new Error(`ExifTool answered for another file (${String(answered)})`);
  }
  const errors = tags["errors"];
  return {
    dateTimeOriginal: tags["EXIF:DateTimeOriginal"],
    createDate: tags["EXIF:CreateDate"],
    quickTimeCreationDate: tags["QuickTime:CreationDate"],
    quickTimeCreateDate: tags["QuickTime:CreateDate"],
    mimeType: tags["File:MIMEType"],
    errors: Array.isArray(errors) ? errors.map(String) : [],
  };
}
