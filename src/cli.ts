#!/usr/bin/env node
// The datestamp command. The command line itself is built in program.ts.
import { installCrashHandlers } from "./crash.js";
import { createProgram } from "./program.js";

installCrashHandlers();
await createProgram().parseAsync();
