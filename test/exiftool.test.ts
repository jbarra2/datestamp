// datestamp starts ExifTool only through startExifTool() in src/exiftool.ts.
// ExifTool runs as a separate process: the bundled .exe on Windows, and the
// system's Perl on Linux.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExifTool } from "exiftool-vendored";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { READ_ARGS, readTags, startExifTool } from "../src/exiftool.ts";
import { jpeg, movie, writeMedia } from "./media.ts";
import { sourceFiles } from "./source-files.ts";

// exiftool-vendored's ready-made `exiftool` instance starts ExifTool without
// `-config ""`, so src/ never uses it. The module path "./exiftool.js", which
// files use to reach startExifTool(), isn't the instance.
const READY_MADE_INSTANCE = /\bexiftool\b(?!-vendored|\.js["'])/;
const TEMP_PREFIX = join(tmpdir(), "datestamp-exiftool-");

async function versionOf(exiftool: ExifTool): Promise<string> {
  try {
    return await exiftool.version();
  } finally {
    await exiftool.end();
  }
}

describe("only src/exiftool.ts starts ExifTool", () => {
  it.each([
    `import { exiftool } from "exiftool-vendored";`,
    `const tags = await exiftool.read(file);`,
    `await vendored.exiftool.end();`,
    `const tool = exiftool;`,
    `import { exiftool as tool } from "./exiftool.js";`,
  ])("the check spots %s", (line) => {
    expect(READY_MADE_INSTANCE.test(line)).toBe(true);
  });

  it.each([
    `import { DefaultExiftoolArgs, ExifTool } from "exiftool-vendored";`,
    `const exifTool = startExifTool();`,
    `// a .ExifTool_config file`,
    `import { startExifTool } from "./exiftool.js";`,
  ])("the check lets %s through", (line) => {
    expect(READY_MADE_INSTANCE.test(line)).toBe(false);
  });

  it("is the only file in src/ that uses exiftool-vendored", () => {
    const users = sourceFiles()
      .filter(([, text]) => text.includes("exiftool-vendored"))
      .map(([name]) => name);
    expect(users).toEqual(["exiftool.ts"]);
  });

  it("creates ExifTool in one place only, startExifTool()", () => {
    const creations = sourceFiles().flatMap(([name, text]) =>
      [...text.matchAll(/\bnew\s+ExifTool\b/g)].map(() => name),
    );
    expect(creations).toEqual(["exiftool.ts"]);
  });

  it("finds the ready-made instance nowhere in src/", () => {
    const offenders = sourceFiles()
      .filter(([, text]) => READY_MADE_INSTANCE.test(text))
      .map(([name]) => name);
    expect(offenders).toEqual([]);
  });
});

it("starts ExifTool, reads its version and shuts it down", async () => {
  const version = await versionOf(startExifTool());
  expect(version).toMatch(/^\d+\.\d+/);
  expect(Number.parseFloat(version)).toBeGreaterThanOrEqual(13);
}, 60_000);

// Several processes only help if the next one starts while reads wait, not
// 1.5 seconds later (batch-cluster's own default).
describe("how many ExifTool processes may run", () => {
  it.each([
    [undefined, 1],
    [3, 3],
  ])("startExifTool(%j) allows %d, starting each after 250 ms at most", async (asked, allowed) => {
    const exiftool = asked === undefined ? startExifTool() : startExifTool(asked);
    try {
      expect(exiftool.options.maxProcs).toBe(allowed);
      expect(exiftool.options.minDelayBetweenSpawnMillis).toBe(250);
    } finally {
      await exiftool.end();
    }
  });
});

describe("a planted .ExifTool_config file", () => {
  let folder = "";
  let marker = "";

  beforeEach(async () => {
    folder = await mkdtemp(TEMP_PREFIX);
    marker = join(folder, "config-ran.txt");
    // Perl that leaves a marker file if ExifTool loads it as its config.
    const perlPath = marker.replaceAll("\\", "/");
    await writeFile(
      join(folder, ".ExifTool_config"),
      `open(my $fh, '>', '${perlPath}') or die; print $fh "ran\\n"; close($fh);\n1;\n`,
    );
  });

  afterEach(async () => {
    // Remove only the folder this test made.
    if (folder.startsWith(TEMP_PREFIX)) await rm(folder, { recursive: true, force: true });
  });

  it("in ExifTool's home folder runs with exiftool-vendored's defaults, and never through startExifTool()", async () => {
    const saved = process.env["EXIFTOOL_HOME"];
    process.env["EXIFTOOL_HOME"] = folder;
    try {
      await versionOf(new ExifTool({ maxProcs: 1 }));
      expect(existsSync(marker), "the planted config runs with the defaults").toBe(true);
      await rm(marker);

      await versionOf(startExifTool());
      expect(existsSync(marker), "the planted config runs through startExifTool()").toBe(false);
    } finally {
      if (saved === undefined) delete process.env["EXIFTOOL_HOME"];
      else process.env["EXIFTOOL_HOME"] = saved;
    }
  }, 60_000);

  // On Linux, exiftool-vendored starts ExifTool without HOME, so ExifTool's
  // home folder is the folder datestamp runs from. (On Windows, Node passes
  // HOMEDRIVE and HOMEPATH on, so the home folder is the user's.)
  it.runIf(process.platform !== "win32")(
    "in the folder datestamp runs from runs with the defaults, and never through startExifTool()",
    () => {
      if (inject("distBuilt") !== true) throw new Error("dist/ wasn't built in this run");
      const vendored = import.meta.resolve("exiftool-vendored");
      const built = new URL("../dist/exiftool.js", import.meta.url).href;
      const env = { ...process.env };
      delete env["EXIFTOOL_HOME"];
      const startIn = (how: "defaults" | "datestamp") =>
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `const { ExifTool } = await import(${JSON.stringify(vendored)});
             const { startExifTool } = await import(${JSON.stringify(built)});
             const exiftool = ${JSON.stringify(how)} === "defaults" ? new ExifTool({ maxProcs: 1 }) : startExifTool();
             try { await exiftool.version(); } finally { await exiftool.end(); }`,
          ],
          { cwd: folder, env, timeout: 60_000 },
        );

      startIn("defaults");
      expect(existsSync(marker), "the planted config runs with the defaults").toBe(true);
      rmSync(marker);

      startIn("datestamp");
      expect(existsSync(marker), "the planted config runs through startExifTool()").toBe(false);
    },
    120_000,
  );
});

