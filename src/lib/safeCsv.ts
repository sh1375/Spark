// Quote each value before joining records. Quoting also preserves literal CR/LF,
// commas and double quotes. Spreadsheet formulas need a separate text guard.
function needsTextPrefix(value: string): boolean {
  return /^[\u0000\t\r\n]/.test(value) || /^[\s\u0000]*['=+@\-＝＋－＠]/u.test(value);
}

export function encodeCsvCell(value: unknown): string {
  const text = String(value ?? '');
  // Preserve genuine finite numeric cells; apply the text guard to every other serialized value.
  const numeric = typeof value === 'number' && Number.isFinite(value);
  const guarded = !numeric && needsTextPrefix(text) ? "'" + text : text;
  return '"' + guarded.replace(/"/g, '""') + '"';
}

export function encodeCsvRows(rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  return rows.map(row => row.map(encodeCsvCell).join(',')).join('\r\n');
}

// The prefix is not stored as part of a contact when Spark reimports an export.
// Literal initial apostrophes are guarded on export as well, so they round-trip.
export function decodeCsvTextCell(value: string): string {
  return value.startsWith("'") && needsTextPrefix(value.slice(1)) ? value.slice(1) : value;
}

export function parseCsvRows(
  csv: string,
  limits?: { maxRows: number; maxColumns: number; maxCells: number },
): string[][] {
  const text = csv.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  let closedQuote = false;
  let cells = 0;
  const finishField = () => {
    if (limits && (row.length >= limits.maxColumns || cells >= limits.maxCells)) {
      throw new Error('CSV_RESOURCE_LIMIT');
    }
    cells += 1;
    row.push(value);
    value = '';
    closedQuote = false;
  };
  const finishRow = () => {
    if (limits && rows.length >= limits.maxRows) throw new Error('CSV_RESOURCE_LIMIT');
    finishField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          value += '"';
          i += 1;
        } else {
          quoted = false;
          closedQuote = true;
        }
      } else {
        value += ch;
      }
    } else if (ch === ',') {
      finishField();
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      finishRow();
    } else if (closedQuote) {
      // Permit padding after a quoted field, but do not silently shift columns.
      if (ch !== ' ' && ch !== '\t') throw new Error('INVALID_CSV_FIELD');
    } else if (ch === '"' && value === '') {
      quoted = true;
    } else {
      value += ch;
    }
  }
  if (quoted) throw new Error('UNTERMINATED_CSV_FIELD');
  if (row.length || value.length || closedQuote) finishRow();
  return rows;
}
