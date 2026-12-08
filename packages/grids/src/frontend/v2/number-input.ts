/**
 * What a person typed into a number field, as the scaled integer Grids stores (bauplan "Exact numbers", rule d): one
 * function for the record view, the list editor and a CSV import. Money's locale parser is strict, so the text is
 * normalised first; then it is read exactly at the field's places, never rounded.
 */

/** Why a typed number was refused; the screen words it. */
export type NumberRefusal = "long" | "form" | "places" | "range";
export type NumberInput = { ok: true; value: number } | { ok: false; reason: NumberRefusal };

/** Longest input read at all (bauplan rule a: the typed text before parsing). */
export const NUMBER_INPUT_MAX = 40;

const BIDI = /[‎‏؜⁦-⁩]/g;
const MINUS = /[−‒–﹣－]/g;
const GROUPS = /[    '’]/g;
const DIGIT = /\p{Nd}/u;
/** Signs of currencies and the percent sign: a value copied with its unit reads as the number. */
const UNITS = /[\p{Sc}%]/gu;

/** A Unicode decimal digit as its ASCII digit: digits come in runs of ten from zero, so the run's start names it. */
const ascii = (char: string) => {
  const point = char.codePointAt(0)!;
  if (point < 128) return char;
  let start = point;
  while (start > 0 && DIGIT.test(String.fromCodePoint(start - 1))) start--;
  return String((point - start) % 10);
};

/** The locale's decimal separator, "," or ".". */
const decimalOf = (locale: string) =>
  new Intl.NumberFormat(locale).formatToParts(1.5).find((part) => part.type === "decimal")?.value === "," ? "," : ".";

/**
 * `text` as an integer scaled by `scale` ("2,5" at scale 3 in German → 2500); undefined for an empty text. `units` are
 * the field's own unit and currency words as the page writes them, so a value reads back as it is shown. Refused:
 * more than 40 characters, anything that is no number in the reader's locale, more places than the field has, and a
 * value beyond JavaScript's safe integers.
 */
export function parseNumberInput(text: string, locale: string, scale: number, units: readonly string[] = []): NumberInput | undefined {
  if (!text.trim()) return undefined;
  if (text.length > NUMBER_INPUT_MAX) return { ok: false, reason: "long" };
  const decimal = decimalOf(locale);
  const other = decimal === "," ? "." : ",";
  // the field's own unit or currency as the page writes it ("kg", "CHF"), longest first so "CHF" goes before "F"
  let bare = text;
  for (const unit of [...units].filter(Boolean).sort((a, b) => b.length - a.length)) bare = bare.split(unit).join("");
  const plain = [...bare.replace(BIDI, "").replace(UNITS, "").replace(MINUS, "-").replace(GROUPS, "")]
    .map((char) => (DIGIT.test(char) ? ascii(char) : char))
    .join("");
  let number = plain;
  if (plain.includes(other)) {
    // the other separator groups thousands only in whole groups of three before the decimal part
    const escaped = `\\${other}`;
    const grouped = new RegExp(`^-?\\d{1,3}(?:${escaped}\\d{3})+(?:\\${decimal}\\d+)?$`);
    if (!grouped.test(plain)) return { ok: false, reason: "form" };
    number = plain.replaceAll(other, "");
  }
  const parts = /^(-?)(\d+)(?:\.(\d+))?$/.exec(number.replace(decimal, "."));
  if (!parts) return { ok: false, reason: "form" };
  const [, sign, whole = "", fraction = ""] = parts;
  if (fraction.length > scale) return { ok: false, reason: "places" };
  const scaled = BigInt(`${whole}${fraction.padEnd(scale, "0")}`) * (sign ? -1n : 1n);
  if (scaled > BigInt(Number.MAX_SAFE_INTEGER) || scaled < -BigInt(Number.MAX_SAFE_INTEGER)) return { ok: false, reason: "range" };
  return { ok: true, value: Number(scaled) };
}

/** A scaled integer as its plain decimal digits ("2500" at scale 3 → "2.500"). */
export const scaledText = (value: number, scale: number) => {
  const digits = Math.abs(value)
    .toString()
    .padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  return `${value < 0 ? "-" : ""}${whole}${scale > 0 ? `.${digits.slice(digits.length - scale)}` : ""}`;
};
