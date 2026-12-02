/**
 * A temperature as Weather writes it everywhere on the place's screen: the number in the reader's locale, a minus sign
 * (U+2212) instead of the hyphen-minus that `Intl` writes, and the degree sign. Zero and a value that rounds to zero stay
 * "0°", never "−0°"; positive values carry no sign.
 */
export const formatDegrees = (locale: string, value: number, digits = 1) =>
  `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits, signDisplay: "negative" }).format(value).replace("-", "−")}°`;
