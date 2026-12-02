import { decimal } from "../src/index";

if (Bun.argv.includes("--help")) {
  console.log(
    "Usage: bun packages/stdlib/benchmarks/decimal.ts\nWarm decimal toMoney/format/parse: 7 rounds of 1,000 calls; median microseconds per call.",
  );
  process.exit(0);
}
if (Bun.argv.length > 2) throw new Error("Unknown argument; use --help");

const value = decimal.fromDecimal("12345.6789");
const moneyOptions = { currency: "EUR", rounding: "half-up" } as const;
const formatOptions = { locale: "de-DE", scale: 2, rounding: "half-up" } as const;
const parseOptions = { locale: "de-DE" };
const iterations = 1000;
const rounds = 7;
const cases = [
  { name: "toMoney", run: () => decimal.toMoney(value, moneyOptions).amount === 1234568 },
  { name: "format", run: () => decimal.format(value, formatOptions) === "12.345,68" },
  { name: "parse", run: () => decimal.parse("12.345,6789", parseOptions).numerator === 123456789n },
];

for (const { name, run } of cases) {
  for (let index = 0; index < 100; index++) if (!run()) throw new Error(`Invalid ${name} result`);
  const samples = Array.from({ length: rounds }, () => {
    const start = performance.now();
    for (let index = 0; index < iterations; index++) if (!run()) throw new Error(`Invalid ${name} result`);
    return ((performance.now() - start) * 1000) / iterations;
  }).sort((a, b) => a - b);
  console.log(`${name}: ${samples[Math.floor(rounds / 2)]!.toFixed(3)} µs/call (warm median, ${rounds} × ${iterations})`);
}
