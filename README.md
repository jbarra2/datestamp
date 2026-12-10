# datestamp

A command-line tool for Windows and Linux that files photos and videos into a library sorted by the date each one was taken, as `YYYY/MM/YYYY-MM-DD_HHMMSS.ext`. Copies are bit-for-bit identical to the originals, sources are never changed, and nothing is written to the library until you pass `--apply`.

**Status:** in development. `datestamp import` works, as a dry run and with `--apply`, and can write a manifest. A JSON summary and CI come next.

## Requirements

Node.js 24 or newer.

## Use

```
datestamp import <source> <library>              # dry run: prints the plan and the summary
datestamp import <source> <library> --apply      # does the copy
datestamp import <source> <library> --tz Europe/London
datestamp import <source> <library> --manifest plan.csv   # also records every file's action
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
- **Odd files in a real export:** a file that isn't really a photo (a text file named `.jpg`) and an empty file are errors and aren't copied. Camera dates of all zeros are treated as no date.

The summary counts the files copied, duplicates skipped, dates taken from file names, unknown dates and errors, and lists the unknown dates and errors. The exit code is `0` when every file was handled and `1` when anything failed.

### The manifest

`--manifest <file>` also writes a CSV file with a row for each photo and video, in a dry run or with `--apply`, so a plan can be reviewed in a spreadsheet before anything is copied. The columns are:

| Column | What it holds |
| --- | --- |
| `action` | `copy` (dry run), `copied`, `duplicate`, `error` or `skipped` |
| `source_path` | the file in the source, as an absolute path |
| `size`, `modified`, `sha256` | the file's size in bytes, its modified time and its SHA-256 when it was read |
| `library_path` | where the copy goes or went; for a duplicate, the copy it matches |
| `date_from` | where its date came from, as in the plan |
| `imported` | when `--apply` put the copy in place |
| `note` | why a file is a duplicate, an error or skipped |

- Times are ISO 8601 in UTC, such as `2026-11-25T22:22:33.000Z`.
- The file is UTF-8 with a byte-order mark, every cell in double quotes, and rows end with CRLF, so a spreadsheet opens it with accents and odd names intact.
- The manifest is written so a spreadsheet doesn't run a cell as a formula. Wherever one could start (`=`, `+`, `-` or `@` at the start of a cell, or a `"` or one of those right after a `;` or a line break, where a spreadsheet set to split columns at `;` starts a new cell), a `'` goes first. A name like `a;=b.jpg` appears as `a;'=b.jpg` in the manifest, so the manifest's paths are for reading, not for a script to act on. The file itself keeps its name.
- A manifest name that starts with `-` is refused, since `--manifest --apply` would otherwise write a file named `--apply`. Write `./-name.csv` for a file really named that way.
- Error and skipped rows leave `size`, `modified`, `sha256`, `library_path`, `date_from` and `imported` empty. The `note` says what went wrong.
- The manifest must be a new file: an existing one is never overwritten. It can't be inside the source or the library, or where a library yet to be made would go. All of this is checked before anything else is done.
- It is written once the run ends. A run that stops on an error before then, or a write that fails, leaves it empty.
- A modified time too far from today for a date to hold (past the year 275760) is left empty.

## Build and test

```
npm ci
npm run verify          # typecheck, build, then every test
node dist/cli.js --help
```

The rules for working on it, including the safety rules every change keeps, are in [CLAUDE.md](CLAUDE.md). The plans and changes so far are in [LOG.md](LOG.md).