describe("readTags", () => {
  let exiftool: ExifTool;
  let folder = "";

  beforeAll(() => {
    exiftool = startExifTool();
  });

  afterAll(async () => {
    await exiftool.end();
  });

  beforeEach(async () => {
    folder = await mkdtemp(TEMP_PREFIX);
  });

  afterEach(async () => {
    if (folder.startsWith(TEMP_PREFIX)) await rm(folder, { recursive: true, force: true });
  });

  it("sends ExifTool a fixed list of arguments", () => {
    expect(READ_ARGS).toEqual([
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
    expect(Object.isFrozen(READ_ARGS)).toBe(true);
  });

  // Options that run Perl, read arguments or formats from other files, or
  // write files. ExifTool reads options in any case.
  it("sends none of ExifTool's options that run code, read other files or write", () => {
    const risky = /^-(?:if\d*|p|printformat|@|config|execute\d*|tagsfromfile|srcfile|o|out|w!?\+?|textout|fileorder\d*|userparam|geotag|csv=|json=|php|x|ext\+?|-)$/i;
    for (const arg of READ_ARGS) expect(arg, arg).not.toMatch(risky);
    const apiValues = READ_ARGS.filter((_, i) => READ_ARGS[i - 1] === "-api");
    for (const value of apiValues) expect(value, value).not.toMatch(/^(?:filter|userparam|geolocation)/i);
  });

  it("reads EXIF dates and the MIME type of a JPEG", async () => {
    const file = join(folder, "photo.jpg");
    await writeMedia(exiftool, file, jpeg(), {
      "EXIF:DateTimeOriginal": "2026:11:25 14:22:33",
      "EXIF:CreateDate": "2026:11:25 14:22:34",
    });
    expect(await readTags(exiftool, file)).toEqual({
      dateTimeOriginal: "2026:11:25 14:22:33",
      createDate: "2026:11:25 14:22:34",
      quickTimeCreationDate: undefined,
      quickTimeCreateDate: undefined,
      mimeType: "image/jpeg",
      errors: [],
    });
  });

  it.each([false, true])("reads Apple's and the QuickTime dates of a movie (header at the end: %s)", async (headerAtEnd) => {
    const file = join(folder, "clip.mov");
    await writeMedia(exiftool, file, movie({ created: new Date(Date.UTC(2026, 10, 25, 22, 22, 33)), headerAtEnd }), {
      "Keys:CreationDate": "2026:11:25 14:22:33-08:00",
    });
    expect(await readTags(exiftool, file)).toMatchObject({
      dateTimeOriginal: undefined,
      quickTimeCreationDate: "2026:11:25 14:22:33-08:00",
      quickTimeCreateDate: "2026:11:25 22:22:33",
      mimeType: "video/quicktime",
      errors: [],
    });
  });

  it("reports what the content really is, whatever the name says", async () => {
    const file = join(folder, "fake.jpg");
    await writeFile(file, "just some text");
    expect(await readTags(exiftool, file)).toMatchObject({ mimeType: "text/plain", errors: [] });
  });

  it("reports ExifTool's error for a file it can't read", async () => {
    const file = join(folder, "empty.jpg");
    await writeFile(file, "");
    expect((await readTags(exiftool, file)).errors).toEqual(["File is empty"]);
  });

  it("rejects for a file that doesn't exist", async () => {
    await expect(readTags(exiftool, join(folder, "missing.jpg"))).rejects.toThrow(/not found/i);
  });

  it("refuses a relative path, which ExifTool could read as an option", async () => {
    await expect(readTags(exiftool, "-p.jpg")).rejects.toThrow(/absolute path/);
  });

  it.each(["-if 1.jpg", "-@.jpg", "photo with spaces.jpg", "fotografía 写真.jpg", "$(whoami).jpg"])(
    "reads a file named %j as a file",
    async (name) => {
      const file = join(folder, name);
      await writeMedia(exiftool, file, jpeg(), { "EXIF:DateTimeOriginal": "2026:11:25 14:22:33" });
      expect(await readTags(exiftool, file)).toMatchObject({ dateTimeOriginal: "2026:11:25 14:22:33", errors: [] });
    },
  );

  it("refuses an answer that names another file", async () => {
    const file = join(folder, "asked.jpg");
    const answering = (sourceFile: unknown): ExifTool =>
      ({ readRaw: async () => ({ SourceFile: sourceFile, "File:MIMEType": "image/jpeg", errors: [] }) }) as unknown as ExifTool;
    await expect(readTags(answering(join(folder, "other.jpg")), file)).rejects.toThrow(/answered for another file/);
    await expect(readTags(answering(undefined), file)).rejects.toThrow(/answered for another file/);
    // ExifTool writes the path back with forward slashes.
    await expect(readTags(answering(file.replaceAll("\\", "/")), file)).resolves.toMatchObject({ mimeType: "image/jpeg" });
  });

  // ExifTool ends each answer with {ready}. A tag holding that text must not
  // make the next file's answer someone else's.
  it("keeps each file's own answer when a tag holds ExifTool's end marker", async () => {
    const names = ["a.jpg", "b.jpg", "c.jpg"];
    const dates = ["{ready}", "2026:11:25 14:22:33", "2026:12:01 09:00:00"];
    for (const [i, name] of names.entries()) {
      await writeFile(join(folder, name), jpeg(i));
      await exiftool.write(join(folder, name), {}, { writeArgs: [`-EXIF:DateTimeOriginal#=${dates[i]}`, "-overwrite_original"] });
    }
    const results = await Promise.all(names.map((name) => readTags(exiftool, join(folder, name)).catch((e: unknown) => e)));
    expect(results[0]).toBeInstanceOf(Error);
    expect(results[1]).toMatchObject({ dateTimeOriginal: "2026:11:25 14:22:33" });
    expect(results[2]).toMatchObject({ dateTimeOriginal: "2026:12:01 09:00:00" });
  });
});
