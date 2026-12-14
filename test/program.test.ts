import { describe, expect, it } from "vitest";
import { versionFrom } from "../src/program.ts";

describe("versionFrom", () => {
  it("reads the version from a package.json", () => {
    expect(versionFrom({ name: "datestamp", version: "1.2.3" })).toBe("1.2.3");
  });

  it.each([{}, { version: 1 }, null, "1.2.3"])("refuses %j", (pkg) => {
    expect(() => versionFrom(pkg)).toThrow("package.json has no version");
  });
});
