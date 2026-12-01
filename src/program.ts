import { readFileSync } from "node:fs";
import { Command } from "commander";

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

/**
 * Builds the datestamp command line. Unknown options and unexpected arguments
 * are refused before anything runs, with exit code 1.
 */
export function createProgram(): Command {
  const program = new Command("datestamp")
    .description("Files photos and videos into a library sorted by the date each one was taken.")
    .version(packageVersion())
    .allowExcessArguments(false)
    .showHelpAfterError("Run datestamp --help for usage.")
    .action(() => {
      // No command given: show the usage, as an error.
      program.help({ error: true });
    });
  return program;
}
