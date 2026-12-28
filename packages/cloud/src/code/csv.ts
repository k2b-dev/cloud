export type CsvCell = string | number | boolean | null | undefined;
export type CsvFormat = { columns: readonly string[]; delimiter?: string; bom?: boolean };

/**
 * The one CSV format of generated files. Core uses it for rows that arrive at once, and the Code SDK carries a copy of
 * it for rows that arrive one by one, so it uses nothing from outside its own body.
 */
export function csvWriter({ columns, delimiter = ";", bom }: CsvFormat, localeDecimal: string) {
  const cell = (value: CsvCell) => {
    let text = value === null || value === undefined ? "" : String(value);
    // Comma-separated files use dot decimals.
    if (typeof value === "number") text = text.replace(".", delimiter === "," ? "." : localeDecimal);
    if (/^[\s\uFEFF]*[=+\-@\t\r]/u.test(text) && typeof value !== "number") text = `'${text}`;
    return /["\r\n]/.test(text) || text.includes(delimiter) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  function line(cells: readonly CsvCell[]) {
    return `${cells.map(cell).join(delimiter)}\r\n`;
  }
  return {
    header: `${bom === false ? "" : "\uFEFF"}${line(columns)}`,
    row: (row: Readonly<Record<string, CsvCell>>) => line(columns.map((name) => (Object.hasOwn(row, name) ? row[name] : null))),
  };
}
