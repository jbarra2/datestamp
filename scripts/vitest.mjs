// Starts Vitest from the project folder, spelled with an upper-case drive letter
// on Windows. Terminals such as cmd and Git Bash can start in c:\... (lower
// case). Vitest 5.1 then loads itself from c:\... while each test file imports
// it as C:\..., so Node loads two copies and every test file fails with
// "Cannot read properties of undefined (reading 'config')".
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { exitCodeFor } from "./exit-code.mjs";

const here = fileURLToPath(new URL("..", import.meta.url));
const root = here.replace(/^[a-z]:/, (drive) => drive.toUpperCase());
const vitest = join(root, "node_modules", "vitest", "vitest.mjs");

const run = spawnSync(process.execPath, [vitest, ...process.argv.slice(2)], {
  cwd: root,
  stdio: "inherit",
});
if (run.error) throw run.error;
process.exit(exitCodeFor(run.status));
