// Where a file goes in the library, and the suffixes that keep names apart.
import { extname } from "node:path";
import type { DateChoice } from "./dates.js";

export const UNKNOWN_DATE_FOLDER = "unknown-date";

/** A place in the library: folder names under the library, and the file name. */
export interface Target {
  folder: string[];
  name: string;
}

const WINDOWS = process.platform === "win32";

/**
 * Refuses an original file name that could leave its folder. A name from a
 * folder listing never does this; the check makes sure of it.
 */
function plainName(name: string): string {
  const bad =
    name === "" ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\0") ||
    (WINDOWS && (name.includes("\\") || name.includes(":")));
  if (bad) throw new Error(`not a plain file name: ${JSON.stringify(name)}`);
  return name;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

/**
 * The library folder and name for a file taken at `choice`:
 * - YYYY/MM/YYYY-MM-DD_HHMMSS.ext, with the extension in lower case;
 * - YYYY/MM/YYYY-MM-DD_<original name> when only the date is known;
 * - unknown-date/<original name> when nothing reliable is.
 */
export function targetFor(choice: DateChoice, originalName: string): Target {
  const name = plainName(originalName);
  switch (choice.kind) {
    case "metadata":
    case "filename": {
      const c = choice.clock;
      const day = `${pad(c.year, 4)}-${pad(c.month, 2)}-${pad(c.day, 2)}`;
      const time = `${pad(c.hour, 2)}${pad(c.minute, 2)}${pad(c.second, 2)}`;
      return { folder: [pad(c.year, 4), pad(c.month, 2)], name: `${day}_${time}${extname(name).toLowerCase()}` };
    }
    case "filename-date": {
      const d = choice.date;
      return {
        folder: [pad(d.year, 4), pad(d.month, 2)],
        name: `${pad(d.year, 4)}-${pad(d.month, 2)}-${pad(d.day, 2)}_${name}`,
      };
    }
    case "unknown":
      return { folder: [UNKNOWN_DATE_FOLDER], name };
  }
}

/** `name` with `_n` before its extension. 0 means no suffix. */
export function withSuffix(name: string, n: number): string {
  if (n === 0) return name;
  const extension = extname(name);
  return `${name.slice(0, name.length - extension.length)}_${n}${extension}`;
}

/**
 * The names taken in each library folder. Names compare without case, so
 * Windows and Linux give a file the same name: IMG.JPG and img.jpg in one
 * folder become IMG.JPG and img_1.jpg on both.
 */
export class NameBook {
  readonly #taken = new Map<string, Set<string>>();

  #folder(folder: readonly string[]): Set<string> {
    const key = folder.join("/").toLowerCase();
    let names = this.#taken.get(key);
    if (names === undefined) {
      names = new Set();
      this.#taken.set(key, names);
    }
    return names;
  }

  isTaken(folder: readonly string[], name: string): boolean {
    return this.#folder(folder).has(name.toLowerCase());
  }

  take(folder: readonly string[], name: string): void {
    this.#folder(folder).add(name.toLowerCase());
  }

  /** Takes the first free name of `name`, `name_1`, `name_2` … and returns it. */
  claim(folder: readonly string[], name: string): string {
    for (let n = 0; ; n++) {
      const candidate = withSuffix(name, n);
      if (!this.isTaken(folder, candidate)) {
        this.take(folder, candidate);
        return candidate;
      }
    }
  }
}
