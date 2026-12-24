import { Inline, Spark, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const rising = [12, 22, 16, 28, 20, 34, 41];
const falling = [38, 41, 33, 30, 21, 16, 9];
const steady = [24, 26, 23, 25, 27, 24, 25];
const small = [2, 4, 3, 5, 4, 7, 8];

export default showcase(Spark, {
  lead: "A few bars beside a number that show how it got there.",
  start: { values: "rising", color: "", max: true },
  options: [
    { name: "values", label: "Trend", values: { rising: "Rising", falling: "Falling", steady: "Steady", two: "Two to compare" } },
    { name: "color", values: { "": "App", "#c2410c": "Orange", "#047857": "Green", "#7c3aed": "Violet" } },
    { name: "max", label: "Both on one scale" },
  ],
  variants: {
    Rising: {},
    Falling: { values: "falling", color: "#c2410c" },
    Steady: { values: "steady" },
    "On one scale": { values: "two" },
    "Each on its own": { values: "two", max: false },
  },
  defaults: { max: true },
  height: 220,
  example: (p) =>
    p.values === "rising" ? (
      <Inline>
        <Text type="lead">41 orders</Text>
        <Spark values={rising} label="Orders: up from 12 to 41 in 7 days" color={p.color || undefined} />
      </Inline>
    ) : p.values === "falling" ? (
      <Inline>
        <Text type="lead">9 orders</Text>
        <Spark values={falling} label="Orders: down from 38 to 9 in 7 days" color={p.color || undefined} />
      </Inline>
    ) : p.values === "steady" ? (
      <Inline>
        <Text type="lead">25 orders</Text>
        <Spark values={steady} label="Orders: steady at 23 to 27 a day for 7 days" color={p.color || undefined} />
      </Inline>
    ) : (
      <Inline wrap>
        <Inline>
          <Spark
            values={rising}
            label="Shop: up from 12 to 41 orders in 7 days"
            max={p.max ? 41 : undefined}
            color={p.color || undefined}
          />
          <Text>Shop 41</Text>
        </Inline>
        <Inline>
          <Spark values={small} label="Online: up from 2 to 8 orders in 7 days" max={p.max ? 41 : undefined} color={p.color || undefined} />
          <Text>Online 8</Text>
        </Inline>
      </Inline>
    ),
});
