// Which files datestamp imports. Everything else is left alone and counted.
import { extname } from "node:path";

/** Photos, including the common camera raw formats. */
const PHOTO_EXTENSIONS = new Set([
  ".jpg", ".jpeg", ".heic", ".heif", ".png", ".gif", ".webp", ".tif", ".tiff", ".avif",
  ".dng", ".cr2", ".cr3", ".nef", ".arw", ".orf", ".rw2", ".raf", ".srw", ".pef",
]);

/**
 * Videos in the QuickTime family, whose dates datestamp knows how to read.
 * Other video formats (AVI, MKV, MTS, WMV) are left alone.
 */
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".3gp", ".3g2"]);

/** Is this a photo or video datestamp imports, going by its extension? */
export function isMediaName(name: string): boolean {
  const extension = extname(name).toLowerCase();
  return PHOTO_EXTENSIONS.has(extension) || VIDEO_EXTENSIONS.has(extension);
}

/**
 * Hidden files and folders are left alone: thumbnail caches (.thumbnails),
 * Android's trash (.trashed-…), and macOS metadata (._IMG_0001.JPG).
 */
export function isHiddenName(name: string): boolean {
  return name.startsWith(".");
}

// Folders the system keeps at the root of a drive: Windows' index and recycle
// bins (which hold deleted photos under their own extension), and the folder
// fsck fills on Linux. Only the system can read some of them.
const SYSTEM_FOLDERS = new Set(["system volume information", "$recycle.bin", "recycler", "lost+found"]);

/**
 * Is this one of the system's own folders, or a trash folder (Linux's
 * .Trash and .Trash-1000, macOS's .Trashes)? They are left alone like hidden
 * folders, and never read in the library: a deleted photo isn't in it.
 */
export function isSystemName(name: string): boolean {
  const lower = name.toLowerCase();
  return SYSTEM_FOLDERS.has(lower) || lower === ".trash" || lower === ".trashes" || lower.startsWith(".trash-");
}

/** How a file that isn't imported is counted in the summary. */
export function otherKind(name: string): string {
  return extname(name).toLowerCase() || "(no extension)";
}

/** Does ExifTool's MIME type say the content is a photo or a video? */
export function isMediaMime(mime: unknown): boolean {
  return typeof mime === "string" && /^(?:image|video)\/\S+$/.test(mime);
}
