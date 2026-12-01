// The last line of defence: an error nothing else caught ends the run with
// one line on stderr, escaped like everything else datestamp prints (it can
// hold text from ExifTool or a file name), and exit code 1.
import { printable } from "./text.js";

/** The line printed for an error nothing else caught. */
export function crashMessage(error: unknown): string {
  return `datestamp: ${printable(error instanceof Error ? error.message : String(error))}\n`;
}

/** Ends the process this way for any uncaught exception or unhandled rejection. */
export function installCrashHandlers(): void {
  const crash = (error: unknown): void => {
    process.stderr.write(crashMessage(error));
    process.exit(1);
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
}
