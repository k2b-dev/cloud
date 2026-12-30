import { type CapabilityEventCatalogEntry, type CapabilityManifest, capabilityEventGroup } from "../contracts/capabilities";
import { sql } from "../runtime/clients";

export type CatalogSubscription = CapabilityEventCatalogEntry["subscribers"][number] & { eventType: string; version: number };

export const readCatalogSubscriptions = async (): Promise<CatalogSubscription[]> => {
  const rows = await sql<(Omit<CatalogSubscription, "firstSeenAt"> & { firstSeenAt: Date })[]>`
    SELECT app_id AS "appId", id AS "subscriptionId", event_type AS "eventType", version, state, reason,
      first_seen_at AS "firstSeenAt" FROM events.app_subscriptions WHERE resource_binding IS NULL ORDER BY id
  `;
  return rows.map((row) => ({ ...row, firstSeenAt: row.firstSeenAt.toISOString() }));
};

export const readEventCatalogSubscriptions = async (type: string, version: number): Promise<CatalogSubscription[]> => {
  const rows = await sql<(Omit<CatalogSubscription, "firstSeenAt"> & { firstSeenAt: Date })[]>`
    SELECT app_id AS "appId", id AS "subscriptionId", event_type AS "eventType", version, state, reason,
      first_seen_at AS "firstSeenAt" FROM events.app_subscriptions
      WHERE resource_binding IS NULL AND event_type = ${type} AND version = ${version} ORDER BY id
  `;
  return rows.map((row) => ({ ...row, firstSeenAt: row.firstSeenAt.toISOString() }));
};

/** Callers filter persisted subscription states to applications their discovery surface may expose. */
export const projectAppEventCatalog = (
  manifest: CapabilityManifest,
  subscribers: readonly CatalogSubscription[],
): CapabilityEventCatalogEntry[] =>
  (manifest.events ?? []).map((event) => {
    const group = capabilityEventGroup(manifest, event.localId);
    return {
      type: `${manifest.appId}.${event.localId}`,
      version: event.version,
      title: event.title,
      description: event.description,
      subject: `${manifest.appId}.${event.subject}`,
      place: event.place ? `${manifest.appId}.${event.place}` : null,
      group: group ? `${manifest.appId}.${group}` : null,
      automation: event.automation !== false,
      dataSchema: event.dataSchema,
      subscribers: subscribers
        .filter((subscription) => subscription.eventType === `${manifest.appId}.${event.localId}` && subscription.version === event.version)
        .map(({ eventType: _eventType, version: _version, ...subscription }) => subscription),
    };
  });
