import { Loading, type LoadingLeadProps, type LoadingTextProps, Mark, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

// `Loading.Text` and `Loading.Lead` stand together in one drawing, so the example takes the options of both.
export default showcase((_: LoadingTextProps & LoadingLeadProps) => null, {
  lead: "Placeholders for a card or a drawing you laid out yourself.",
  start: { loading: true, shape: "square", lines: 1, width: "45%" },
  options: ["loading", "shape", { name: "lines", min: 1, max: 4 }, { name: "width", values: ["30%", "45%", "80%"] }],
  variants: {
    Loading: {},
    Loaded: { loading: false },
    "Round lead": { shape: "round", width: "30%" },
    "Long text": { lines: 3, width: "80%" },
  },
  defaults: { shape: "square", lines: 1, width: "60%" },
  place: "field",
  height: 200,
  example: (p) => (
    <div style={{ display: "grid", "grid-template-columns": "32px minmax(0, 1fr)", gap: "4px 12px" }}>
      <div style={{ width: "32px", height: "32px", "border-radius": "8px", "grid-row": "1 / 3" }}>
        {p.loading ? <Loading.Lead shape={p.shape} /> : <Mark icon="file-type-pdf" color="#dc2626" />}
      </div>
      <Text weight="medium">{p.loading ? <Loading.Text width={p.width} said /> : "Contract Northwind.pdf"}</Text>
      <Text type="meta" muted>
        {p.loading ? <Loading.Text lines={p.lines} /> : "Lea Brandt · 2.4 MB"}
      </Text>
    </div>
  ),
});
