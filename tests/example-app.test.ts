import { describe, expect, test } from "bun:test";
import { generateCodeSdk } from "@k2b/cloud/code";
import { compileCapabilities } from "../packages/cloud/src/_internal/capabilities";
import { buildAiCapabilityCatalog, buildAiToolCatalog, searchAiTools } from "../packages/cloud/src/ai/capabilities";
import { readAiResource } from "../packages/cloud/src/ai/resource-readers";
import { addCloudResourceHrefs, collectConversationResourceObservations } from "../packages/cloud/src/ai/resource-refs";
import { capabilityResultView } from "../packages/cloud/src/ai/result-view";
import { blocksText, validateBlocks } from "../packages/cloud/src/blocks";
import { callExampleApp, EXAMPLE_APP_VERSIONS, exampleApp, exampleAppEntry, examplePerson } from "./fixtures/example-app";

describe.each([...EXAMPLE_APP_VERSIONS])("the %s example app", (version) => {
  const full = version === "full";

  test("is found by the search for tools and is in the SDK for Code", () => {
    const example = exampleApp(version);
    const entry = exampleAppEntry(example);
    const catalog = buildAiToolCatalog([], buildAiCapabilityCatalog([entry]));
    expect(catalog.map((tool) => tool.name).sort()).toEqual(
      [
        "bed.read",
        "bed.share",
        "door.open",
        "helper.invite",
        "helper.write",
        "plant.list",
        "plant.move",
        "plant.read",
        "plant.remove",
        "plant.rename",
        "plant.water",
      ].map((name) => `${example.id}.${name}`),
    );
    expect(searchAiTools(catalog, { query: "water a plant" }).tools[0]?.name).toBe(`${example.id}.plant.water`);

    const sdk = generateCodeSdk([entry.manifest], { mode: "personal" });
    expect(sdk.manifest.apps).toMatchObject([{ appId: example.id }]);
    if (full) expect(sdk.manifest.apps[0]?.exportName).toBe(`my_${example.id.replaceAll("-", "_")}`);
    expect(sdk.manifest.operations.map((operation) => operation.capability)).toContain(`${example.id}.plant.water`);
  });

  test("shows German words only if the app brings them", () => {
    const example = exampleApp(version);
    const catalog = buildAiCapabilityCatalog([exampleAppEntry(example)], "de");
    const water = catalog.find((tool) => tool.name === `${example.id}.plant.water`);
    expect(water?.display).toMatchObject(
      full ? { appName: "Gewächshaus", title: "Pflanze gießen" } : { appName: "Greenhouse", title: "Water a plant" },
    );
  });

  test("its things have the title that came with the reference", async () => {
    const example = exampleApp(version);
    const entry = exampleAppEntry(example);
    const answer = addCloudResourceHrefs(await callExampleApp(example, "plant.list", {}), [entry]);
    const tomato = collectConversationResourceObservations(answer).find(({ ref }) => ref.id === "plant-tomato");
    const href = `/open/${example.id}.plant/~plant-tomato`;
    expect(tomato).toEqual({
      ref: { type: `${example.id}.plant`, id: "plant-tomato" },
      title: "Tomato by the door",
      ...(full ? { context: "South bed", icon: "ti ti-plant", href } : {}),
    });

    // Cloud asks the reader for the current state. Without a reader it asks nobody, and nothing breaks.
    let asked = 0;
    const user = examplePerson();
    const reading = await readAiResource({
      ref: { type: `${example.id}.plant`, id: "plant-tomato" },
      apps: [entry],
      authority: { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id }, credentialKind: "session", scopes: [] },
      locale: "en",
      signal: new AbortController().signal,
      path: "/api/test",
      dependencies: {
        dispatch: async ({ capabilityId, input }) => {
          asked += 1;
          return Response.json(await callExampleApp(example, capabilityId, input));
        },
      },
    });
    expect(asked).toBe(full ? 1 : 0);
    if (full) expect(reading?.ref).toMatchObject({ title: "Tomato by the door", status: "Dry" });
    else expect(reading).toBeNull();
  });

  test("its answer is a view only if the app brings one", async () => {
    const example = exampleApp(version);
    const answer = await callExampleApp(example, "plant.list", {});
    expect(answer).toMatchObject({ data: [{ name: "Tomato by the door", bed: "South bed" }, {}, {}] });
    const view = capabilityResultView(answer, `${example.id}.plant.list`);
    if (full) {
      // Cloud refuses the whole answer if this fails.
      const blocks = validateBlocks(view!.blocks, "result", { appId: example.id, appPrefixes: example.options.routes, envelope: answer });
      expect(blocksText(blocks)).toContain("Tomato by the door");
    } else expect(view).toBeNull();
  });
});

test("an example app has an id and things of its own", async () => {
  const [one, two] = [exampleApp("bare"), exampleApp("bare")];
  expect(one.id).not.toBe(two.id);
  await callExampleApp(one, "plant.remove", { id: "plant-fern" });
  expect(one.garden.plants).toHaveLength(2);
  expect(two.garden.plants).toHaveLength(3);
});

/**
 * Everything voluntary at the example app. A new voluntary field of the contract belongs into the full version, and this
 * test then names it.
 */
test("the bare version declares only what the contract requires", () => {
  const [bare, full] = (["bare", "full"] as const).map((version) => {
    const example = exampleApp(version, { id: "greenhouse" });
    compileCapabilities(example.id, example.capabilities);
    return example.capabilities;
  });
  const added = (kind: "types" | "queries" | "actions" | "events", name: string) => {
    const keys = (value: object | undefined) => Object.keys(value ?? {});
    const before = keys(bare?.[kind]?.[name]);
    return keys(full?.[kind]?.[name]).filter((key) => !before.includes(key));
  };
  expect(added("types", "bed")).toEqual(["reader", "icon", "color", "count", "serviceAccounts"]);
  expect(added("types", "plant")).toEqual(["reader", "icon", "color", "count", "container"]);
  expect(added("actions", "plant.water")).toEqual(["policy", "review"]);
  expect(added("actions", "helper.invite")).toEqual(["policy", "review"]);
  expect(added("actions", "plant.remove")).toEqual(["policy"]);
  expect(added("actions", "plant.move")).toEqual(["policy", "review"]);
  expect(added("actions", "plant.rename")).toEqual(["approval"]);
  expect(added("actions", "bed.share")).toEqual(["policy", "review"]);
  expect(added("actions", "helper.write")).toEqual(["policy"]);
  expect(added("actions", "door.open")).toEqual(["unattended"]);
  expect(added("events", "plant.watered")).toEqual(["place", "group"]);
  expect(added("events", "plant.removed")).toEqual(["place"]);
  expect(Object.keys(full ?? {}).filter((key) => !(key in (bare ?? {})))).toEqual(["sdkExportName", "presentation"]);
});
