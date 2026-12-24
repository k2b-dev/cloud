import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import type { SpaceItemClaim } from "@/contracts";
import { registerSsrTestPlugin } from "../../../../../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "spaces-claim-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: ClaimAvatar } = await import("./ClaimAvatar");
const { LocaleProvider } = await import("@k2b/ui");

const me = "33333333-3333-4333-8333-333333333333";
const other = "44444444-4444-4444-8444-444444444444";
const claimedAt = "2026-09-26T08:00:00.000Z";
const ownClaim: SpaceItemClaim = {
  id: "55555555-5555-4555-8555-555555555555",
  actor: { kind: "user", id: me },
  displayName: "Valentin Kolb",
  avatarHash: "abc",
  claimedAt,
};
const otherClaim: SpaceItemClaim = { ...ownClaim, actor: { kind: "user", id: other }, displayName: "Mira Beck", avatarHash: null };
const botClaim: SpaceItemClaim = {
  ...ownClaim,
  actor: { kind: "service_account", id: other },
  displayName: "Task worker",
  avatarHash: null,
};

const withLocale = (locale: string, render: () => JSX.Element) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return render();
      },
    }),
  );
const avatar = (props: Partial<Parameters<typeof ClaimAvatar>[0]>, locale = "en") =>
  withLocale(locale, () => createComponent(ClaimAvatar, { claim: otherClaim, currentUserId: me, ...props }));

describe("Spaces claim controls", () => {
  test("shows the holder's avatar identically for people and service accounts", () => {
    const person = avatar({});
    expect(person).toContain("data-spaces-claim-badge");
    expect(person).toContain('title="Mira Beck is on it"');
    expect(person).toContain('aria-label="Mira Beck is on it"');
    // The success ring and gap lie inside the avatar, which keeps the assignees' size.
    expect(person).toContain('data-size="xs"');
    expect(person).toContain('class="k2b-avatar "');
    expect(person).toContain('data-ring="success"');
    expect(person).not.toContain("border-2");
    expect(person).toContain("MB");
    expect(person).not.toContain("<img");

    const picture = avatar({ claim: { ...otherClaim, avatarHash: "rev1" } });
    expect(picture).toContain(`<img src="/api/accounts/users/${other}/avatar?rev=rev1"`);

    const bot = avatar({ claim: botClaim });
    // A service account shows its robot in a square, never a bare icon.
    expect(bot).toContain(`<img src="/api/accounts/users/${other}/avatar"`);
    expect(bot).toContain('data-shape="square"');
    expect(bot).toContain('title="Task worker is on it"');

    const own = avatar({ claim: ownClaim }, "de");
    expect(own).toContain('data-own-claim="true"');
    expect(own).toContain('title="Du arbeitest daran"');
    expect(own).toContain('alt="Du arbeitest daran"');
  });

  test("draws the holder's initials from first and last name", () => {
    expect(avatar({ claim: { ...otherClaim, displayName: "Peter Fox" } })).toContain(">PF</span>");
  });
});
