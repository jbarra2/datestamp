// Safety rule 6: a library that is the source or inside it, or the reverse,
// is refused before anything is done.
import { spawnSync } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkPaths, PathRefusal, pathNesting } from "../src/paths.ts";
import { makeTempDir, removeTempDir } from "./temp.ts";

const WINDOWS = process.platform === "win32";

let root = "";
let source = "";

beforeEach(async () => {
  root = await makeTempDir();
  source = join(root, "export");
  await mkdir(source);
});

afterEach(async () => {
  await removeTempDir(root);
});

/** A folder link: a junction on Windows (no admin rights needed), a symlink elsewhere. */
async function folderLink(target: string, at: string): Promise<void> {
  await symlink(target, at, "junction");
}

async function refusal(sourceArg: string, libraryArg: string, cwd?: string): Promise<string> {
  const error: unknown = await checkPaths(sourceArg, libraryArg, cwd).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PathRefusal);
  return (error as PathRefusal).message;
}

describe("pathNesting, the paths as given", () => {
  const base = join(sep === "\\" ? "C:\\" : "/", "photos", "export");
  it.each([
    [base, base, "same"],
    [join(base, "library"), base, "inside"],
    [join(base, "a", "b"), base, "inside"],
    [join(base, ".."), base, undefined],
    [`${base}-library`, base, undefined],
    [join(base, "..", "..library"), base, undefined],
    [base, join(base, "library"), undefined],
  ])("%s in %s is %s", (inner, outer, expected) => {
    expect(pathNesting(inner, outer)).toBe(expected);
  });

  it.runIf(WINDOWS)("ignores case on Windows", () => {
    expect(pathNesting(join(base.toUpperCase(), "lib"), base)).toBe("inside");
    expect(pathNesting(base.toUpperCase(), base)).toBe("same");
  });

  // An SD card on one drive and the library on another.
  it.runIf(WINDOWS)("never nests folders on different drives", () => {
    expect(pathNesting("D:\\photos\\library", "C:\\photos\\export")).toBeUndefined();
    expect(pathNesting("C:\\photos\\export", "D:\\photos\\library")).toBeUndefined();
    expect(pathNesting("D:\\", "C:\\")).toBeUndefined();
  });
});

describe("accepted", () => {
  it("a library beside the source that doesn't exist yet", async () => {
    const library = join(root, "library");
    expect(await checkPaths(source, library)).toEqual({ source, library, libraryExists: false });
  });

  it("an existing library beside the source", async () => {
    const library = join(root, "library");
    await mkdir(library);
    expect(await checkPaths(source, library)).toEqual({ source, library, libraryExists: true });
  });

  it("a library whose name starts with the source's name", async () => {
    const library = `${source}-library`;
    expect((await checkPaths(source, library)).library).toBe(library);
  });

  it("relative paths, resolved against the folder datestamp runs from", async () => {
    expect(await checkPaths("export", "lib", root)).toEqual({
      source,
      library: join(root, "lib"),
      libraryExists: false,
    });
    expect(await checkPaths(join("export", "..", "export"), join(".", "lib"), root)).toMatchObject({ source });
  });

  it("a source given through a folder link", async () => {
    await folderLink(source, join(root, "link"));
    const result = await checkPaths(join(root, "link"), join(root, "library"));
    expect(result.source).toBe(join(root, "link"));
  });

  it.runIf(!WINDOWS)("folders whose names differ only in case, on a case-sensitive disk", async () => {
    await mkdir(join(root, "EXPORT"));
    expect((await checkPaths(source, join(root, "EXPORT", "lib"))).libraryExists).toBe(false);
  });
});

