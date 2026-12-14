// A strict reader for the manifest's CSV, for tests: a byte-order mark, then
// rows ended by CRLF, every cell in double quotes with quotes doubled. Anything
// else throws, so a test can't pass on a file a spreadsheet would read wrong.

const BOM = "\u{feff}";

export function readCsv(text: string): string[][] {
  if (!text.startsWith(BOM)) throw new Error("the CSV doesn't start with a byte-order mark");
  const rows: string[][] = [];
  let row: string[] = [];
  let i = BOM.length;
  while (i < text.length) {
    if (text[i] !== '"') throw new Error(`a cell that isn't quoted at ${i}: ${JSON.stringify(text.slice(i, i + 20))}`);
    let cell = "";
    i++;
    for (;;) {
      const quote = text.indexOf('"', i);
      if (quote === -1) throw new Error("a quote that never ends");
      cell += text.slice(i, quote);
      if (text[quote + 1] === '"') {
        cell += '"';
        i = quote + 2;
        continue;
      }
      i = quote + 1;
      break;
    }
    row.push(cell);
    if (text[i] === ",") {
      i++;
      continue;
    }
    if (text.startsWith("\r\n", i)) {
      rows.push(row);
      row = [];
      i += 2;
      continue;
    }
    throw new Error(`expected a comma or CRLF at ${i}: ${JSON.stringify(text.slice(i, i + 20))}`);
  }
  if (row.length > 0) throw new Error("the last row has no CRLF");
  return rows;
}

/** The rows as objects keyed by the header row, checking every row has as many cells. */
export function readManifest(text: string): Record<string, string>[] {
  const [header, ...rows] = readCsv(text);
  if (header === undefined) throw new Error("the CSV has no header row");
  return rows.map((row, n) => {
    if (row.length !== header.length) throw new Error(`row ${n + 1} has ${row.length} cells, the header ${header.length}`);
    return Object.fromEntries(header.map((name, k) => [name, row[k] ?? ""]));
  });
}
