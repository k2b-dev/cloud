import { type AppOptions, appAccess, defineCapabilities } from "@k2b/cloud";
import type { BlockView } from "@k2b/cloud/blocks";
import { actionReview, type CapabilityReviewForms } from "@k2b/cloud/capabilities";
import type { CapabilityDefinitions, CloudResourceReference } from "@k2b/cloud/contracts";
import { appEvents } from "@k2b/cloud/events";
import { err, fail, ok } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { bedServiceAccounts } from "./bed-access";

/**
 * An app that Cloud does not know: a small greenhouse with beds and plants. It exists in tests only.
 *
 * It is written once and comes in two versions. `bare` gives only what the contract of `@k2b/cloud` requires. `full` also
 * gives voluntary details: a type has a reader, an icon, a color, words for a number, a container and what service accounts
 * may do; an answer has a context, a status, links and a view; an action has a policy and a review, or says that only
 * people do it; an event has a place and a group and names the request it happens in; the app has German titles, an SDK
 * name, an access rule and its look.
 *
 * Other voluntary details are missing on purpose, because no test here needs them: Universal Search, widgets, commands,
 * Skills, pages of a type, its lists of readable things and of managers, its Skills for the Assistant, titles for Code,
 * and catch-up for events. Add one as soon as a test needs it.
 *
 * Whatever stands in `...voluntary({ … })` is voluntary; everything else is required. A new detail therefore goes into the
 * `voluntary()` of the thing it belongs to, and nowhere else.
 */
export const EXAMPLE_APP_VERSIONS = ["full", "bare"] as const;
export type ExampleAppVersion = (typeof EXAMPLE_APP_VERSIONS)[number];

export type Bed = { id: string; name: string };
export type Plant = { id: string; bed: string; name: string; waterings: number };
/** What the app holds, in memory, so nothing is left after a test. Only who may do what with a bed stands in tables. */
export type Garden = {
  beds: Bed[];
  plants: Plant[];
  /** Who looks after a bed sees the plants in it. */
  helpers: { bed: string; name: string }[];
  /** Who was asked to help. This alone shows nothing to anybody. */
  invited: string[];
};
const newGarden = (): Garden => ({
  beds: [
    { id: "bed-south", name: "South bed" },
    { id: "bed-north", name: "North bed" },
  ],
  plants: [
    { id: "plant-tomato", bed: "bed-south", name: "Tomato by the door", waterings: 0 },
    { id: "plant-basil", bed: "bed-south", name: "Basil in the corner", waterings: 0 },
    { id: "plant-fern", bed: "bed-north", name: "Old fern", waterings: 0 },
  ],
  helpers: [{ bed: "bed-north", name: "Nora Beispiel" }],
  invited: [],
});

type Declared<Kind extends "types" | "events"> = NonNullable<CapabilityDefinitions[Kind]>[string];

const eventData = z.strictObject({ name: z.string().max(200) });
type ExampleEvent = Omit<Declared<"events">, "schema" | "place" | "group"> & { schema: typeof eventData };
type PlacedEvent = ExampleEvent & { place: string };
type ExampleEvents<Watered extends Declared<"events">, Removed extends Declared<"events">> = {
  protocolVersion: 2;
  events: { "plant.watered": Watered; "plant.removed": Removed };
};

/** A new id for each app, so that two tests at the same time do not meet in the directory. */
export const exampleAppId = (): string => `greenhouse-${crypto.randomUUID().slice(0, 8)}`;

export type ExampleApp = {
  id: string;
  version: ExampleAppVersion;
  /** For `defineApp()`. The address is added by whoever starts the app. */
  options: Omit<AppOptions, "baseUrl">;
  capabilities: CapabilityDefinitions;
  garden: Garden;
  /** Waters a plant outside a capability, for the routes of the app. The event names the request only if it is given. */
  water: (plantId: string, requestId?: string) => Promise<Plant>;
};

