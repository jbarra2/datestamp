// datestamp starts ExifTool only through startExifTool() in src/exiftool.ts.
// ExifTool runs as a separate process: the bundled .exe on Windows, and the
// system's Perl on Linux.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExifTool } from "exiftool-vendored";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { startExifTool } from "../src/exiftool.ts";
import { sourceFiles } from "./source-files.ts";

// exiftool-vendored's ready-made `exiftool` instance starts ExifTool without
// `-config ""`, so src/ never uses it.
const READY_MADE_INSTANCE = /\bexiftool\b(?!-vendored)/;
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
  ])("the check spots %s", (line) => {
    expect(READY_MADE_INSTANCE.test(line)).toBe(true);
  });

  it.each([
    `import { DefaultExiftoolArgs, ExifTool } from "exiftool-vendored";`,
    `const exifTool = startExifTool();`,
    `// a .ExifTool_config file`,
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
