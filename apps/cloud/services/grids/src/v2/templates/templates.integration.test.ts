import { afterAll } from "bun:test";
import { createRsqlClient } from "@k2b/rsql";
import { suiteFor, testInfra } from "../../../../../../../scripts/fixtures/test-infra";
import { RsqlHost } from "../../engine/rsql-store";
import { templatesSuite } from "./templates.suite";

suiteFor("rsql")("Grids base templates on rsql", () => {
  const client = createRsqlClient({
    url: testInfra.rsql ?? "http://127.0.0.1:9",
    token: process.env.RSQL_API_TOKEN ?? "cloud-code-test-token",
  });
  const prefix = `grids_templates_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  afterAll(async () => {
    const all = await client.namespaces.listAll();
    if (all.ok) for (const ns of all.data) if (ns.name.startsWith(prefix)) await client.namespaces.delete(ns.name);
  });
  templatesSuite(new RsqlHost(client, prefix));
});
