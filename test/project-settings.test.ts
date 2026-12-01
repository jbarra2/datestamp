// The project's install, build and packaging rules. Changing any of them should
// be a decision, so each one is pinned here, value for value.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import vitestConfig from "../vitest.config.ts";

interface PackageJson {
  private?: boolean;
  type?: string;
  bin?: Record<string, string>;
  engines?: Record<string, string>;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface LockEntry {
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  inBundle?: boolean;
  hasInstallScript?: boolean;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface Lockfile {
  lockfileVersion?: number;
  packages?: Record<string, LockEntry>;
}

function readText(file: string): string {
  return readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
}

/** Reads .npmrc as npm does for simple key=value lines, refusing anything else. */
function parseNpmrc(text: string): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) throw new Error(`.npmrc has a line without "=": ${line}`);
    const key = line.slice(0, eq).trim();
    if (Object.hasOwn(settings, key)) throw new Error(`.npmrc sets ${key} twice`);
    settings[key] = line.slice(eq + 1).trim();
  }
  return settings;
}

/** An exact release version such as 1.2.3: no range, tag, pre-release or other source. */
function isExactVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(version);
}

/**
 * Why a lockfile entry isn't its own package's tarball from the npm registry
 * with a sha512 checksum, or null when it is.
 */
function registryProblem(path: string, entry: LockEntry): string | null {
  if (entry.link === true) return "is a link to a folder";
  const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
  const file = name.slice(name.lastIndexOf("/") + 1);
  const expected = `https://registry.npmjs.org/${name}/-/${file}-${entry.version ?? "?"}.tgz`;
  if (entry.resolved !== expected) return `resolves to ${entry.resolved ?? "nothing"}, not ${expected}`;
  if (!/^sha512-[A-Za-z0-9+/]+=*$/.test(entry.integrity ?? "")) return "has no sha512 checksum";
  return null;
}

/** The npm that runs with this Node: the one that started the tests, or the one beside node. */
function npmRoot(): string {
  const execPath = process.env["npm_execpath"];
  const candidates = [
    execPath === undefined ? undefined : dirname(dirname(execPath)),
    join(dirname(process.execPath), "node_modules", "npm"),
    join(dirname(process.execPath), "..", "lib", "node_modules", "npm"),
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && existsSync(join(candidate, NPM_DEFINITIONS))) return candidate;
  }
  throw new Error("can't find the npm that runs with this Node");
}

const NPM_DEFINITIONS = join("node_modules", "@npmcli", "config", "lib", "definitions", "index.js");

const pkgJson: unknown = JSON.parse(readText("package.json"));
const pkg = pkgJson as PackageJson;
const lockJson: unknown = JSON.parse(readText("package-lock.json"));
const lock = lockJson as Lockfile;

describe(".npmrc", () => {
  const settings = parseNpmrc(readText(".npmrc"));

  it("sets exactly the reviewed install rules", () => {
    expect(settings).toEqual({
      "min-release-age": "14",
      "ignore-scripts": "true",
      "allow-git": "none",
      "allow-remote": "none",
      "allow-file": "none",
      "allow-directory": "none",
      "engine-strict": "true",
      "save-exact": "true",
    });
  });

  it("skips package versions published less than 14 days ago", () => {
    expect(Number(settings["min-release-age"])).toBeGreaterThanOrEqual(14);
  });

  it("refuses a line it can't read, and a setting given twice", () => {
    expect(() => parseNpmrc("ignore-scripts")).toThrow(/without "="/);
    expect(() => parseNpmrc("ignore-scripts=true\nignore-scripts=false")).toThrow(/twice/);
  });

  // An npm too old to know a setting ignores it with only a warning.
  it("uses only settings the npm that runs with this Node knows", () => {
    const require = createRequire(import.meta.url);
    const { definitions } = require(join(npmRoot(), NPM_DEFINITIONS)) as {
      definitions: Record<string, unknown>;
    };
    const unknown = Object.keys(settings).filter((key) => !Object.hasOwn(definitions, key));
    expect(unknown).toEqual([]);
  });
});

