// The date order, the metadata and filename parsers, and the UTC conversion.
// Every case runs under several machine time zones and must give the same
// answer under each: names never depend on the machine's own zone.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  canonicalTimeZone,
  chooseDate,
  dateFromFilename,
  isKnownTimeZone,
  parseMetadataDate,
  utcToZone,
  type WallClock,
} from "../src/dates.ts";

const LA = "America/Los_Angeles";

function clock(year: number, month: number, day: number, hour: number, minute: number, second: number): WallClock {
  return { year, month, day, hour, minute, second };
}

// The machine zones each case runs under, and the local hour at midnight UTC
// on 2026-01-01 in each, to prove the switch took effect.
const MACHINE_ZONES: [string, number][] = [
  ["UTC", 0],
  ["America/Los_Angeles", 16],
  ["Asia/Kolkata", 5],
  ["Pacific/Kiritimati", 14],
];

describe.each(MACHINE_ZONES)("with the machine in %s", (machineZone, localHour) => {
  const saved = process.env["TZ"];
  beforeAll(() => {
    process.env["TZ"] = machineZone;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env["TZ"];
    else process.env["TZ"] = saved;
  });

  it("really is in that zone", () => {
    expect(new Date(Date.UTC(2026, 0, 1)).getHours()).toBe(localHour);
  });

  describe("parseMetadataDate", () => {
    it.each([
      ["2026:11:25 14:22:33", clock(2026, 11, 25, 14, 22, 33), undefined],
      ["2026:11:25 14:22:33.123", clock(2026, 11, 25, 14, 22, 33), undefined],
      ["2026:11:25 14:22:33-08:00", clock(2026, 11, 25, 14, 22, 33), -480],
      ["2026:11:25 14:22:33+0530", clock(2026, 11, 25, 14, 22, 33), 330],
      ["2026:11:25 14:22:33Z", clock(2026, 11, 25, 14, 22, 33), "Z"],
      ["2026-11-25 14:22:33", clock(2026, 11, 25, 14, 22, 33), undefined],
      ["2026-11-25T14:22:33", clock(2026, 11, 25, 14, 22, 33), undefined],
      ["  2026:11:25 14:22:33  ", clock(2026, 11, 25, 14, 22, 33), undefined],
      ["2024:02:29 23:59:59", clock(2024, 2, 29, 23, 59, 59), undefined],
      ["1900:01:01 00:00:01", clock(1900, 1, 1, 0, 0, 1), undefined],
    ])("reads %j", (raw, expected, zone) => {
      expect(parseMetadataDate(raw)).toEqual({ clock: expected, zone });
    });

    it.each([
      "0000:00:00 00:00:00",
      "    :  :     :  :  ",
      "",
      "2026:11:25",
      "2026:11:25 14:22",
      "2026:13:01 00:00:00",
      "2026:00:10 00:00:00",
      "2026:02:29 12:00:00",
      "2026:04:31 12:00:00",
      "2026:11:00 12:00:00",
      "2026:11:25 24:00:00",
      "2026:11:25 14:60:00",
      "2026:11:25 14:22:60",
      "1899:12:31 23:59:59",
      "1970:01:01 00:00:00",
      "1904:01:01 00:00:00",
      "2026:11-25 14:22:33",
      "2026:11:25 14:22:33 junk",
      "x2026:11:25 14:22:33",
      "20261:11:25 14:22:33",
      "2026:11:25 14:22:33.",
      "2026:11:25 14:22:33+8",
      "2026:11:25 14:22:33+15:00",
      "2026:11:25 14:22:33+08:60",
      "2026:11:25 14:22:33-14:30",
      `2026:11:25 14:22:33${" ".repeat(60)}`,
      "２０２６:11:25 14:22:33",
    ])("refuses %j", (raw) => {
      expect(parseMetadataDate(raw)).toBeUndefined();
    });

    it.each([20261125, null, undefined, {}, ["2026:11:25 14:22:33"], true])("refuses the non-string %j", (raw) => {
      expect(parseMetadataDate(raw)).toBeUndefined();
    });
  });

  describe("utcToZone", () => {
    it.each([
      ["winter, UTC-8", clock(2026, 11, 25, 22, 22, 33), LA, clock(2026, 11, 25, 14, 22, 33)],
      ["summer, UTC-7", clock(2026, 7, 4, 19, 0, 0), LA, clock(2026, 7, 4, 12, 0, 0)],
      ["back across midnight and the year", clock(2027, 1, 1, 5, 0, 0), LA, clock(2026, 12, 31, 21, 0, 0)],
      ["back across a month end", clock(2026, 3, 1, 3, 0, 0), LA, clock(2026, 2, 28, 19, 0, 0)],
      ["the hour before DST starts", clock(2026, 3, 8, 9, 59, 59), LA, clock(2026, 3, 8, 1, 59, 59)],
      ["the moment DST starts", clock(2026, 3, 8, 10, 0, 0), LA, clock(2026, 3, 8, 3, 0, 0)],
      ["forward across midnight", clock(2026, 11, 25, 20, 0, 0), "Asia/Tokyo", clock(2026, 11, 26, 5, 0, 0)],
      ["half-hour zone", clock(2026, 11, 25, 0, 0, 0), "Asia/Kolkata", clock(2026, 11, 25, 5, 30, 0)],
      ["UTC itself", clock(2026, 11, 25, 22, 22, 33), "UTC", clock(2026, 11, 25, 22, 22, 33)],
      ["to exactly local midnight", clock(2026, 11, 26, 8, 0, 0), LA, clock(2026, 11, 26, 0, 0, 0)],
    ])("%s", (_label, utc, zone, expected) => {
      expect(utcToZone(utc, zone)).toEqual(expected);
    });
  });

  describe("dateFromFilename", () => {
    it.each([
      ["PXL_20261125_222233123.jpg", clock(2026, 11, 25, 14, 22, 33), "PXL_YYYYMMDD_HHMMSSmmm", true],
      ["PXL_20261125_222233123.MP.jpg", clock(2026, 11, 25, 14, 22, 33), "PXL_YYYYMMDD_HHMMSSmmm", true],
      ["PXL_20270101_050000000.mp4", clock(2026, 12, 31, 21, 0, 0), "PXL_YYYYMMDD_HHMMSSmmm", true],
      ["IMG_20261125_142233.jpg", clock(2026, 11, 25, 14, 22, 33), "IMG_YYYYMMDD_HHMMSS", false],
      ["img_20261125_142233_1.jpg", clock(2026, 11, 25, 14, 22, 33), "IMG_YYYYMMDD_HHMMSS", false],
      ["VID_20261125_142233.mp4", clock(2026, 11, 25, 14, 22, 33), "IMG_YYYYMMDD_HHMMSS", false],
      ["20261125_142233.jpg", clock(2026, 11, 25, 14, 22, 33), "YYYYMMDD_HHMMSS", false],
      ["20261125_142233(0).jpg", clock(2026, 11, 25, 14, 22, 33), "YYYYMMDD_HHMMSS", false],
      ["Screenshot_20261125-142233.png", clock(2026, 11, 25, 14, 22, 33), "Screenshot_YYYYMMDD-HHMMSS", false],
      ["Screenshot_20261125-142233_Chrome.jpg", clock(2026, 11, 25, 14, 22, 33), "Screenshot_YYYYMMDD-HHMMSS", false],
    ])("reads %s", (name, expected, pattern, fromUtc) => {
      expect(dateFromFilename(name, LA)).toEqual({ kind: "filename", clock: expected, pattern, fromUtc });
    });

    it.each([
      ["IMG-20261125-WA0001.jpg", "IMG-YYYYMMDD-WA"],
      ["VID-20261125-WA0042.mp4", "IMG-YYYYMMDD-WA"],
    ])("reads the date only from %s", (name, pattern) => {
      expect(dateFromFilename(name, LA)).toEqual({
        kind: "filename-date",
        date: { year: 2026, month: 11, day: 25 },
        pattern,
      });
    });

    it.each([
      "IMG_1234.JPG",
      "DSC01234.JPG",
      "photo.jpg",
      "notes 20261125_142233.jpg",
      "20261325_142233.jpg",
      "20261125_246000.jpg",
      "IMG_20260230_120000.jpg",
      "IMG_20261125_1422331.jpg",
      "IMG_2026112_142233.jpg",
      "PXL_20261125_14223312.jpg",
      "PXL_20261125_1422331234.jpg",
      "PXL_20261125_142233.jpg",
      "Screenshot_20261125_142233.png",
      "IMG-20261125-WA.jpg",
      "IMG-20261131-WA0001.jpg",
      "IMG-18991231-WA0001.jpg",
      "120261125_142233.jpg",
    ])("finds no date in %s", (name) => {
      expect(dateFromFilename(name, LA)).toBeUndefined();
    });
  });

  describe("chooseDate", () => {
    const DTO = "2026:01:01 10:00:00";
    const CREATE = "2026:02:02 11:00:00";
    const KEYS = "2026:03:03 12:00:00-08:00";
    const QT_UTC = "2026:11:25 22:22:33";
    const NAMED = "IMG_20260505_050505.jpg";

    it("takes EXIF DateTimeOriginal first", () => {
      expect(
        chooseDate({ dateTimeOriginal: DTO, createDate: CREATE, quickTimeCreationDate: KEYS, quickTimeCreateDate: QT_UTC }, NAMED, LA),
      ).toEqual({ kind: "metadata", clock: clock(2026, 1, 1, 10, 0, 0), source: "EXIF DateTimeOriginal", fromUtc: false });
    });

    it("takes EXIF CreateDate when DateTimeOriginal is missing or junk", () => {
      const expected = { kind: "metadata", clock: clock(2026, 2, 2, 11, 0, 0), source: "EXIF CreateDate", fromUtc: false };
      expect(chooseDate({ createDate: CREATE, quickTimeCreationDate: KEYS }, NAMED, LA)).toEqual(expected);
      expect(chooseDate({ dateTimeOriginal: "0000:00:00 00:00:00", createDate: CREATE }, NAMED, LA)).toEqual(expected);
    });

    it("takes Apple's QuickTime CreationDate as written, keeping its local time", () => {
      expect(chooseDate({ quickTimeCreationDate: KEYS, quickTimeCreateDate: QT_UTC }, NAMED, LA)).toEqual({
        kind: "metadata",
        clock: clock(2026, 3, 3, 12, 0, 0),
        source: "QuickTime CreationDate",
        fromUtc: false,
      });
    });

    it("converts a UTC QuickTime CreateDate to the --tz zone", () => {
      expect(chooseDate({ quickTimeCreateDate: QT_UTC }, NAMED, LA)).toEqual({
        kind: "metadata",
        clock: clock(2026, 11, 25, 14, 22, 33),
        source: "QuickTime CreateDate",
        fromUtc: true,
      });
      expect(chooseDate({ quickTimeCreateDate: QT_UTC }, NAMED, "Asia/Tokyo")).toMatchObject({
        clock: clock(2026, 11, 26, 7, 22, 33),
      });
    });

    // ExifTool prints a CR3's CreateDate in the computer's own zone, with its
    // offset. The offset fixes the moment; --tz decides the name.
    it("converts a QuickTime CreateDate that carries an offset from that moment to the --tz zone", () => {
      expect(chooseDate({ quickTimeCreateDate: "2026:11:25 14:22:33-08:00" }, NAMED, "Asia/Tokyo")).toEqual({
        kind: "metadata",
        clock: clock(2026, 11, 26, 7, 22, 33),
        source: "QuickTime CreateDate",
        fromUtc: true,
      });
      expect(chooseDate({ quickTimeCreateDate: "2026:11:26 07:22:33+09:00" }, NAMED, LA)).toMatchObject({
        clock: clock(2026, 11, 25, 14, 22, 33),
      });
      expect(chooseDate({ quickTimeCreateDate: "2026:11:25 22:22:33Z" }, NAMED, LA)).toMatchObject({
        clock: clock(2026, 11, 25, 14, 22, 33),
        fromUtc: true,
      });
    });

    it("converts Apple's CreationDate when it is marked UTC (Z), but keeps a real offset as written", () => {
      expect(chooseDate({ quickTimeCreationDate: "2026:11:25 22:22:33Z" }, NAMED, LA)).toEqual({
        kind: "metadata",
        clock: clock(2026, 11, 25, 14, 22, 33),
        source: "QuickTime CreationDate",
        fromUtc: true,
      });
      expect(chooseDate({ quickTimeCreationDate: "2026:11:25 22:22:33+00:00" }, NAMED, LA)).toEqual({
        kind: "metadata",
        clock: clock(2026, 11, 25, 22, 22, 33),
        source: "QuickTime CreationDate",
        fromUtc: false,
      });
    });

    it("keeps an EXIF date as written, whatever zone it carries", () => {
      expect(chooseDate({ dateTimeOriginal: "2026:11:25 22:22:33Z" }, NAMED, LA)).toMatchObject({
        clock: clock(2026, 11, 25, 22, 22, 33),
        fromUtc: false,
      });
    });

    it("falls back to the file name, and records it", () => {
      expect(chooseDate({ dateTimeOriginal: "junk", quickTimeCreateDate: "0000:00:00 00:00:00" }, NAMED, LA)).toEqual({
        kind: "filename",
        clock: clock(2026, 5, 5, 5, 5, 5),
        pattern: "IMG_YYYYMMDD_HHMMSS",
        fromUtc: false,
      });
    });

    it("gives up with no metadata and no date in the name", () => {
      expect(chooseDate({}, "IMG_1234.JPG", LA)).toEqual({ kind: "unknown" });
      expect(chooseDate({ dateTimeOriginal: 0, createDate: null }, "photo.jpg", LA)).toEqual({ kind: "unknown" });
    });
  });

  describe("time zone names", () => {
    it.each(["America/Los_Angeles", "UTC", "Asia/Kolkata", "Europe/London"])("knows %s", (zone) => {
      expect(isKnownTimeZone(zone)).toBe(true);
    });

    it.each(["Mars/Phobos", "", "   ", "America/Los Angeles", "local"])("refuses %j", (zone) => {
      expect(isKnownTimeZone(zone)).toBe(false);
    });

    it("spells a zone the canonical way", () => {
      expect(canonicalTimeZone("america/los_angeles")).toBe("America/Los_Angeles");
    });
  });
});
