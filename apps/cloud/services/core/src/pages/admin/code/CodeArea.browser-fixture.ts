/** Synthetic admin authority and fictional Code; the real AdminLayout, the Code screens on v2 and styles. No live services. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { plexPreloads } from "../../../../../../../../packages/ui/test/plex-preloads";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { adminShellAsset, adminShellRuntime } from "../admin-v2.shell-fixture";
import {
  CODE_FIXTURE_STATES,
  codeFixtureData,
  FIXTURE_PEOPLE,
  fixtureApprovalDetail,
  fixtureCodeDetail,
  fixtureCodes,
  fixtureData,
} from "./CodeArea.fixture-data";
import type { CodeScreenProps } from "./screen";

const user: User = {
  id: FIXTURE_PEOPLE.ben,
  uid: "ben",
  roles: ["admin", "user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Ben",
  sn: "Schulz",
  displayName: "Ben Schulz",
  mail: "ben.schulz@example.test",
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};

export async function codeAreaBrowserFixture(options: { port?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "core-code-area-"));
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  registerSsrTestPlugin({ dev: true, rootDir: root });
  const { AdminLayout } = await import("@k2b/cloud/ssr");
  const { default: CodeScreen } = await import("./screen");
  const { codeAdminMessages } = await import("./messages");
  const { codeAreaSection, parseCodeAreaQuery } = await import("./area");
  const { codeNav } = await import("./nav");
  const ui = resolve(import.meta.dir, "../../../../../../../../packages/ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", `${ui}/`));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", `${ui}/`))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", `${ui}/`))).default;
  const bundle = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "CodeArea.browser-harness.tsx")],
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [
      {
        name: "solid-code-area-fixture",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const transformed = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: transformed.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!bundle.success) throw new AggregateError(bundle.logs, "Could not compile the Code area islands");
  const script = await bundle.outputs[0]!.text();
  const styles = await Promise.all(
    [
      resolve(import.meta.dir, "../../../styles/app.css"),
      resolve(import.meta.dir, "../../../../../../../../packages/cloud/src/styles/global.css"),
    ].map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })),
  );
  for (const build of styles) if (!build.success) throw new AggregateError(build.logs, "Could not compile page styles");
  const css = [
    "@layer properties, theme, base, components, utilities;",
    ...(await Promise.all(styles.map((build) => build.outputs[0]!.text()))),
  ].join("\n");
  const publicDir = join(root, "public");
  await (await import("../../../../scripts/font-assets")).buildFontAssets(publicDir);
  await (await import("../../../../scripts/tabler-assets")).buildTablerIconAssets(publicDir);

  const pages = new Hono<{
    Variables: {
      runtime: CloudRuntime;
      user: User;
      settings: Record<string, unknown>;
      actor: undefined;
      panelConsent: undefined;
      railPreferences: undefined;
      announcements: undefined;
      adminCodeApprovals: number | undefined;
      page: { title?: string; theme: "light" | "dark" };
    };
  }>();
  pages.get("/admin/code", (c) => {
    const locale = c.req.query("locale") === "en" ? "en" : "de";
    const theme = c.req.query("theme") === "dark" ? "dark" : "light";
    const state = CODE_FIXTURE_STATES.find((entry) => entry === c.req.query("state")) ?? "normal";
    c.req.raw.headers.set("x-cloud-locale", locale);
    // the shell as a running Cloud has it, plus the workshop app some automations belong to
    const shell = adminShellRuntime();
    c.set("runtime", {
      ...shell,
      apps: [
        ...shell.apps,
        { id: "werkstatt", name: "Werkstattbuch", description: "Workshop", icon: "ti ti-tool", routes: ["/app/werkstatt"] },
      ],
    });
    c.set("user", user);
    c.set("settings", { app: { name: "Cloud", locale } });
    const t = codeAdminMessages.resolve([locale]).t;
    c.set("page", { title: t.area, theme });
    const query = parseCodeAreaQuery(c.req.query());
    const data = state === "noperm" ? null : codeFixtureData(state, c.req.query(), locale);
    if (data?.approval && typeof data.approval === "object" && c.req.query("update")) {
      data.approval.canUpdate = true;
    }
    // A decision persists until reset, so the reloaded page shows its result and the sidebar count drops.
    const decision = query.id ? decisions.get(query.id) : undefined;
    if (data && decision !== undefined) data.approval = fixtureApprovalDetail(decision === "changes_requested" ? "changes" : decision);
    if (data?.approvals && typeof data.approvals === "object")
      data.approvals = { ...data.approvals, items: data.approvals.items.filter((item) => !decisions.has(item.versionId)) };
    const waiting = 4 - decisions.size;
    if (data && data.summary !== null && typeof data.summary === "object") data.summary = { ...data.summary, approvals: waiting };
    c.set("adminCodeApprovals", data && typeof data.summary === "object" && data.summary ? waiting + data.summary.reports : undefined);
    const summary = data && typeof data.summary === "object" && data.summary ? data.summary : null;
    const props: CodeScreenProps = {
      nav: codeNav(c, locale, codeAreaSection(query), summary),
      query,
      locale,
      dateConfig: { locale: locale === "de" ? "de-DE" : "en-GB", timeZone: "Europe/Berlin" },
      viewerId: user.id,
      apps: {
        mail: { name: "Mail", color: "#2563eb" },
        spaces: { name: "Spaces", color: "#7c3aed" },
        werkstatt: { name: "Werkstattbuch", color: "#c2410c" },
      },
      data,
      noPermission: state === "noperm",
      recent:
        query.sec === "limits"
          ? [
              {
                key: "core.code.wall_clock_ms",
                label: locale === "de" ? "Laufzeit je Lauf" : "Wall-clock time per run",
                who: "Lea Muster",
                at: "2026-11-01T08:40:00.000Z",
                when: "01.11.2026, 09:40",
              },
              {
                key: "core.code.ai_daily_budget_usd",
                label: locale === "de" ? "KI-Tagesbudget" : "Daily AI budget",
                who: "Ben Schulz",
                at: "2026-10-28T15:05:00.000Z",
                when: "28.10.2026, 16:05",
              },
            ]
          : undefined,
    };
    const body = renderToString(() =>
      createComponent(AdminLayout, {
        c,
        ui: "v2",
        title: t.sectionLabel({ s: codeAreaSection(query) }),
        get children() {
          return createComponent(CodeScreen, props);
        },
      }),
    );
    return c.html(
      `<!doctype html><html lang="${locale}" class="${theme}" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${plexPreloads("/public/fonts/").links}<link rel="stylesheet" href="/public/fonts.css"><link rel="stylesheet" href="/public/tabler-icons.css"><style>${css}</style></head><body class="k2b-ui">${body}<script type="application/json" id="screen-props">${JSON.stringify(props).replaceAll("<", "\\u003c")}</script><script src="/fixture.js"></script></body></html>`,
    );
  });

  const decisions = new Map<string, "approved" | "changes_requested" | "rejected" | "withdrawn">();
  /** Requests the islands sent, for assertions. */
  const requests: { path: string; body: unknown }[] = [];
  const api = async (request: Request, url: URL): Promise<Response> => {
    const query = new URL(request.headers.get("referer") ?? "http://x/").searchParams;
    const state = query.get("state") ?? "normal";
    const path = url.pathname.replace("/api/code/admin/", "");
    const body: unknown = await request.json().catch(() => null);
    requests.push({ path, body });
    if (path === "list" && state === "huge") {
      if (query.has("retry") && requests.length === 1) return Response.json({ message: "Unavailable" }, { status: 503 });
      const base = fixtureCodes()[0]!;
      const items = Array.from({ length: 21 }, (_, index) => ({
        ...base,
        id: `c_h${String(19 + index).padStart(5, "0")}`,
        title: `Zweite Seite ${19 + index}`,
        pending: null,
      }));
      return Response.json({ data: { items, total: 25000, owners: 640, nextCursor: null } });
    }
    if (path === "list" || url.pathname === "/api/code/cleanup") return Response.json({ data: { items: [], nextCursor: null } });

    if (state === "saving" && path !== "policy/preview") return new Promise(() => {});
    if (path === "decide" && state === "lost") return Response.json({ message: "Gateway timeout" }, { status: 504 });
    if (path === "/api/code/authoring/database/delete") {
      if (state === "conflict" || state === "savefail") return Response.json({ code: "CONFLICT" }, { status: 409 });
      if (state === "lost") return Response.json({ message: "Gateway timeout" }, { status: 504 });
      return Response.json({ data: { deleted: true } });
    }
    if (path === "revoke") {
      if (state === "savefail") return Response.json({ code: "NOT_FOUND", message: "Not approved" }, { status: 404 });
      return Response.json({ data: { state: "paused", versionId: (body as { versionId: string }).versionId } });
    }
    if (path === "pause") {
      const paused = body && typeof body === "object" && "paused" in body ? body.paused === true : false;
      if (state === "savefail" && !paused)
        return Response.json({ code: "code_approval_required", message: "Needs approval" }, { status: 409 });
      if (state === "conflict" && !paused)
        return Response.json({ code: "code_policy_never", message: "Forbidden by policy" }, { status: 409 });
      return Response.json({ data: { state: paused ? "paused" : "active" } });
    }
    if (path === "decide" || path === "approve-and-update") {
      const refusal = query.get("decisionRefusal");
      if (refusal && ["SELF_APPROVAL", "REAUTHENTICATE", "REJECT_ONLY", "NOT_FOUND", "BUSY", "UNAVAILABLE"].includes(refusal))
        return Response.json(
          { code: refusal, message: "Private transport diagnostic" },
          { status: refusal === "NOT_FOUND" ? 404 : refusal === "BUSY" || refusal === "UNAVAILABLE" ? 409 : 403 },
        );
      if (state === "conflict") {
        // Jana Probe decided first; the reloaded page shows her decision.
        decisions.set(fixtureApprovalDetail().version.id, "rejected");
        return Response.json({ code: "CONFLICT", message: "Already decided" }, { status: 409 });
      }
      if (state === "gone") {
        decisions.set(fixtureApprovalDetail().version.id, "withdrawn");
        return Response.json({ code: "code_approval_revoked", message: "Withdrawn" }, { status: 409 });
      }
      if (state === "dialogfail") return Response.json({ code: "BAD_INPUT", message: "Refused" }, { status: 400 });
      const outcome =
        body && typeof body === "object" && "outcome" in body && typeof body.outcome === "string"
          ? (body.outcome as "approved" | "changes_requested" | "rejected")
          : "approved";
      decisions.set(fixtureApprovalDetail().version.id, outcome);
      const detail = fixtureApprovalDetail();
      const submission = {
        version: {
          ...fixtureCodeDetail().versions[0]!.version,
          id: detail.version.id,
          codeId: detail.code.id,
          number: detail.version.number,
        },
        binding: detail.binding,
        status: outcome,
        approvalId: detail.approvalId,
        origin: { kind: "cli" },
        decision: {
          approved: outcome === "approved",
          outcome,
          comment: body && typeof body === "object" && "comment" in body ? body.comment : null,
          decidedBy: user.id,
          decidedAt: "2026-11-01T12:20:00.000Z",
          soleAdmin: false,
          label: "",
        },
      };
      return Response.json({ data: path === "approve-and-update" ? { submission, started: query.get("update") !== "fail" } : submission });
    }
    if (path === "comments/create") {
      if (state === "commentfail") return Response.json({ code: "UNAVAILABLE", message: "Busy" }, { status: 503 });
      const input = (body ?? {}) as { path?: string; line?: number; body?: string; parentId?: string };
      return Response.json({
        data: {
          id: `c2000000-0000-4000-8000-${String(requests.length).padStart(12, "0")}`,
          author: { id: user.id, name: user.displayName, avatarHash: null },
          createdAt: "2026-11-01T12:10:00.000Z",
          body: input.body ?? "",
          parentId: input.parentId ?? null,
          path: input.path,
          line: input.line,
        },
      });
    }
    if (path === "comments/delete") return Response.json({ data: { deleted: true } });
    if (path === "comments/list") {
      if (state === "olderfail") return Response.json({ code: "UNAVAILABLE" }, { status: 503 });
      return Response.json({
        data: {
          items: [
            {
              id: "c3000000-0000-4000-8000-000000000001",
              author: { id: FIXTURE_PEOPLE.jana, name: "Jana Probe", avatarHash: null },
              createdAt: "2026-11-01T10:00:00.000Z",
              body: "Ein älterer Kommentar zur Zeile 5.",
              parentId: null,
              path: "code.ts",
              line: 5,
            },
          ],
          nextBefore: null,
          total: 4,
        },
      });
    }
    if (path === "policy/preview") {
      const revision = body && typeof body === "object" && "revision" in body ? body.revision : null;
      if (state === "conflict" && revision !== 9)
        return Response.json({ code: "CONFLICT", message: "Code policy changed." }, { status: 409 });
      return Response.json({
        data: {
          revision: state === "conflict" ? 9 : 7,
          total: 3,
          items: [
            { codeId: "c_woche", title: "Wochenbericht Vertrieb", rows: ["silent_shared"], reason: "policy_changed" },
            { codeId: "c_liefer", title: "Lieferschein bei Abschluss", rows: ["silent_shared"], reason: "policy_changed" },
            { codeId: "c_rechn", title: "Rechnungen an die Buchhaltung", rows: ["silent_shared"], reason: "policy_changed" },
          ],
          nextCursor: null,
          owners: { c_woche: "Lea Muster", c_liefer: "Tom Beispiel", c_rechn: null },
        },
      });
    }
    if (path === "policy/update") {
      if (state === "savefail" && !requests.some((request) => request.path === "policy/update" && request !== requests.at(-1)))
        return Response.json({ code: "BAD_INPUT", message: "Policy group not found." }, { status: 400 });
      if (state === "lost") return Response.json({ code: "UNAVAILABLE", message: "Gateway timeout" }, { status: 504 });
      const definition = body && typeof body === "object" && "definition" in body ? body.definition : null;
      return Response.json({
        data: {
          policy: { revision: 8, definition, updatedBy: user.id, updatedAt: "2026-11-01T12:20:00.000Z" },
          pauseJobId: "aa000000-0000-4000-8000-000000000001",
        },
      });
    }
    if (path === "policy/read") {
      // Another admin saved "Nicht rückgängig: Automatisch" in the meantime.
      const data = fixtureData();
      const policy = data.policy !== null && data.policy !== "failed" && data.policy !== "missing" ? data.policy.policy : null;
      if (!policy) return Response.json({ code: "UNAVAILABLE" }, { status: 503 });
      const rules = policy.definition.rules.map((rule) =>
        rule.groupId === null && rule.row === "internet" ? { ...rule, value: "automatic" as const } : rule,
      );
      return Response.json({ data: { policy: { ...policy, revision: 9, definition: { preset: "custom", rules } } } });
    }
    return Response.json({ code: "NOT_FOUND", message: "Synthetic fixture: not available" }, { status: 404 });
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    async fetch(request) {
      const url = new URL(request.url);
      const shellAsset = adminShellAsset(url.pathname);
      if (shellAsset) return shellAsset;
      if (url.pathname === "/fixture.js") return new Response(script, { headers: { "Content-Type": "text/javascript" } });
      if (url.pathname.startsWith("/public/")) {
        const path = resolve(root, `.${url.pathname}`);
        return path.startsWith(`${publicDir}/`) ? new Response(Bun.file(path)) : new Response(null, { status: 404 });
      }
      if (
        url.pathname === "/api/code/cleanup" ||
        url.pathname.startsWith("/api/code/admin/") ||
        url.pathname === "/api/code/authoring/database/delete"
      )
        return api(request, url);
      if (url.pathname.startsWith("/api/")) return Response.json({ message: "Synthetic fixture: service unavailable" }, { status: 503 });
      return pages.fetch(request);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/admin/code`,
    requests,
    reset() {
      requests.length = 0;
      decisions.clear();
    },
    close() {
      server.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

if (import.meta.main) {
  const fixture = await codeAreaBrowserFixture({ port: Number(Bun.argv[2] ?? 0) });
  console.log(fixture.url);
}
