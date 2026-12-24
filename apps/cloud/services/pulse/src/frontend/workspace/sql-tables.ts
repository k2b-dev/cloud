import type { READ_VIEWS } from "../../store/base-schema";

// Only columns the base reader can select. The SQL API test compares these names and types with ClickHouse,
// including the parameterised views. Opening the console itself costs no query and needs no live store.
const timestamp = "DateTime64(3, 'UTC')";
const source = "Nullable(UUID)";
const resource = { resource_key: "String", resource_type: "String", resource_id: "String" };
const increase = {
  series_id: "UUID",
  metric: "String",
  dimensions: "String",
  resource_key: "String",
  source_id: source,
  increase: "Float64",
  seconds: "Float64",
};
export const sqlTables = {
  events: {
    id: "UUID",
    ts: timestamp,
    kind: "String",
    source_id: source,
    value: "Nullable(Float64)",
    actor_id: "String",
    session_id: "String",
    correlation_id: "String",
    ...resource,
    dimensions: "String",
    attributes: "String",
  },
  samples: { series_id: "UUID", ts: timestamp, value: "Float64" },
  series: {
    series_id: "UUID",
    metric: "String",
    type: "LowCardinality(String)",
    unit: "String",
    source_id: source,
    ...resource,
    dimensions: "String",
  },
  states: {
    state_key: "String",
    variant_key: "String",
    value: "String",
    dimensions: "String",
    resource_key: "String",
    source_id: source,
    updated_at: timestamp,
  },
  sources: { id: "UUID", short_id: "String", kind: "String", name: "String" },
  rollups: {
    series_id: "UUID",
    bucket: "DateTime('UTC')",
    sample_count: "UInt64",
    value_sum: "Float64",
    value_min: "Float64",
    value_max: "Float64",
    last_value: "Float64",
    last_ts: timestamp,
    increase: "Float64",
    increase_seconds: "Float64",
  },
  increase,
  rate: { ...increase, rate: "Nullable(Float64)" },
  histogram_quantile: { source_id: source, resource_key: "String", dimensions: "String", quantile: "Float64" },
} satisfies Record<(typeof READ_VIEWS)[number], Record<string, string>>;