describe("package.json", () => {
  it("has exactly the reviewed fields", () => {
    expect(Object.keys(pkgJson as object).sort()).toEqual([
      "bin",
      "dependencies",
      "description",
      "devDependencies",
      "engines",
      "name",
      "private",
      "scripts",
      "type",
      "version",
    ]);
  });

  it("is private, so npm never publishes it", () => {
    expect(pkg.private).toBe(true);
  });

  it("supports Node 24 and newer", () => {
    expect(pkg.engines).toEqual({ node: ">=24" });
  });

  it("is an ES module with one command, datestamp", () => {
    expect(pkg.type).toBe("module");
    expect(pkg.bin).toEqual({ datestamp: "dist/cli.js" });
  });

  it("has exactly the reviewed scripts, and no install or publish scripts", () => {
    expect(pkg.scripts).toEqual({
      build: "tsc -p tsconfig.build.json",
      typecheck: "tsc -p tsconfig.json",
      test: "node scripts/vitest.mjs run",
      verify: "npm run typecheck && npm test",
    });
  });

  it("has only the approved dependencies", () => {
    expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual(["commander", "exiftool-vendored"]);
    expect(Object.keys(pkg.devDependencies ?? {}).sort()).toEqual([
      "@types/node",
      "typescript",
      "vitest",
    ]);
  });

  it("pins every dependency to an exact version", () => {
    const versions = { ...pkg.dependencies, ...pkg.devDependencies };
    const loose = Object.entries(versions).filter(([, v]) => !isExactVersion(v));
    expect(loose).toEqual([]);
  });

  it("counts 15.1.0 as exact", () => {
    expect(isExactVersion("15.1.0")).toBe(true);
  });

  it.each(["^1.2.3", "~1.2.3", "1.2.3 || 2", ">=1.2.3", "1.2.x", "1.2.3-beta.1", "latest", "github:a/b", ""])(
    "doesn't count %j as exact",
    (version) => {
      expect(isExactVersion(version)).toBe(false);
    },
  );

  it("takes Node's types from the oldest supported line, Node 24", () => {
    expect(pkg.devDependencies?.["@types/node"]).toMatch(/^24\./);
  });
});

