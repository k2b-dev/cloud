import { BudgetList } from "@k2b/ui";
import { showcase } from "../showcase";

const budgets = [
  { label: "Purchasing", used: 9200, expected: 1800, limit: 15000 },
  { label: "Marketing", used: 1400, expected: 300, limit: 2000 },
  { label: "Travel", used: 900, expected: 300, limit: 1000 },
  { label: "Software", used: 380, limit: 600 },
];

export default showcase(BudgetList, {
  lead: "Shows what is spent and what is planned against each budget.",
  start: { rows: 4, legend: true, decimals: 0 },
  options: [{ name: "rows", min: 0, max: 4 }, "legend", { name: "decimals", min: 0, max: 2 }],
  variants: {
    Categories: {},
    "Without legend": { legend: false },
    "One budget": { rows: 1 },
    Empty: { rows: 0 },
  },
  defaults: { legend: true },
  classic: true,
  place: "field",
  height: 420,
  example: (p) => (
    <BudgetList items={budgets.slice(0, p.rows)} currency="EUR" legend={p.legend} decimals={p.decimals} empty="No budgets yet." />
  ),
});