describe("refused", () => {
  it("a source that doesn't exist", async () => {
    expect(await refusal(join(root, "missing"), join(root, "library"))).toMatch(/source folder doesn't exist/);
  });

  it("a source that is a file", async () => {
    await writeFile(join(root, "file.jpg"), "x");
    expect(await refusal(join(root, "file.jpg"), join(root, "library"))).toMatch(/source isn't a folder/);
  });

  it("a library that is a file", async () => {
    await writeFile(join(root, "library"), "x");
    expect(await refusal(source, join(root, "library"))).toMatch(/library isn't a folder/);
  });

  it("a library under a file", async () => {
    await writeFile(join(root, "file"), "x");
    expect(await refusal(source, join(root, "file", "library"))).toMatch(/library isn't a folder/);
  });

  it("a source under a file", async () => {
    await writeFile(join(root, "file.jpg"), "x");
    expect(await refusal(join(root, "file.jpg", "sub"), join(root, "library"))).toMatch(/source folder doesn't exist/);
  });

  it("an empty library path", async () => {
    expect(await refusal(source, "")).toMatch(/no library folder/i);
  });

  it("an empty source path", async () => {
    expect(await refusal("", join(root, "library"))).toMatch(/no source folder/i);
  });

  describe("the same folder", () => {
    it("named the same way", async () => {
      expect(await refusal(source, source)).toMatch(/source and the library are the same folder/);
    });

    it("with a trailing separator", async () => {
      expect(await refusal(source, source + sep)).toMatch(/same folder/);
    });

    it("through .. and a relative path", async () => {
      expect(await refusal(source, join("export", "..", "export"), root)).toMatch(/same folder/);
    });

    it.runIf(WINDOWS)("in a different case, on Windows", async () => {
      expect(await refusal(source, source.toUpperCase())).toMatch(/same folder/);
    });
  });

  describe("a library inside the source", () => {
    it("that exists", async () => {
      await mkdir(join(source, "library"));
      expect(await refusal(source, join(source, "library"))).toMatch(/library is inside the source/);
    });

    it("that doesn't exist yet, several folders down", async () => {
      expect(await refusal(source, join(source, "a", "b", "library"))).toMatch(/library is inside the source/);
    });

    it.runIf(WINDOWS)("in a different case, on Windows", async () => {
      expect(await refusal(source, join(source.toUpperCase(), "library"))).toMatch(/inside the source/);
    });

    // Only the paths as given show this: the link leads out of the source,
    // so the real folders aren't nested.
    it("named through a folder link inside the source", async () => {
      const outside = join(root, "outside");
      await mkdir(outside);
      await folderLink(outside, join(source, "link"));
      expect(await refusal(source, join(source, "link", "library"))).toMatch(/inside the source/);
    });

    // Only the real folders show this: the paths as given aren't nested.
    it("reached through a folder link outside the source", async () => {
      await folderLink(source, join(root, "link"));
      expect(await refusal(source, join(root, "link", "library"))).toMatch(/library is inside the source/);
    });

    it("reached through a link to the source itself", async () => {
      await folderLink(source, join(root, "link"));
      expect(await refusal(source, join(root, "link"))).toMatch(/same folder/);
    });
  });

  describe("a source inside the library", () => {
    it("named directly", async () => {
      const library = join(root, "library");
      const inner = join(library, "2026", "export");
      await mkdir(inner, { recursive: true });
      expect(await refusal(inner, library)).toMatch(/source is inside the library/);
    });

    // Only the real folders show this.
    it("reached through a folder link", async () => {
      const library = join(root, "library");
      await mkdir(join(library, "incoming"), { recursive: true });
      await folderLink(join(library, "incoming"), join(root, "link"));
      expect(await refusal(join(root, "link"), library)).toMatch(/source is inside the library/);
    });

    // Only the paths as given show this.
    it("named through a folder link inside the library", async () => {
      const library = join(root, "library");
      await mkdir(library);
      await folderLink(source, join(library, "link"));
      expect(await refusal(join(library, "link"), library)).toMatch(/source is inside the library/);
    });
  });

  // An 8.3 short name (like EXPORT~1) names the same folder as its long name.
  it.runIf(WINDOWS)("a library named by the source's short name, on Windows", async (context) => {
    const long = join(root, "a long folder name");
    await mkdir(long);
    // cmd reads its own quotes, so the command goes to it as written.
    const short = spawnSync("cmd.exe", ["/d", "/s", "/c", `"for %I in ("${long}") do @echo %~sI"`], {
      encoding: "utf8",
      windowsVerbatimArguments: true,
    }).stdout.trim();
    if (short.toLowerCase() === long.toLowerCase()) context.skip(); // 8.3 names are off on this disk
    expect(await refusal(long, join(short, "library"))).toMatch(/library is inside the source/);
  });
});
