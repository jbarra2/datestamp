// How datestamp decides when a photo or video was taken. Pure functions: no
// file access, and nothing here depends on the machine's own time zone.

/** A date and time as a clock showed it, with no time zone. */
export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** A date with no time of day. */
export interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

/** The date tags ExifTool read from a file, as raw values. */
export interface DateTags {
  dateTimeOriginal?: unknown;
  createDate?: unknown;
  quickTimeCreationDate?: unknown;
  quickTimeCreateDate?: unknown;
}

export type MetadataSource =
  | "EXIF DateTimeOriginal"
  | "EXIF CreateDate"
  | "QuickTime CreationDate"
  | "QuickTime CreateDate";

export type DateChoice =
  | { kind: "metadata"; clock: WallClock; source: MetadataSource; fromUtc: boolean }
  | { kind: "filename"; clock: WallClock; pattern: string; fromUtc: boolean }
  | { kind: "filename-date"; date: CalendarDate; pattern: string }
  | { kind: "unknown" };

/** Dates before this year are treated as unreliable (an unset clock). */
export const MIN_YEAR = 1900;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isValidDate(year: number, month: number, day: number): boolean {
  return (
    Number.isInteger(year) &&
    Number.isInteger(month) &&
    Number.isInteger(day) &&
    year >= MIN_YEAR &&
    year <= 9999 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month)
  );
}

function isValidTime(hour: number, minute: number, second: number): boolean {
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;
}

function isValidClock(c: WallClock): boolean {
  return isValidDate(c.year, c.month, c.day) && isValidTime(c.hour, c.minute, c.second);
}

/** Clocks that mean "never set": the Unix and QuickTime epochs. */
function isEpochPlaceholder(c: WallClock): boolean {
  return (
    (c.year === 1970 || c.year === 1904) &&
    c.month === 1 &&
    c.day === 1 &&
    c.hour === 0 &&
    c.minute === 0 &&
    c.second === 0
  );
}

// ExifTool prints dates as "YYYY:MM:DD HH:MM:SS", sometimes with fractional
// seconds and a time zone. Some files use "-" in the date part or a "T".
const METADATA_DATE =
  /^(\d{4})([:-])(\d{2})\2(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * Parses a date ExifTool read from metadata. Anything that isn't a complete,
 * real date and time is refused, so a zeroed or junk date never names a file.
 */
export function parseMetadataDate(raw: unknown): { clock: WallClock; zoned: boolean } | undefined {
  if (typeof raw !== "string" || raw.length > 64) return undefined;
  const match = METADATA_DATE.exec(raw.trim());
  if (match === null) return undefined;
  const [, y, , mo, d, h, mi, s, zone] = match;
  const clock: WallClock = {
    year: Number(y),
    month: Number(mo),
    day: Number(d),
    hour: Number(h),
    minute: Number(mi),
    second: Number(s),
  };
  if (!isValidClock(clock) || isEpochPlaceholder(clock)) return undefined;
  return { clock, zoned: zone !== undefined };
}

/** Is `zone` a time zone this Node.js knows (like America/Los_Angeles)? */
export function isKnownTimeZone(zone: string): boolean {
  if (zone.trim() === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The canonical spelling of a known time zone, like America/Los_Angeles. */
export function canonicalTimeZone(zone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
}

/** Converts a UTC clock to the clock in `zone`, whatever the machine's own zone. */
export function utcToZone(utc: WallClock, zone: string): WallClock {
  const instant = Date.UTC(utc.year, utc.month - 1, utc.day, utc.hour, utc.minute, utc.second);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hourCycle: "h23",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((p) => p.type === type);
    if (found === undefined) throw new Error(`no ${type} in the converted date`);
    return Number(found.value);
  };
  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hour: part("hour"),
    minute: part("minute"),
    second: part("second"),
  };
}

interface FilenamePattern {
  name: string;
  pattern: RegExp;
  /** The name has a date but no time. */
  dateOnly?: true;
  /** The time in the name is UTC, not the local time. */
  utc?: true;
}

// Each pattern matches at the start of the file name. A digit straight after
// the time means the name isn't what the pattern describes.
export const FILENAME_PATTERNS: readonly FilenamePattern[] = [
  // Google Pixel names its files by UTC time, with milliseconds.
  { name: "PXL_YYYYMMDD_HHMMSSmmm", pattern: /^PXL_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\d{3}(?!\d)/i, utc: true },
  { name: "IMG_YYYYMMDD_HHMMSS", pattern: /^(?:IMG|VID)_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?!\d)/i },
  { name: "YYYYMMDD_HHMMSS", pattern: /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})(?!\d)/ },
  { name: "Screenshot_YYYYMMDD-HHMMSS", pattern: /^Screenshot_(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?!\d)/i },
  { name: "IMG-YYYYMMDD-WA", pattern: /^(?:IMG|VID)-(\d{4})(\d{2})(\d{2})-WA\d+(?!\d)/i, dateOnly: true },
];

type FilenameDate = Exclude<DateChoice, { kind: "metadata" } | { kind: "unknown" }>;

/** The date in a file name like PXL_20261125_142233123.jpg, if it has one. */
export function dateFromFilename(fileName: string, zone: string): FilenameDate | undefined {
  for (const { name, pattern, dateOnly, utc } of FILENAME_PATTERNS) {
    const match = pattern.exec(fileName);
    if (match === null) continue;
    const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
    if (year === undefined || month === undefined || day === undefined) continue;
    if (dateOnly === true) {
      if (!isValidDate(year, month, day)) continue;
      return { kind: "filename-date", date: { year, month, day }, pattern: name };
    }
    const clock: WallClock = { year, month, day, hour: hour ?? -1, minute: minute ?? -1, second: second ?? -1 };
    if (!isValidClock(clock)) continue;
    if (utc === true) return { kind: "filename", clock: utcToZone(clock, zone), pattern: name, fromUtc: true };
    return { kind: "filename", clock, pattern: name, fromUtc: false };
  }
  return undefined;
}

/**
 * Picks the date a file was taken, in this order:
 * 1. EXIF DateTimeOriginal, then EXIF CreateDate, as written: the local time
 *    the photo was taken.
 * 2. Apple's QuickTime CreationDate, which carries its own time zone, as
 *    written. Then the QuickTime CreateDate, which is UTC by the spec,
 *    converted to `zone`.
 * 3. A date in the file name (a fallback).
 * 4. Nothing reliable: unknown. The file's modified time is never used.
 */
export function chooseDate(tags: DateTags, fileName: string, zone: string): DateChoice {
  const local: [unknown, MetadataSource][] = [
    [tags.dateTimeOriginal, "EXIF DateTimeOriginal"],
    [tags.createDate, "EXIF CreateDate"],
    [tags.quickTimeCreationDate, "QuickTime CreationDate"],
  ];
  for (const [raw, source] of local) {
    const parsed = parseMetadataDate(raw);
    if (parsed !== undefined) return { kind: "metadata", clock: parsed.clock, source, fromUtc: false };
  }
  const quickTime = parseMetadataDate(tags.quickTimeCreateDate);
  if (quickTime !== undefined) {
    // A QuickTime CreateDate that carries a time zone is already local time.
    const clock = quickTime.zoned ? quickTime.clock : utcToZone(quickTime.clock, zone);
    return { kind: "metadata", clock, source: "QuickTime CreateDate", fromUtc: !quickTime.zoned };
  }
  return dateFromFilename(fileName, zone) ?? { kind: "unknown" };
}
