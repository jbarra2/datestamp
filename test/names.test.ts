// Library names, collision suffixes, which files count as photos and videos,
// and how file names are made safe to print.
import { describe, expect, it } from "vitest";
import type { DateChoice } from "../src/dates.ts";
import { isHiddenName, isMediaMime, isMediaName, otherKind } from "../src/media.ts";
import { NameBook, targetFor, withSuffix } from "../src/names.ts";
import { printable } from "../src/text.ts";

const clock = { year: 2026, month: 3, day: 7, hour: 4, minute: 5, second: 6 };

describe("targetFor", () => {
  it.each<[DateChoice, string, string[], string]>([
    [{ kind: "metadata", clock, source: "EXIF DateTimeOriginal", fromUtc: false }, "IMG_1234.JPG", ["2026", "03"], "2026-03-07_040506.jpg"],
    [{ kind: "metadata", clock, source: "QuickTime CreateDate", fromUtc: true }, "clip.MOV", ["2026", "03"], "2026-03-07_040506.mov"],
    [{ kind: "filename", clock, pattern: "IMG_YYYYMMDD_HHMMSS", fromUtc: false }, "IMG_20260307_040506.Jpeg", ["2026", "03"], "2026-03-07_040506.jpeg"],
    [
      { kind: "filename-date", date: { year: 2026, month: 3, day: 7 }, pattern: "IMG-YYYYMMDD-WA" },
      "IMG-20260307-WA0001.JPG",
      ["2026", "03"],
      "2026-03-07_IMG-20260307-WA0001.JPG",
    ],
    [{ kind: "unknown" }, "Some Photo.JPG", ["unknown-date"], "Some Photo.JPG"],
  ])("files %j as %j", (choice, original, folder, name) => {
    expect(targetFor(choice, original)).toEqual({ folder, name });
  });

  it("pads the year to four digits and the rest to two", () => {
    const early = { year: 1905, month: 1, day: 2, hour: 0, minute: 0, second: 9 };
    expect(targetFor({ kind: "metadata", clock: early, source: "EXIF CreateDate", fromUtc: false }, "a.jpg")).toEqual({
      folder: ["1905", "01"],
      name: "1905-01-02_000009.jpg",
    });
  });

  it.each(["", ".", "..", "../photo.jpg", "a/b.jpg", "a\0b.jpg"])("refuses the original name %j", (original) => {
    expect(() => targetFor({ kind: "unknown" }, original)).toThrow(/not a plain file name/);
  });

  // On Windows these leave the folder, or write to a hidden stream of another file.
  it.runIf(process.platform === "win32").each(["a\\b.jpg", "..\\photo.jpg", "C:photo.jpg", "photo.jpg:stream"])(
    "refuses the original name %j on Windows",
    (original) => {
      expect(() => targetFor({ kind: "unknown" }, original)).toThrow(/not a plain file name/);
    },
  );

  // On Linux they are ordinary names.
  it.runIf(process.platform !== "win32").each(["a\\b.jpg", "C:photo.jpg"])("keeps the name %j on Linux", (original) => {
    expect(targetFor({ kind: "unknown" }, original)).toEqual({ folder: ["unknown-date"], name: original });
  });

  it("refuses a name for a date-only file the same way", () => {
    const choice: DateChoice = { kind: "filename-date", date: { year: 2026, month: 3, day: 7 }, pattern: "IMG-YYYYMMDD-WA" };
    expect(() => targetFor(choice, "../IMG-20260307-WA0001.jpg")).toThrow(/not a plain file name/);
  });
});

describe("withSuffix", () => {
  it.each([
    ["2026-03-07_040506.jpg", 0, "2026-03-07_040506.jpg"],
    ["2026-03-07_040506.jpg", 1, "2026-03-07_040506_1.jpg"],
    ["2026-03-07_040506.jpg", 12, "2026-03-07_040506_12.jpg"],
    ["2026-03-07_IMG-20260307-WA0001.jpg", 2, "2026-03-07_IMG-20260307-WA0001_2.jpg"],
    ["holiday.final.JPG", 1, "holiday.final_1.JPG"],
    ["no-extension", 3, "no-extension_3"],
  ])("%s with suffix %i is %s", (name, n, expected) => {
    expect(withSuffix(name, n)).toBe(expected);
  });
});