describe("package-lock.json", () => {
  const packages = Object.entries(lock.packages ?? {}).filter(([path]) => path !== "");

  it("is a version 3 lockfile in step with package.json", () => {
    expect(Object.keys(lockJson as object).sort()).toEqual([
      "lockfileVersion",
      "name",
      "packages",
      "requires",
      "version",
    ]);
    expect(lock.lockfileVersion).toBe(3);
    const root = lock.packages?.[""];
    expect(Object.keys(root ?? {}).sort()).toEqual([
      "bin",
      "dependencies",
      "devDependencies",
      "engines",
      "name",
      "version",
    ]);
    expect(root?.dependencies).toEqual(pkg.dependencies);
    expect(root?.devDependencies).toEqual(pkg.devDependencies);
  });

  it("takes every package from its own npm registry tarball, with a sha512 checksum", () => {
    expect(packages.length).toBeGreaterThan(0);
    const bad = packages
      .filter(([, entry]) => !entry.inBundle)
      .map(([path, entry]) => [path, registryProblem(path, entry)])
      .filter(([, problem]) => problem !== null);
    expect(bad).toEqual([]);
  });

  const SHA512 = "sha512-cgnQ88TRrWcC7pVq46RzJVRMktu3W2RcbnoidnfBsl1bmDCBwJS/udcIZpKoCrbAYYaCqsz1yZCVIgbIaU3ddQ==";
  const good: LockEntry = {
    version: "15.1.0",
    resolved: "https://registry.npmjs.org/commander/-/commander-15.1.0.tgz",
    integrity: SHA512,
  };

  it("accepts a registry tarball, scoped or not, at any depth", () => {
    expect(registryProblem("node_modules/commander", good)).toBeNull();
    expect(
      registryProblem("node_modules/vite/node_modules/@types/node", {
        version: "24.19.2",
        resolved: "https://registry.npmjs.org/@types/node/-/node-24.19.2.tgz",
        integrity: SHA512,
      }),
    ).toBeNull();
  });

  it.each<[string, LockEntry]>([
    ["from git", { ...good, resolved: "git+ssh://git@github.com/tj/commander.js.git#0123abc" }],
    ["a tarball file", { ...good, resolved: "file:commander-15.1.0.tgz" }],
    ["another host", { ...good, resolved: "https://example.com/commander-15.1.0.tgz" }],
    ["a look-alike host", { ...good, resolved: "https://registry.npmjs.org.evil/commander/-/commander-15.1.0.tgz" }],
    ["plain http", { ...good, resolved: "http://registry.npmjs.org/commander/-/commander-15.1.0.tgz" }],
    ["another package's tarball", { ...good, resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz" }],
    ["another version's tarball", { ...good, resolved: "https://registry.npmjs.org/commander/-/commander-15.0.0.tgz" }],
    ["a link", { ...good, link: true }],
    ["no checksum", { version: "15.1.0", resolved: "https://registry.npmjs.org/commander/-/commander-15.1.0.tgz" }],
    ["a sha1 checksum", { ...good, integrity: "sha1-cgnQ88TRrWcC7pVq46RzJVRMktu=" }],
  ])("refuses an entry with %s", (_, entry) => {
    expect(registryProblem("node_modules/commander", entry)).not.toBeNull();
  });

  it("lists every package with an install script (none of them run)", () => {
    // fsevents is Vite's macOS-only file watcher, an optional dependency that is
    // never installed on Windows or Linux. ignore-scripts keeps its script from
    // running anywhere. A new entry here needs the same look before it's added.
    const withScripts = packages.filter(([, entry]) => entry.hasInstallScript).map(([path]) => path);
    expect(withScripts).toEqual(["node_modules/fsevents"]);
  });
});

describe("TypeScript settings", () => {
  it("type-checks src/ and test/ with the strict options", () => {
    expect(JSON.parse(readText("tsconfig.json"))).toEqual({
      compilerOptions: {
        target: "es2024",
        lib: ["es2024"],
        module: "nodenext",
        moduleResolution: "nodenext",
        types: ["node"],
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        noImplicitOverride: true,
        noImplicitReturns: true,
        noFallthroughCasesInSwitch: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        noPropertyAccessFromIndexSignature: true,
        verbatimModuleSyntax: true,
        isolatedModules: true,
        erasableSyntaxOnly: true,
        forceConsistentCasingInFileNames: true,
        allowImportingTsExtensions: true,
        skipLibCheck: true,
        noEmit: true,
        newLine: "lf",
      },
      include: ["src", "test", "vitest.config.ts"],
    });
  });

  it("builds only src/ into dist/, and writes nothing when the source has type errors", () => {
    expect(JSON.parse(readText("tsconfig.build.json"))).toEqual({
      extends: "./tsconfig.json",
      compilerOptions: {
        noEmit: false,
        noEmitOnError: true,
        allowImportingTsExtensions: false,
        rootDir: "src",
        outDir: "dist",
      },
      include: ["src"],
    });
  });
});

describe("vitest config", () => {
  // Pinned whole: an added line such as an exclude could silently drop a test.
  it("runs every test under test/, builds dist/ first, and keeps the watcher out of samples/", () => {
    expect(vitestConfig).toEqual({
      server: {
        watch: {
          ignored: ["**/samples/**"],
        },
      },
      test: {
        dir: "test",
        include: ["**/*.test.ts"],
        globalSetup: ["test/global-setup.ts"],
        environment: "node",
        testTimeout: 30_000,
      },
    });
  });
});
