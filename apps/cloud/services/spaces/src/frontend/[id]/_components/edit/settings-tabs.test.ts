import { describe, expect, test } from "bun:test";
import { movedSettingsHref, SETTINGS_TABS, visibleSections, visibleTabs } from "./settings-tabs";

describe("the tabs of a Space's settings", () => {
  test("four tabs; each former tab is a section of one of them", () => {
    expect([...SETTINGS_TABS]).toEqual(["general", "workflow", "integrations", "access"]);
    expect(visibleSections("general", "admin")).toEqual(["identity", "danger"]);
    expect(visibleSections("workflow", "admin")).toEqual(["statuses", "tags", "templates", "defaults"]);
    expect(visibleSections("integrations", "admin")).toEqual(["calendar", "wormholes", "github", "service-accounts"]);
    expect(visibleSections("access", "admin")).toEqual(["access"]);
  });

  test("a person sees the tabs and sections their permission allows", () => {
    expect(visibleTabs("admin")).toEqual(["general", "workflow", "integrations", "access"]);
    expect(visibleTabs("write")).toEqual(["general", "workflow", "integrations"]);
    expect(visibleSections("general", "write")).toEqual(["identity"]);
    expect(visibleSections("integrations", "write")).toEqual(["calendar"]);
    // Everyone sets their own defaults and reads the calendar address.
    expect(visibleTabs("read")).toEqual(["workflow", "integrations"]);
    expect(visibleSections("workflow", "read")).toEqual(["defaults"]);
    expect(visibleSections("integrations", "read")).toEqual(["calendar"]);
  });

  test("an old address leads to the new tab and the section, with every other parameter", () => {
    const moved = (search: string) => movedSettingsHref(new URL(`https://cloud.example.test/app/spaces/Space1/settings${search}`));
    expect(moved("?tab=statuses")).toBe("/app/spaces/Space1/settings?tab=workflow#statuses");
    expect(moved("?tab=tags")).toBe("/app/spaces/Space1/settings?tab=workflow#tags");
    expect(moved("?tab=templates")).toBe("/app/spaces/Space1/settings?tab=workflow#templates");
    expect(moved("?tab=defaults")).toBe("/app/spaces/Space1/settings?tab=workflow#defaults");
    expect(moved("?tab=calendar")).toBe("/app/spaces/Space1/settings?tab=integrations#calendar");
    expect(moved("?tab=wormholes")).toBe("/app/spaces/Space1/settings?tab=integrations#wormholes");
    expect(moved("?tab=github")).toBe("/app/spaces/Space1/settings?tab=integrations#github");
    expect(moved("?tab=api-keys")).toBe("/app/spaces/Space1/settings?tab=integrations#service-accounts");
    expect(moved("?tab=danger")).toBe("/app/spaces/Space1/settings?tab=general#danger");
    expect(moved("?tab=tags&from=mail")).toBe("/app/spaces/Space1/settings?tab=workflow&from=mail#tags");
    // The tabs that stay, and no tab, are no old address.
    for (const search of ["", "?tab=general", "?tab=workflow", "?tab=integrations", "?tab=access", "?tab=nothing"])
      expect(moved(search)).toBeNull();
  });
});
