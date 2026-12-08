import { defineCapabilities } from "@k2b/cloud/contracts";
import { gridsEvents } from "./app-events";
import { gridsCapabilityPresentation } from "./capability-presentation";
import { v2Paths } from "./frontend/v2/paths";
import { v2CapabilityQueries, v2CapabilityTypes, v2RecordActions, v2RecordQueries } from "./v2/capabilities";
import { v2FileActions } from "./v2/file-capabilities";
import { v2SearchQueries } from "./v2/search";

/** What Grids offers Cloud: its bases as resources, their records, their files, global search and Code. */
export const gridsCapabilities = defineCapabilities({
  protocolVersion: 2,
  // a base's Code page, "Automationen" (`v2Paths.automations`); links to a base's Code lead there
  code: {
    owners: ["v2_base"],
    ownerRead: "code.owner.read",
    ownerLookup: "code.owner.lookup",
    pages: { v2_base: v2Paths.automations("{id}") },
  },
  events: gridsEvents,
  presentation: gridsCapabilityPresentation,
  types: v2CapabilityTypes,
  queries: {
    ...v2CapabilityQueries,
    ...v2RecordQueries,
    ...v2SearchQueries,
  },
  actions: {
    ...v2RecordActions,
    ...v2FileActions,
  },
});