/**
 * The app in one version. `transaction` runs the write of an event in a transaction, as an app does with `sql.begin`.
 * Without it no event is published, so a test without a database can still run every action.
 */
export const exampleApp = (
  version: ExampleAppVersion,
  {
    id = exampleAppId(),
    meaning = 1,
    transaction,
  }: {
    id?: string;
    /** From 2 on, `helper.write` means something new: the app has raised its `revision`. */
    meaning?: number;
    transaction?: (write: (tx: SQL) => Promise<void>) => Promise<void>;
  } = {},
): ExampleApp => {
  const full = version === "full";
  const voluntary = <Details extends object>(details: Details): Partial<Details> => (full ? details : {});

  const garden = newGarden();
  const bedOf = (plant: Plant) => garden.beds.find((bed) => bed.id === plant.bed)!;
  const helpersOf = (bedId: string) => garden.helpers.filter((helper) => helper.bed === bedId).map(({ name }) => name);
  const findPlant = (plantId: string) => {
    const plant = garden.plants.find((candidate) => candidate.id === plantId);
    return plant ? ok(plant) : fail(err.notFound("Plant"));
  };

  const path = `/app/${id}`;
  /** A reference always carries the title: an app without a reader has no other way to name its things. */
  const plantRef = (plant: Plant): CloudResourceReference => ({
    type: `${id}.plant`,
    id: plant.id,
    title: plant.name,
    ...voluntary({ context: bedOf(plant).name, icon: "ti ti-plant" }),
  });
  const bedRef = (bed: Bed): CloudResourceReference => ({ type: `${id}.bed`, id: bed.id, title: bed.name });

  const publish = async (event: "plant.watered" | "plant.removed", plant: Plant, requestId: string | undefined) => {
    await transaction?.(async (tx) => {
      const input = { subject: plant.id, data: { name: plant.name }, ...voluntary({ requestId }) };
      if (!full) return void (await appEvents<ExampleEvents<ExampleEvent, ExampleEvent>>(id).publish(tx, event, input));
      const placed = { ...input, place: plant.bed };
      const events = appEvents<ExampleEvents<PlacedEvent & { group: string }, PlacedEvent>>(id);
      if (event === "plant.watered") await events.publish(tx, event, { ...placed, group: plant.bed });
      else await events.publish(tx, event, placed);
    });
    if (transaction) appEvents(id).wake();
  };
  const water = async (plant: Plant, requestId: string | undefined) => {
    plant.waterings += 1;
    await publish("plant.watered", plant, requestId);
    return plant;
  };

  /** The review of an action that names one plant or bed. */
  const thingReview = (
    words: { action: string; running: string; done: string; confirm: string },
    thing: Plant | Bed,
    extra?: Parameters<typeof actionReview>[2],
  ) => {
    const type = "bed" in thing ? "plant" : "bed";
    return actionReview(
      {
        locale: "en",
        sentence: {
          action: `${words.action} {thing}`,
          running: `${words.running} {thing}`,
          done: `${words.done} {thing}`,
          confirm: words.confirm,
          decline: "Leave it",
        },
      } satisfies CapabilityReviewForms,
      { thing: { kind: "object", title: thing.name, ref: { type: `${id}.${type}`, id: thing.id } } },
      extra,
    );
  };

  /** What a question says about helpers, by name. Nothing if there are none. */
  const aboutHelpers = (text: string, names: string[]) =>
    names.length ? [{ text, slots: { helpers: { kind: "person" as const, people: names.map((name) => ({ name })) } } }] : [];

  const plantInput = z.strictObject({ id: z.string().describe("Id of the plant.") });
  const plantData = z.strictObject({ id: z.string(), name: z.string(), bed: z.string(), waterings: z.number() });
  const moveInput = plantInput.extend({ bed: z.string().describe("Id of the new bed.") });
  const renameInput = plantInput.extend({ name: z.string().min(1).max(100).describe("The new name.") });
  const shareInput = z.strictObject({
    id: z.string().describe("Id of the bed."),
    helper: z.string().min(1).max(100).describe("Name of the helper."),
  });
  const messageInput = z.strictObject({
    name: z.string().min(1).max(100).describe("Name of the helper."),
    text: z.string().min(1).max(1000).describe("The message."),
  });
  const plantTable = {
    version: 1,
    blocks: [
      {
        kind: "Table",
        title: "Plants",
        columns: [
          { path: ["name"], label: "Plant" },
          { path: ["bed"], label: "Bed" },
          { path: ["waterings"], label: "Watered", type: "number" },
        ],
        rows: { from: [] },
      },
    ],
  } satisfies BlockView;
  const read = (title: string, open: string) => ({ links: [{ rel: "open" as const, href: open, title }] });

  const capabilities = defineCapabilities({
    protocolVersion: 2,
    types: {
      bed: {
        title: "Bed",
        description: "A bed in the greenhouse.",
        ...voluntary({
          reader: "bed.read",
          icon: "ti ti-shovel",
          color: "orange" as const,
          count: { one: "bed", other: "beds" },
          serviceAccounts: bedServiceAccounts(id),
        }),
      },
      plant: {
        title: "Plant",
        description: "A plant in a bed of the greenhouse.",
        ...voluntary({
          reader: "plant.read",
          icon: "ti ti-plant",
          color: "emerald" as const,
          count: { one: "plant", other: "plants" },
          container: "bed",
        }),
      },
    },
    queries: {
      "bed.read": {
        title: "Read a bed",
        description: "Read one bed of the greenhouse by its id.",
        input: z.strictObject({ id: z.string().describe("Id of the bed.") }),
        data: z.looseObject({ id: z.string(), name: z.string() }),
        openWorld: false,
        run: async (input: { id: string }) => {
          const bed = garden.beds.find((candidate) => candidate.id === input.id);
          if (!bed) return fail(err.notFound("Bed"));
          return ok({
            data: { ...bed, ...voluntary({ view: { title: bed.name, permission: "write" } }) },
            refs: [bedRef(bed)],
            ...voluntary(read(bed.name, `${path}/beds/${bed.id}`)),
          });
        },
      },
      "plant.read": {
        title: "Read a plant",
        description: "Read one plant of the greenhouse by its id.",
        input: plantInput,
        data: plantData.loose(),
        openWorld: false,
        run: async (input: z.output<typeof plantInput>) => {
          const plant = findPlant(input.id);
          if (!plant.ok) return plant;
          const bed = bedOf(plant.data);
          return ok({
            data: {
              ...plant.data,
              ...voluntary({
                view: {
                  title: plant.data.name,
                  permission: "write",
                  container: { ref: { type: `${id}.bed`, id: bed.id }, title: bed.name },
                },
              }),
            },
            refs: [
              {
                ...plantRef(plant.data),
                ...voluntary({ status: plant.data.waterings > 0 ? "Watered" : "Dry" }),
              },
            ],
            ...voluntary(read(plant.data.name, `${path}/plants/${plant.data.id}`)),
          });
        },
      },
      "plant.list": {
        title: "List plants",
        description: "List the plants of the greenhouse with their beds.",
        input: z.strictObject({}),
        data: z.array(plantData),
        openWorld: false,
        run: async () =>
          ok({
            data: garden.plants.map((plant) => ({ ...plant, bed: bedOf(plant).name })),
            refs: garden.plants.map(plantRef),
            ...voluntary({ view: plantTable }),
          }),
      },
    },
    actions: {
      // Harmless: the full version says that a chat may do it alone.
      "plant.water": {
        title: "Water a plant",
        description: "Water one plant of the greenhouse.",
        input: plantInput,
        data: plantData,
        destructive: false,
        openWorld: false,
        idempotency: "required",
        ...voluntary({
          policy: { silent: "shared" as const, chat: "automatic" as const },
          review: async (input: z.output<typeof plantInput>) => {
            const plant = findPlant(input.id);
            if (!plant.ok) return plant;
            return ok(
              actionReview(
                {
                  locale: "en",
                  sentence: {
                    action: "Water {plant}",
                    running: "Watering {plant}",
                    done: "Watered {plant}",
                    confirm: "Water",
                    decline: "Do not water",
                  },
                },
                { plant: { kind: "object", title: plant.data.name, ref: { type: `${id}.plant`, id: plant.data.id } } },
                // The fern rests in winter, so somebody looks at it first.
                plant.data.id === "plant-fern" ? { ask: "app_asks" } : { scope: `bed:${plant.data.bed}` },
              ),
            );
          },
        }),
        run: async (input: z.output<typeof plantInput>, { requestId }: { requestId: string }) => {
          const plant = findPlant(input.id);
          if (!plant.ok) return plant;
          await water(plant.data, requestId);
          return ok({ data: { ...plant.data }, refs: [plantRef(plant.data)] });
        },
      },
      // Somebody else is concerned: also the full version asks.
      "helper.invite": {
        title: "Invite a helper",
        description: "Ask a person to help in the greenhouse.",
        input: z.strictObject({ name: z.string().min(1).max(100).describe("Name of the person.") }),
        data: z.strictObject({ name: z.string() }),
        destructive: false,
        openWorld: false,
        idempotency: "required",
        ...voluntary({
          policy: { ask: "involves_people" as const },
          review: async (input: { name: string }) =>
            ok(
              actionReview(
                {
                  locale: "en",
                  sentence: {
                    action: "Invite {helper} to help",
                    running: "Inviting {helper}",
                    done: "Invited {helper}",
                    confirm: "Invite",
                    decline: "Do not invite",
                  },
                },
                { helper: { kind: "person", people: [{ name: input.name }] } },
              ),
            ),
        }),
        run: async (input: { name: string }) => {
          garden.invited.push(input.name);
          return ok({ data: { name: input.name } });
        },
      },
      // Destroys something: the contract requires a review here, in the old form as long as there is no policy.
      "plant.remove": {
        title: "Remove a plant",
        description: "Remove one plant from the greenhouse for good.",
        input: plantInput,
        data: z.strictObject({ id: z.string() }),
        destructive: true,
        openWorld: false,
        idempotency: "required",
        ...voluntary({ policy: { ask: "deletes" as const } }),
        review: async (input: z.output<typeof plantInput>) => {
          const plant = findPlant(input.id);
          if (!plant.ok) return plant;
          if (!full) return ok({ message: `Remove ${plant.data.name}?` });
          return ok(
            actionReview(
              {
                locale: "en",
                sentence: {
                  action: "Remove {plant}",
                  running: "Removing {plant}",
                  done: "Removed {plant}",
                  confirm: "Remove",
                  decline: "Keep",
                },
              },
              { plant: { kind: "object", title: plant.data.name, ref: { type: `${id}.plant`, id: plant.data.id } } },
            ),
          );
        },
        run: async (input: z.output<typeof plantInput>, { requestId }: { requestId: string }) => {
          const plant = findPlant(input.id);
          if (!plant.ok) return plant;
          garden.plants.splice(garden.plants.indexOf(plant.data), 1);
          await publish("plant.removed", plant.data, requestId);
          return ok({ data: { id: plant.data.id } });
        },
      },
      // Shared, but not in a chat alone. The helpers of a bed see its plants. A plant that moves to a bed with other helpers
      // is therefore shown to some of them or hidden from them, and only then the review says so.
      "plant.move": {
        title: "Move a plant",
        description: "Move one plant to another bed of the greenhouse.",
        input: moveInput,
        data: plantData,
        destructive: false,
        openWorld: false,
        idempotency: "required",
        ...voluntary({
          policy: { silent: "shared" as const, routines: false as const },
          review: async (input: z.output<typeof moveInput>) => {
            const plant = findPlant(input.id);
            if (!plant.ok) return plant;
            const words = { action: "Move", running: "Moving", done: "Moved", confirm: "Move" };
            const [before, after] = [helpersOf(plant.data.bed), helpersOf(input.bed)];
            const consequences = [
              ...aboutHelpers(
                "New access to the plant: {helpers}.",
                after.filter((name) => !before.includes(name)),
              ),
              ...aboutHelpers(
                "No more access to the plant: {helpers}.",
                before.filter((name) => !after.includes(name)),
              ),
            ];
            return ok(thingReview(words, plant.data, consequences.length ? { ask: "changes_access", consequences } : {}));
          },
        }),
        run: async (input: z.output<typeof moveInput>) => {
          const plant = findPlant(input.id);
          if (!plant.ok) return plant;
          if (!garden.beds.some((bed) => bed.id === input.bed)) return fail(err.notFound("Bed"));
          plant.data.bed = input.bed;
          return ok({ data: { ...plant.data }, refs: [plantRef(plant.data)] });
        },
      },
      // Harmless as well, but the full version says so in the old way.
      "plant.rename": {
        title: "Rename a plant",
        description: "Give one plant of the greenhouse another name.",
        input: renameInput,
        data: plantData,
        destructive: false,
        openWorld: false,
        idempotency: "required",
        ...voluntary({ approval: "none" as const }),
        run: async (input: z.output<typeof renameInput>) => {
          const plant = findPlant(input.id);
          if (!plant.ok) return plant;
          plant.data.name = input.name;
          return ok({ data: { ...plant.data }, refs: [plantRef(plant.data)] });
        },
      },
      // Changes who has access, whatever the call says.
      "bed.share": {
        title: "Share a bed",
        description: "Let a helper look after one bed of the greenhouse.",
        input: shareInput,
        data: shareInput,
        destructive: false,
        openWorld: false,
        idempotency: "required",
        ...voluntary({
          policy: { ask: "changes_access" as const },
          review: async (input: z.output<typeof shareInput>) => {
            const bed = garden.beds.find((candidate) => candidate.id === input.id);
            if (!bed) return fail(err.notFound("Bed"));
            return ok(
              thingReview({ action: "Share", running: "Sharing", done: "Shared", confirm: "Share" }, bed, {
                consequences: aboutHelpers("New access to the bed: {helpers}.", [input.helper]),
              }),
            );
          },
        }),
        run: async (input: z.output<typeof shareInput>) => {
          garden.helpers.push({ bed: input.id, name: input.helper });
          return ok({ data: input });
        },
      },
      // Leaves Cloud: the contract requires a review here too.
      "helper.write": {
        title: "Write to a helper",
        description: "Send a message to a helper of the greenhouse.",
        input: messageInput,
        data: messageInput,
        destructive: true,
        openWorld: true,
        idempotency: "required",
        ...(meaning > 1 ? { revision: meaning } : {}),
        ...voluntary({ policy: { ask: "sends" as const } }),
        review: async (input: z.output<typeof messageInput>) => {
          if (!full) return ok({ message: `Write to ${input.name}: ${input.text}` });
          return ok(
            actionReview(
              {
                locale: "en",
                sentence: {
                  action: "Write to {helper}",
                  running: "Writing to {helper}",
                  done: "Wrote to {helper}",
                  confirm: "Send",
                  decline: "Do not send",
                },
              },
              { helper: { kind: "person", people: [{ name: input.name }] } },
            ),
          );
        },
        run: async (input: z.output<typeof messageInput>) => ok({ data: input }),
      },
      // Somebody has to stand in front of the door: the full version keeps it for people.
      "door.open": {
        title: "Open the door",
        description: "Open the door of the greenhouse.",
        input: z.strictObject({}),
        data: z.strictObject({ open: z.boolean() }),
        destructive: false,
        openWorld: false,
        idempotency: "required",
        ...voluntary({ unattended: false as const }),
        run: async () => ok({ data: { open: true } }),
      },
    },
    events: {
      // `subject` is required, `place` and `group` are not.
      "plant.watered": {
        version: 1,
        title: "Plant watered",
        description: "Somebody watered a plant.",
        subject: "plant",
        schema: eventData,
        // Whoever waters goes through the whole bed, so these events belong together. A removed plant stands for itself.
        ...voluntary({ place: "bed", group: "bed" }),
      },
      "plant.removed": {
        version: 1,
        title: "Plant removed",
        description: "A plant was removed for good.",
        subject: "plant",
        schema: eventData,
        ...voluntary({ place: "bed" }),
      },
    },
    ...voluntary({
      // Two apps in one Cloud cannot have the same name in the SDK for Code.
      sdkExportName: `my_${id.replaceAll("-", "_")}`,
      presentation: {
        baseLocale: "en",
        doneTitles: { "bed.read": "Read a bed", "plant.read": "Read a plant", "plant.list": "Listed plants" },
        translations: {
          de: {
            types: {
              bed: { title: "Beet", description: "Ein Beet im Gewächshaus.", count: { one: "Beet", other: "Beete" } },
              plant: {
                title: "Pflanze",
                description: "Eine Pflanze in einem Beet des Gewächshauses.",
                count: { one: "Pflanze", other: "Pflanzen" },
              },
            },
            queries: {
              "bed.read": { title: "Beet lesen", description: "Liest ein Beet.", doneTitle: "Beet gelesen" },
              "plant.read": { title: "Pflanze lesen", description: "Liest eine Pflanze.", doneTitle: "Pflanze gelesen" },
              "plant.list": { title: "Pflanzen auflisten", description: "Zeigt alle Pflanzen.", doneTitle: "Pflanzen aufgelistet" },
            },
            actions: {
              "plant.water": { title: "Pflanze gießen", description: "Gießt eine Pflanze." },
              "helper.invite": { title: "Hilfe einladen", description: "Bittet eine Person um Hilfe." },
              "plant.remove": { title: "Pflanze entfernen", description: "Entfernt eine Pflanze endgültig." },
              "plant.move": { title: "Pflanze umsetzen", description: "Setzt eine Pflanze in ein anderes Beet." },
              "plant.rename": { title: "Pflanze umbenennen", description: "Gibt einer Pflanze einen anderen Namen." },
              "bed.share": { title: "Beet teilen", description: "Lässt eine Hilfe ein Beet betreuen." },
              "helper.write": { title: "Hilfe anschreiben", description: "Schickt einer Hilfe eine Nachricht." },
              "door.open": { title: "Tür öffnen", description: "Öffnet die Tür des Gewächshauses." },
            },
            events: {
              "plant.watered": { title: "Pflanze gegossen", description: "Jemand hat eine Pflanze gegossen." },
              "plant.removed": { title: "Pflanze entfernt", description: "Eine Pflanze wurde endgültig entfernt." },
            },
          },
        },
      },
    }),
  });

  return {
    id,
    version,
    garden,
    water: async (plantId, requestId) => {
      const plant = findPlant(plantId);
      if (!plant.ok) throw new Error(`The greenhouse has no ${plantId}`);
      return water(plant.data, requestId);
    },
    capabilities,
    options: {
      id,
      name: "Greenhouse",
      icon: "ti ti-plant-2",
      description: "Look after the plants of a greenhouse.",
      routes: [path, `/api/${id}`],
      ...voluntary({
        access: appAccess.signedIn(),
        appearance: { accent: "#15803d", background: { from: "#22c55e", to: "#84cc16", angle: 135 } },
        presentation: {
          baseLocale: "en",
          translations: { de: { name: "Gewächshaus", description: "Kümmere dich um die Pflanzen eines Gewächshauses." } },
        },
      }),
    },
  };
};
