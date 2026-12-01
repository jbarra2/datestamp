# datestamp

A command-line tool for Windows and Linux that files photos and videos into a library sorted by the date each one was taken, as `YYYY/MM/YYYY-MM-DD_HHMMSS.ext`. Copies are bit-for-bit identical to the originals, sources are never changed, and nothing is written until you pass `--apply`.

**Status:** in development. The project builds and its tests run, and the `import` command comes next.

## Requirements

Node.js 24 or newer.

## Build and test

```
npm ci
npm run verify          # typecheck, build, then every test
node dist/cli.js --help
```

The rules for working on it, including the safety rules every change keeps, are in [CLAUDE.md](CLAUDE.md). The plans and changes so far are in [LOG.md](LOG.md).
