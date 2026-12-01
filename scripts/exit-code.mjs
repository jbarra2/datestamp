/**
 * The exit code npm test gets from a Vitest run. Only a clean exit passes: a
 * failure, or Vitest killed by a signal (status null), becomes 1.
 */
export function exitCodeFor(status) {
  return status === 0 ? 0 : 1;
}
