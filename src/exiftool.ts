import { DefaultExiftoolArgs, ExifTool } from "exiftool-vendored";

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
