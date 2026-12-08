import { expect, test } from "bun:test";
import { z } from "zod";
import { CustomAppDefinitionSchema } from "./contracts";
import { CUSTOM_APP_API_REFERENCE } from "./reference";

test("publishes the actual input schema, not the normalized output contract", () => {
  expect(CUSTOM_APP_API_REFERENCE.definitionSchema).toEqual(z.toJSONSchema(CustomAppDefinitionSchema, { io: "input" }));
  expect(CUSTOM_APP_API_REFERENCE.definitionSchema).toMatchObject({
    additionalProperties: false,
    required: ["schemaVersion", "kind", "id", "baseId", "name", "startPageId", "pages"],
  });
});
