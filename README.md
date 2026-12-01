# datestamp

A command-line tool for Windows and Linux that files photos and videos into a library sorted by the date each one was taken, as `YYYY/MM/YYYY-MM-DD_HHMMSS.ext`. Copies are bit-for-bit identical to the originals, sources are never changed, and nothing is written until you pass `--apply`.

**Status:** in development. `datestamp import` works, as a dry run and with `--apply`. A manifest file, a JSON summary and CI come next.

## Requirements

Node.js 24 or newer.

## Use

```
datestamp import <source> <library>              # dry run: prints the plan and the summary
datestamp import <source> <library> --apply      # does the copy
datestamp import <source> <library> --tz Europe/London
```

For each photo and video in `<source>` and its subfolders, the plan prints where it goes and how its date was found:

```
copy       DCIM\Camera\IMG_1234.JPG -> 2026\11\2026-11-25_142233.jpg (EXIF DateTimeOriginal)
copy       DCIM\Camera\VID_0001.mp4 -> 2026\11\2026-11-25_180000.mp4 (QuickTime CreateDate, UTC to America/Los_Angeles)
copy       WhatsApp\IMG-20261124-WA0007.jpg -> 2026\11\2026-11-24_IMG-20261124-WA0007.jpg (file name, date only)
duplicate  backup\IMG_1234.JPG (same as DCIM\Camera\IMG_1234.JPG in this import)
copy       random.jpg -> unknown-date\random.jpg (no date found)
```

- **The date** comes from the photo's EXIF date, then the video's QuickTime date, then a date in the file name (`PXL_…`, `IMG_…`, `VID_…`, `Screenshot_…`, WhatsApp's `IMG-…-WA…`). A file with none of these goes to `unknown-date/` under its own name. The file's modified time is never used.
- **Video dates stored in UTC** are converted with `--tz` (default `America/Los_Angeles`), never the computer's own time zone, so every computer names a video the same way.
- **Duplicates** (same SHA-256) are skipped, whether they are already in the library under any name or appear twice in the source. Of identical files in the source, the one whose name gives the best date is filed.
- **Two different files from the same second** get `_1`, `_2` and so on. A library file is never overwritten.
- **Left alone:** other file types (such as `.aae` and `.avi`), hidden files and folders (such as `.thumbnails` and `._IMG_0001.JPG`), the system's folders and trash folders (such as `$RECYCLE.BIN` and `.Trash-1000`, so deleted photos are neither imported nor counted as already in the library), and links, which are never followed.
- **Refused:** a library that is the source folder, or inside it, or the other way around.

The summary counts the files copied, duplicates skipped, dates taken from file names, unknown dates and errors, and lists the unknown dates and errors. The exit code is `0` when every file was handled and `1` when anything failed.

## Build and test

```
npm ci
npm run verify          # typecheck, build, then every test
node dist/cli.js --help
```

The rules for working on it, including the safety rules every change keeps, are in [CLAUDE.md](CLAUDE.md). The plans and changes so far are in [LOG.md](LOG.md).
