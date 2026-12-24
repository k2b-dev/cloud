import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { RSQL_STATEMENT_MS } from "../src/v2/create-budget";

const writeBudget = z.object({ RSQL_WRITE_TIMEOUT_MS: z.coerce.number().positive() });
const workflow = z.object({
  jobs: z.object({
    grids: z.object({
      services: z.object({
        rsql: z.object({
          env: writeBudget,
        }),
      }),
    }),
  }),
});

for (const name of ["ci", "nightly"]) {
  test(`${name} lets RSQL return within Grids' statement budget`, () => {
    const source = readFileSync(resolve(import.meta.dir, `../../../../../.github/workflows/${name}.yml`), "utf8");
    const config = workflow.parse(Bun.YAML.parse(source));
    expect(config.jobs.grids.services.rsql.env.RSQL_WRITE_TIMEOUT_MS).toBeGreaterThanOrEqual(RSQL_STATEMENT_MS);
  });
}

test("local infrastructure lets RSQL return within Grids' statement budget", () => {
  const source = readFileSync(resolve(import.meta.dir, "../../../../../compose.yml"), "utf8");
  const config = z.object({ services: z.object({ rsql: z.object({ environment: writeBudget }) }) }).parse(Bun.YAML.parse(source));
  expect(config.services.rsql.environment.RSQL_WRITE_TIMEOUT_MS).toBeGreaterThanOrEqual(RSQL_STATEMENT_MS);
});
