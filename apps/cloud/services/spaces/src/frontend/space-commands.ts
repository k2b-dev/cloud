import { consumeCommandLink, registerCommandHandler } from "@k2b/cloud/browser/commands";
import { invokeCapabilityWithDataSchema, listCapabilityCatalog } from "@k2b/cloud/capabilities";
import { type CloudResourceRef, resolveCapabilityResourceReader } from "@k2b/cloud/contracts";
import { swapPage } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { createSignal, onCleanup, onMount } from "solid-js";
import { z } from "zod";
import { apiClient } from "../api/client";
import { SpaceBrowseDataSchema } from "../capability-contracts";
import { SpaceComposeInputSchema, SpaceInvitationInputSchema, spaceCommandMessages } from "../commands";
import type { SpaceDetail, SpaceItemResourceReferenceInput } from "../contracts";
import { createItemController } from "./[id]/_components/sidebar/create-item";

export const createSpaceCommands = (options: { current?: () => SpaceDetail | undefined; dateConfig?: DateContext }) => {
  const locale = useLocale();
  const t = () => spaceCommandMessages.resolve([locale()]).t;
  const [space, setSpace] = createSignal<SpaceDetail>();
  const controller = createItemController({
    get space() {
      return { id: space()?.id ?? "", name: space()?.name ?? "", color: space()?.color ?? "" };
    },
    get columns() {
      return space()?.columns ?? [];
    },
    get tags() {
      return space()?.tags ?? [];
    },
    get templates() {
      return space()?.templates ?? [];
    },
    dateConfig: options.dateConfig,
  });
  let pending = false;
  let active = true;
  const abort = new AbortController();
  onCleanup(() => {
    active = false;
    abort.abort();
  });
  const sourceReference = async (ref: CloudResourceRef): Promise<SpaceItemResourceReferenceInput> => {
    let cursor: string | undefined;
    do {
      const catalog = await listCapabilityCatalog({ cursor, limit: 25, signal: abort.signal });
      if (!catalog.ok) throw new Error(t().sourceUnavailable);
      const app = catalog.data.apps.find((app) => ref.type.startsWith(`${app.appId}.`));
      if (app) {
        const reader = resolveCapabilityResourceReader(app.manifest, ref);
        if (!reader) break;
        const result = await invokeCapabilityWithDataSchema(
          { appId: app.appId, capabilityId: reader.localId, kind: "query", input: { id: ref.id }, signal: abort.signal },
          z.unknown(),
          { headers: { "x-cloud-locale": locale() } },
        );
        if (!result.ok) break;
        const reference = result.data.refs?.find((item) => item.type === ref.type && item.id === ref.id);
        if (!reference?.title) break;
        return { ref, label: reference.title };
      }
      const next = catalog.data.page.hasMore ? catalog.data.page.nextCursor : undefined;
      if (next && cursor && next <= cursor) break;
      cursor = next;
    } while (cursor);
    throw new Error(t().sourceUnavailable);
  };
  onMount(() => {
    for (const type of ["task", "event"] as const) {
      onCleanup(
        registerCommandHandler(
          `spaces.${type}.compose`,
          SpaceComposeInputSchema,
          async (input, commandOptions) => {
            if (pending || controller.pending()) return;
            pending = true;
            try {
              let spaceId = input.spaceId ?? options.current?.()?.id;
              if (!spaceId) {
                // the picker's dialog comes with the first use, not with the page
                const { chooseSpace } = await import("./space-picker");
                if (!active) return;
                const choice = await chooseSpace({
                  locale: locale(),
                  title: t().chooseSpace,
                  label: t().spaces,
                  placeholder: t().findSpace,
                  cancel: t().cancel,
                  load: async (query, { signal, limit }) => {
                    const result = await invokeCapabilityWithDataSchema(
                      {
                        appId: "spaces",
                        capabilityId: "space.browse",
                        kind: "query",
                        input: { query, minimumPermission: "write", limit },
                        signal,
                      },
                      SpaceBrowseDataSchema,
                    );
                    if (!result.ok) throw new Error(result.error.message);
                    return {
                      items: result.data.data.map((space) => ({
                        value: space.id,
                        label: space.name,
                        face: { mark: { icon: "layout-kanban" } },
                      })),
                    };
                  },
                });
                if (!active) return;
                if (!choice) {
                  if (commandOptions.returnTo) void swapPage(commandOptions.returnTo);
                  return;
                }
                spaceId = choice;
              }
              const response = await apiClient[":id"]["settings-context"].$get(
                { param: { id: spaceId } },
                { init: { signal: abort.signal } },
              );
              if (!response.ok) throw new Error(response.status === 403 ? t().cannotCreate : t().failed);
              const context = await response.json();
              if (context.permission === "read") throw new Error(t().cannotCreate);
              const references = input.source ? [await sourceReference(input.source)] : undefined;
              if (!active) return;
              setSpace(context.space);
              await controller.createItem({ type, references, templateId: input.templateId, returnTo: commandOptions.returnTo });
            } finally {
              pending = false;
            }
          },
          (input) => !input.spaceId || !options.current?.() || input.spaceId === options.current()?.id,
        ),
      );
    }
    onCleanup(
      registerCommandHandler("spaces.event.invite", SpaceInvitationInputSchema, async (input, commandOptions) => {
        if (pending || controller.pending()) throw new Error(t().invitationUnavailable);
        pending = true;
        try {
          const event = await invokeCapabilityWithDataSchema(
            { appId: "spaces", capabilityId: "item.read", kind: "query", input: { id: input.itemId }, signal: abort.signal },
            z.object({ kind: z.literal("event"), spaceId: z.string(), title: z.string() }),
          );
          if (!event.ok) throw new Error(event.error.message);
          if (!active) return;
          const { openEventInvitation } = await import("./[id]/_components/detail/EventInvitations.port");
          if (!active) return;
          await openEventInvitation(event.data.data.spaceId, input.itemId, event.data.data.title, input.method, locale(), abort.signal);
          if (active && commandOptions.returnTo) void swapPage(commandOptions.returnTo);
        } finally {
          pending = false;
        }
      }),
    );
    void consumeCommandLink();
  });
};