describe("NameBook", () => {
  it("hands out the name, then _1, _2 …, ignoring case", () => {
    const book = new NameBook();
    book.take(["2026", "03"], "2026-03-07_040506.JPG");
    expect(book.claim(["2026", "03"], "2026-03-07_040506.jpg")).toBe("2026-03-07_040506_1.jpg");
    expect(book.claim(["2026", "03"], "2026-03-07_040506.jpg")).toBe("2026-03-07_040506_2.jpg");
    expect(book.isTaken(["2026", "03"], "2026-03-07_040506_2.JPG")).toBe(true);
  });

  it("keeps folders apart, and folder names ignore case", () => {
    const book = new NameBook();
    book.take(["Unknown-Date"], "a.jpg");
    expect(book.isTaken(["unknown-date"], "A.JPG")).toBe(true);
    expect(book.isTaken(["2026", "03"], "a.jpg")).toBe(false);
    expect(book.claim(["2026", "03"], "a.jpg")).toBe("a.jpg");
  });

  it("refuses a name that is taken in the folder but free elsewhere only in that folder", () => {
    const book = new NameBook();
    expect(book.claim(["unknown-date"], "IMG.JPG")).toBe("IMG.JPG");
    expect(book.claim(["unknown-date"], "img.jpg")).toBe("img_1.jpg");
  });
});

describe("photos and videos", () => {
  it.each([
    "a.jpg", "a.JPG", "a.jpeg", "a.heic", "a.HEIF", "a.png", "a.gif", "a.webp", "a.tif", "a.tiff", "a.avif",
    "a.dng", "a.cr2", "a.cr3", "a.nef", "a.arw", "a.orf", "a.rw2", "a.raf", "a.srw", "a.pef",
    "a.mp4", "a.MOV", "a.m4v", "a.3gp", "a.3g2",
  ])("imports %s", (name) => {
    expect(isMediaName(name)).toBe(true);
  });

  it.each(["a.aae", "a.xmp", "a.txt", "a.avi", "a.mkv", "a.mts", "a.wmv", "jpg", "a.jpg.txt", "a", "Thumbs.db"])(
    "leaves %s alone",
    (name) => {
      expect(isMediaName(name)).toBe(false);
    },
  );

  it.each([".thumbnails", ".trashed-1700000000-IMG_1.jpg", "._IMG_0001.JPG", ".DS_Store"])("%s is hidden", (name) => {
    expect(isHiddenName(name)).toBe(true);
  });

  it.each(["IMG_0001.JPG", "a.b.jpg", "-dash.jpg"])("%s isn't hidden", (name) => {
    expect(isHiddenName(name)).toBe(false);
  });

  it("names the kind of other files by extension", () => {
    expect(otherKind("Edits.AAE")).toBe(".aae");
    expect(otherKind("README")).toBe("(no extension)");
  });

  it.each(["image/jpeg", "image/heic", "image/x-adobe-dng", "video/quicktime", "video/mp4"])("%s is a photo or video", (mime) => {
    expect(isMediaMime(mime)).toBe(true);
  });

  it.each(["text/plain", "application/pdf", "", undefined, 42, "imagejpeg", "x-image/jpeg"])("%j isn't", (mime) => {
    expect(isMediaMime(mime)).toBe(false);
  });
});

describe("printable", () => {
  it("leaves ordinary names alone, including spaces, accents and backslashes", () => {
    expect(printable("C:\\Photos\\Café 2026\\IMG 1.jpg")).toBe("C:\\Photos\\Café 2026\\IMG 1.jpg");
    expect(printable("写真.jpg")).toBe("写真.jpg");
  });

  it.each([
    ["\u001b[2Jcleared.jpg", "\\u{1b}[2Jcleared.jpg"],
    ["bell\u0007.jpg", "bell\\u{7}.jpg"],
    ["line\nbreak.jpg", "line\\u{a}break.jpg"],
    ["cr\rreturn.jpg", "cr\\u{d}return.jpg"],
    ["tab\t.jpg", "tab\\u{9}.jpg"],
    ["del\u007f.jpg", "del\\u{7f}.jpg"],
    ["c1\u009b31m.jpg", "c1\\u{9b}31m.jpg"],
    ["gpj.\u202eevil.exe", "gpj.\\u{202e}evil.exe"],
    ["isolate\u2066.jpg", "isolate\\u{2066}.jpg"],
    ["mark\u200f.jpg", "mark\\u{200f}.jpg"],
    ["sep\u2028.jpg", "sep\\u{2028}.jpg"],
    ["bom\ufeff.jpg", "bom\\u{feff}.jpg"],
    ["lone\ud800.jpg", "lone\\u{d800}.jpg"],
    ["lone\udc00.jpg", "lone\\u{dc00}.jpg"],
    ["arabic\u{61c}mark.jpg", "arabic\\u{61c}mark.jpg"],
    ["zero\u{200b}width.jpg", "zero\\u{200b}width.jpg"],
    ["word\u{2060}joiner.jpg", "word\\u{2060}joiner.jpg"],
    ["invisible\u{2064}plus.jpg", "invisible\\u{2064}plus.jpg"],
  ])("escapes the control characters in %j", (raw, expected) => {
    expect(printable(raw)).toBe(expected);
  });

  it("keeps a proper surrogate pair, and the joiner inside an emoji", () => {
    expect(printable("smile😀.jpg")).toBe("smile😀.jpg");
    expect(printable("family\u{1f468}\u{200d}\u{1f469}.jpg")).toBe("family\u{1f468}\u{200d}\u{1f469}.jpg");
  });
});
