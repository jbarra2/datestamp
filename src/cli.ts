#!/usr/bin/env node
// The datestamp command. The command line itself is built in program.ts.
import { createProgram } from "./program.js";

await createProgram().parseAsync();
