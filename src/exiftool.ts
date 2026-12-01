import { isAbsolute } from "node:path";
import { DefaultExiftoolArgs, ExifTool } from "exiftool-vendored";
import type { DateTags } from "./dates.js";

/**
 * The one place datestamp starts ExifTool. `-config ""` turns ExifTool's
 * config file off, so a .ExifTool_config file in the folder datestamp runs
 * from, or in a home folder, never runs as code. ExifTool reads -config only
 * as its first arguments.
 */
export function startExifTool(): ExifTool {
  return new ExifTool({
    maxProcs: 1,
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
