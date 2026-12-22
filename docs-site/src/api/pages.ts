import { openApiPages } from "@k2b/fibel/openapi";
import { readCatalog } from "./catalog";

export const apiPages = openApiPages({
  collection: "apps",
  index: {
    path: "/api",
    section: "Start",
    order: 20,
    navTitle: "All APIs",
    link: { label: "API Docs", path: "/api-docs" },
  },
  apis: readCatalog().map((source, index) => ({ ...source, section: "HTTP APIs", order: index + 1000 })),
  exampleOrigin: "https://cloud.example",
  tokenVariable: "CLOUD_TOKEN",
});
