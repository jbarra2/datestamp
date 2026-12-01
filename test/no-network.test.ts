// Safety rule 7: the tool never uses the network. Nothing in src/ may import a
// network module, start another program, load a module by a name built at run
// time, or mention a network API.
import { describe, expect, it } from "vitest";
import { sourceFiles } from "./source-files.ts";

const NETWORK_USE: RegExp[] = [
  // A module for the network, for starting programs or processes, or for
  // loading code another way, named in quotes or backticks. Internal modules
  // such as _http_client count too.
  /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'`](?:node:)?_?(?:http|https|http2|net|tls|dgram|dns|inspector|undici|child_process|cluster|worker_threads|vm|module)(?:_\w+)?(?:\/[^"'`]*)?["'`]/,
  // import() of anything but a plain string: a module name built at run time.
  /\bimport\s*\((?!\s*["'][^"'`$]*["']\s*[,)])/,
  // Network APIs, and ways to load a module or code without an import.
  /\b(?:fetch|WebSocket|EventSource|createRequire|getBuiltinModule|eval)\b/,
  /\bnew\s+Function\b/,
  // Process calls that replace the program or reach native code.
  /\bprocess\.(?:execve|binding|_linkedBinding|dlopen)\b/,
];

function usesNetwork(text: string): boolean {
  return NETWORK_USE.some((pattern) => pattern.test(text));
}

describe("no network", () => {
  it.each([
    `import https from "node:https";`,
    `import { request } from 'http';`,
    `import http2 from "node:http2";`,
    `const net = await import("node:net");`,
    "const net = await import(`node:net`);",
    `export { connect } from "node:tls";`,
    `import "node:dgram";`,
    `const dns = require("dns/promises");`,
    `import inspector from "node:inspector";`,
    `import { Agent } from "undici";`,
    `const client = require("node:_http_client");`,
    `import { spawn } from "node:child_process";`,
    `import cluster from "node:cluster";`,
    `import { Worker } from "node:worker_threads";`,
    `import vm from "node:vm";`,
    `import Module from "node:module";`,
    `process.execve(process.execPath);`,
    `process._linkedBinding("tcp_wrap");`,
    `process.dlopen(module, file);`,
    `const res = await fetch(url);`,
    `const send = globalThis.fetch;`,
    `const ws = new WebSocket(url);`,
    `const events = new EventSource(url);`,
    `createRequire(import.meta.url)("node:net");`,
    `process.getBuiltinModule("node:net");`,
    `await import(["node", "net"].join(":"));`,
    "await import(`node:${name}`);",
    `await import(name);`,
    `eval(code);`,
    `new Function("return 1");`,
    `process.binding("tcp_wrap");`,
  ])("the check spots %s", (line) => {
    expect(usesNetwork(line)).toBe(true);
  });

  it.each([
    `import { readFile } from "node:fs/promises";`,
    `import { Command } from "commander";`,
    `import { notes } from "https-notes";`,
    `const { local } = await import("./local.js");`,
    `import { helper } from "./module.js";`,
    `const here = new URL(".", import.meta.url);`,
    `prefetch(url);`,
    `retrieval(url);`,
  ])("the check lets %s through", (line) => {
    expect(usesNetwork(line)).toBe(false);
  });

  it("finds no network use anywhere in src/", () => {
    const offenders = sourceFiles()
      .filter(([, text]) => usesNetwork(text))
      .map(([name]) => name);
    expect(offenders).toEqual([]);
  });
});
