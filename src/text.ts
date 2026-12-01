// File names and ExifTool messages come from the files being imported, so
// they are escaped before they reach the terminal.

// C0 and C1 control characters, DEL, the bidirectional marks, embeddings,
// overrides and isolates, the line and paragraph separators, the byte order
// mark, and surrogates without a partner. With the u flag a surrogate range
// matches only a lone surrogate, since a proper pair is one code point.
const UNSAFE =
  /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{200e}\u{200f}\u{202a}-\u{202e}\u{2066}-\u{2069}\u{2028}\u{2029}\u{feff}\u{d800}-\u{dfff}]/gu;

const BACKSLASH = String.fromCharCode(92);

/**
 * `text` with every character that could move the cursor, change the
 * terminal, or reorder what is shown written as \u{hex}.
 */
export function printable(text: string): string {
  return text.replace(UNSAFE, (ch) => `${BACKSLASH}u{${(ch.codePointAt(0) ?? 0).toString(16)}}`);
}
