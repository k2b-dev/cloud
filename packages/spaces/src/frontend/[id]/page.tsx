import { type AuthContext, authorizedId, expectUserBackedActor, getDateConfig, getLocale } from "@k2b/cloud/server";
import { appAccessAuthority } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import { spaceRequest, spaceRule } from "@/permissions";
import { ssr } from "../../config";
import { ResourceShortIdSchema } from "../../contracts";
import { spacesService } from "../../service";
import { isEstimateSuggestionAvailable } from "../../service/estimate-suggestion";
import { isMailInvitationIntegrationAvailable } from "../../service/mail-integration";
import { loadSpacesSidebar } from "../../service/overview";
import { spacesPublicResources } from "../../service/public-resources";
import { legacyFilterHref } from "./_components/filter/query";
import SpaceScreen from "./_components/workspace/SpaceScreen.island";
import { loadSpacesWorkspaceState } from "./_components/workspace/workspace-state";
import { packWorkspaceState } from "./_components/workspace/workspace-transport";
import { spaceMessages } from "./messages";

export default ssr<AuthContext>(async (c) => {
  const { t } = spaceMessages.resolve([getLocale(c)]);
  const spaceShortId = c.req.param("id") ?? "";
  const spaceId = ResourceShortIdSchema.safeParse(spaceShortId).success
    ? await spacesPublicResources.resolvePublicId("spaces", spaceShortId)
    : null;
  const dateConfig = getDateConfig(c);
  if (!spaceId) return ssr.error(c, 404, { action: { label: t.allSpaces, href: "/app/spaces" } });
  // Addresses from before v2 (`sort=deadline&sortDesc=true`) open the same list in the v2 address.
  const legacy = legacyFilterHref(new URL(c.req.url));
  if (legacy) return c.redirect(legacy);
  const user = expectUserBackedActor(c);
  const mailAvailable = isMailInvitationIntegrationAvailable(appAccessAuthority(c));
  const request = spaceRequest(c);
  const statePromise = loadSpacesWorkspaceState({
    request,
    user,
    mailIntegrationAvailable: mailAvailable,
    mailRequest: {
      requestId: c.req.header("X-Request-Id") ?? null,
      traceparent: c.req.header("traceparent"),
      tracestate: c.req.header("tracestate"),
      signal: c.req.raw.signal,
    },
    spaceId,
    spaceShortId,
    href: c.req.url,
    cookieHeader: c.req.header("Cookie"),
    authorizationHeader: c.req.header("Authorization"),
    authority: appAccessAuthority(c),
    dateConfig,
  });
  // The existing assignee directory requires write permission; read-only users do not receive it.
  const peoplePromise = statePromise.then(async (state) => {
    if (state.kind !== "ok") return [];
    const access = await request.permissions.require(spaceRule, spaceId, "write");
    return access.ok
      ? spacesService.item.listAssignableUsers({ spaceId: authorizedId(access.data, spaceRule, "write"), search: "", limit: 20 })
      : [];
  });
  // Only people who can edit see the estimate field; whether the assistant can suggest one is known before it renders.
  const estimatePromise = statePromise.then((state) =>
    state.kind === "ok" && state.canWrite ? isEstimateSuggestionAvailable(c.get("accessSubject")) : false,
  );
  const [state, mailIntegrationAvailable, sidebar, people, estimateSuggestions] = await Promise.all([
    statePromise,
    mailAvailable,
    loadSpacesSidebar({ userId: user.id, cookieHeader: c.req.header("Cookie"), dateConfig, openSpaceId: spaceShortId }),
    peoplePromise,
    estimatePromise,
  ]);

  if (state.kind !== "ok")
    return ssr.error(c, state.kind === "accessDenied" ? 403 : 404, {
      description: state.message,
      action: { label: t.allSpaces, href: "/app/spaces" },
    });

  const packed = packWorkspaceState(state);
  return () => (
    <Layout
      context={{ scope: { type: "spaces.space", id: state.space.id } }}
      c={c}
      fullWidth
      ui="v2"
      // The phone bar names the open Space, not the app.
      headTitle="page"
      title={state.title}
    >
      <SpaceScreen
        state={packed}
        dateConfig={dateConfig}
        mailIntegrationAvailable={mailIntegrationAvailable}
        estimateSuggestions={estimateSuggestions}
        sidebar={sidebar}
        people={people}
      />
    </Layout>
  );
});
