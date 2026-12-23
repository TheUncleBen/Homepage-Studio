// Number styles for values inside a Studio card.

// Swedish and others write a minus as U+2212; Hebrew and Arabic put a direction
// mark before theirs.
const NUMBER = /^([\u200e\u200f\u061c]*[-+\u2212]?\d[\d,.\s  ]*)(.*)$/;

// Splits "21.4%" into "21.4" and "%" so the number can be large and the unit small.
export function splitValue(text) {
  const match = NUMBER.exec(String(text).trim());
  if (!match) return { number: String(text), unit: "" };
  return { number: match[1].trim(), unit: match[2].trim() };
}

// How a language writes numbers: German has 1.234,5 where English has 1,234.5.
function separators(language) {
  try {
    const parts = new Intl.NumberFormat(language.replace("_", "-")).formatToParts(1234567.8);
    const of = (type) => parts.find((part) => part.type === type)?.value;
    return { group: of("group"), decimal: of("decimal") };
  } catch {
    return { group: ",", decimal: "." };
  }
}

// The digits with a dot for decimals. Text that doesn't follow a language with
// a decimal comma, such as a service's own "12.5", is read the English way.
function plainNumber(number, group, decimal) {
  const digits = number.replace(/[\s\u200e\u200f\u061c]/g, "").replace("\u2212", "-");
  const whole = group === "." ? "(\\d+|[1-9]\\d{0,2}(\\.\\d{3})+)" : "\\d+";
  if (decimal === "," && new RegExp(`^[-+]?${whole}(,\\d+)?$`).test(digits))
    return digits.replaceAll(".", "").replace(",", ".");
  return digits.replaceAll(",", "");
}

// Short: at most one decimal and k/M from ten thousand. Compact: whole
// numbers and k/M from a thousand. Text that isn't a plain number is left alone.
export function formatValue(text, style = "full", language = "en") {
  if (style === "full" || text === undefined || text === null) return text;
  const { number, unit } = splitValue(text);
  const { group, decimal } = separators(language);
  const plain = typeof text === "number" ? number : plainNumber(number, group, decimal);
  if (!/^[-+]?\d+(\.\d+)?$/.test(plain)) return text;
  const value = Number(plain);
  const floor = style === "compact" ? 1000 : 10000;
  const digits = style === "compact" ? 0 : 1;
  const minus = number.slice(0, number.search(/\d/));
  const written = (amount) => `${Number(amount.toFixed(digits))}`.replace("-", minus).replace(".", decimal);
  const scaled = (amount, suffix) => `${written(value / amount)}${suffix}`;
  let out;
  if (Math.abs(value) >= 1e9 && Math.abs(value) >= floor) out = scaled(1e9, "B");
  else if (Math.abs(value) >= 1e6 && Math.abs(value) >= floor) out = scaled(1e6, "M");
  else if (Math.abs(value) >= floor) out = scaled(1e3, "k");
  else {
    // Below the threshold only extra decimals go; grouping stays as given.
    const decimals = plain.split(".")[1]?.length ?? 0;
    if (decimals <= digits) return text;
    out = written(value);
  }
  return unit ? `${out}${/^[%°]/.test(unit) ? "" : " "}${unit}` : out;
}
