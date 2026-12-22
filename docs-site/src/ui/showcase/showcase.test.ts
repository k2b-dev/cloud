import { describe, expect, test } from "bun:test";
import { chartMarkdown, lineChartProps, today, trafficCode, trafficDefaults, trafficFromSearch, trafficSearch, yesterday } from "./traffic";

// The featured Chart of the UI showcase: what it shows, the code it hands out and the address that keeps the choice.
describe("traffic example", () => {
  test("the defaults stay out of the address, every other choice survives a reload", () => {
    expect(trafficSearch(trafficDefaults)).toBe("");
    const chosen = { state: "Empty", compare: false, area: false, points: true } as const;
    expect(trafficSearch(chosen)).toBe("?state=empty&compare=0&area=0&points=1");
    expect(trafficFromSearch(trafficSearch(chosen))).toEqual(chosen);
    expect(trafficFromSearch("?state=error")).toEqual({ ...trafficDefaults, state: "Error" });
  });

  test("an unknown value in the address falls back to the default", () => {
    expect(trafficFromSearch("?state=nonsense&points=yes")).toEqual(trafficDefaults);
  });

  test("the code holds exactly the series that show", () => {
    const both = trafficCode(trafficDefaults);
    expect(both).not.toContain("global.css");
    expect(chartMarkdown()).toContain("@k2b/ui/global.css");
    expect(both).toContain(`const today = [${today.join(", ")}]`);
    expect(both).toContain(`const yesterday = [${yesterday.join(", ")}]`);
    expect(both).toContain('{ label: "Yesterday", data: readings(yesterday) }');
    expect(both).toContain("area={true}");
    expect(both).toContain("points={false}");

    const alone = trafficCode({ ...trafficDefaults, compare: false, points: true });
    expect(alone).not.toContain("yesterday");
    expect(alone).toContain("points={true}");

    const empty = trafficCode({ ...trafficDefaults, state: "Empty" });
    expect(empty).toContain("series={[]}");
    expect(empty).not.toContain("const today");

    const failed = trafficCode({ ...trafficDefaults, state: "Error" });
    expect(failed).toContain("export default function Example(props:");
    expect(failed).not.toContain("<Chart");
    expect(both).toContain("export default function Example()");
  });

  test("the Markdown twin carries the sections, the default code and every prop", () => {
    const markdown = chartMarkdown();
    expect(markdown.startsWith("# Chart examples\n")).toBe(true);
    for (const heading of ["Live example", "Code", "Line chart props", "Empty and error states", "Related examples"])
      expect(markdown).toContain(`\n## ${heading}\n`);
    expect(markdown).toContain(trafficCode(trafficDefaults));
    for (const [prop] of lineChartProps) expect(markdown).toContain(`| \`${prop}\` |`);
  });
});
