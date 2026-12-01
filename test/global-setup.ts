// Builds dist/ from scratch once before any test runs, however Vitest was
// started, so the command tests always run the current src/. They check
// distBuilt to know the build happened in this run.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    distBuilt: boolean;
  }
}

export default function setup(project: TestProject): void {
  // A test that starts a second Vitest run sets this, so that run doesn't
  // rebuild dist/ while this run's command tests use it.
  if (process.env["DATESTAMP_TEST_NO_BUILD"] === "1") return;
  const root = fileURLToPath(new URL("..", import.meta.url));
  // tsc never removes old output, so start from an empty dist/.
  rmSync(join(root, "dist"), { recursive: true, force: true });
  const tsc = fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url));
  const build = spawnSync(process.execPath, [tsc, "-p", "tsconfig.build.json"], {
    cwd: root,
    encoding: "utf8",
  });
  if (build.error) throw build.error;
  if (build.status !== 0) throw new Error(`The build failed:\n${build.stdout}${build.stderr}`);
  project.provide("distBuilt", true);
}
