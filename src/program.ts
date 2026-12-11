import { readFileSync } from "node:fs";
import { Command } from "commander";
import { runImport } from "./import.js";
import { progressFor } from "./progress.js";

/** The version string in a parsed package.json, refusing anything else. */
export function versionFrom(pkg: unknown): string {
  if (typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string") {
    return pkg.version;
  }
  throw new Error("package.json has no version");
}

/** The version in package.json, which sits one folder above both src/ and dist/. */
function packageVersion(): string {
  return versionFrom(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")));
}

const HINT = "Run datestamp --help for usage.";

/**
 * Builds the datestamp command line. Unknown options and unexpected arguments
 * are refused before anything runs, with exit code 1.
 */
export function createProgram(): Command {
  const program = new Command("datestamp")
    .description("Files photos and videos into a library sorted by the date each one was taken.")
    .version(packageVersion())
    .allowExcessArguments(false)
    .showHelpAfterError(HINT)
    .action(() => {
      // No command given: show the usage, as an error.
      program.help({ error: true });
    });

  program
    .command("import")
    .description(
      "Plan how the photos and videos in <source> are filed into <library>, by the date each was taken. " +
        "Nothing is written unless --apply is given.",
    )
    .argument("<source>", "the folder to import from; it is never changed")
    .argument("<library>", "the library folder, laid out as YYYY/MM/YYYY-MM-DD_HHMMSS.ext")
    .option("--apply", "copy the files (without it, a dry run that writes nothing to the library)")
    .option("--tz <zone>", "the time zone for dates stored in UTC (most videos, Pixel file names)", "America/Los_Angeles")
    .option(
      "--manifest <file>",
      "also write what happens to each file to <file>, as CSV; it must be a new file, outside the source and the library",
    )
    .option("--json", "print the result as one JSON document, for scripts, instead of the report")
    .allowExcessArguments(false)
    .showHelpAfterError(HINT)
    .action(async (source: string, library: string, options: { apply?: boolean; tz: string; manifest?: string; json?: boolean }) => {
      process.exitCode = await runImport(
        source,
        library,
        { apply: options.apply === true, zone: options.tz, manifest: options.manifest, json: options.json === true },
        {
          out: (text) => process.stdout.write(text),
          err: (text) => process.stderr.write(text),
          progress: progressFor(process.stderr),
        },
      );
    });

  return program;
}
