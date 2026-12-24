import { FlowAmount } from "@k2b/ui";
import { showcase } from "../showcase";

export default showcase(FlowAmount, {
  lead: "An amount of money that says whether it came in or went out.",
  start: { value: 31240.5, currency: "EUR", size: "md" },
  options: [
    { name: "value", min: -40000, max: 40000, step: 0.5 },
    { name: "currency", values: ["EUR", "GBP", "CHF"] },
    { name: "size", values: { md: "Normal", lg: "Large" } },
  ],
  variants: {
    In: {},
    Out: { value: -30500 },
    Nothing: { value: 0 },
    Large: { size: "lg" },
  },
  defaults: { size: "md" },
  classic: true,
  height: 200,
  example: (p) => <FlowAmount value={p.value} currency={p.currency} size={p.size} />,
});
