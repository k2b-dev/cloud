---
title: Ship Assistant Skills
navTitle: Assistant Skills
section: Platform services
order: 585
description: Ship app-owned Assistant Skills as Markdown files that Cloud installs, updates, and shows only to people who may open the app.
tags: [ai, assistant, skills, markdown, agents]
updated: 2026-12-30
---

# Ship Assistant Skills

An application can teach Assistant how to work with it. It ships each Skill as
a `SKILL.md` file with optional Markdown references. Cloud installs the Skill
when the app registers, updates it when a new release changes the content, and
offers it only to people who may open the app.

Built-in apps and third-party apps use the same contract. No Cloud release or
repository change is needed to add, change, or remove an app's Skills.

| The application owns | Cloud owns |
| --- | --- |
| Skill content, names, and descriptions | Validation, bundling, and delivery |
| Which Skills it ships in a release | Installing, updating, and tombstones |
| Who may open the app (`nav.requiresRoles`, `adminHref`) | Access, availability, and the Assistant catalog |
| Capabilities the Skill names | Administrator overrides, diff, and reset |

A Skill grants no permission. It tells Assistant which capabilities to use and
how; every capability still authorizes the actor.

## Keep Skills in one module

Put the declaration in `src/skills.ts` and one folder per Skill below
`src/skills/`. The folder name is the Skill name:

```text
src/
├── skills.ts
└── skills/
    └── inventory-counting/
        ├── SKILL.md
        └── references/
            └── count-sheets.md
```

Cloud does not scan the filesystem. Import every file with
`with { type: "text" }` and list it explicitly. The build bundles
the text into the app image, so a running app never reads Skill files from
disk.

```ts
// src/skills.ts
import { skill } from "@k2b/cloud";
import inventoryCounting from "./skills/inventory-counting/SKILL.md" with { type: "text" };
import countSheets from "./skills/inventory-counting/references/count-sheets.md" with { type: "text" };

export const SKILLS = [
  skill({
    markdown: inventoryCounting,
    references: { "references/count-sheets.md": countSheets },
  }),
];
```

Pass the list to `defineApp`, next to the app's notifications:

```ts
// src/config.ts
import { defineApp } from "@k2b/cloud";
import { SKILLS } from "./skills";

export const app = defineApp({
  id: "inventory",
  name: "Inventory",
  // …
  skills: SKILLS,
});
```

TypeScript needs a module declaration for Markdown imports. A Cloud monorepo
app includes `packages/cloud/src/types/*.d.ts`; a standalone app can declare it
once:

```ts
declare module "*.md" {
  const content: string;
  export default content;
}
```

## Write a Skill

`SKILL.md` uses the same format that people import in **Assistant settings >
Skills**: YAML frontmatter with `name` and `description`, then the Markdown
instructions. See
[Reuse shared Skills](/en/docs/ai/files-projects-and-personalization#reuse-shared-skills)
for the format and how Assistant discovers and loads Skills.

```md
---
name: inventory-counting
description: Use for stock counts in Cloud Inventory: planning a count, recording counted quantities, and explaining differences. Load it whenever a request involves a stock count, a count sheet, or a quantity difference.
---

# Count stock in Inventory

Find the location with `inventory.location.list` before counting. …

For printed count sheets, read [Count sheets](references/count-sheets.md).
```

The description tells Assistant when to load the Skill. Say what the Skill is
for and when to load it. Name app operations by their qualified capability ID,
such as `inventory.location.list`, so Assistant can load them without searching.

List the few operations that most requests need in `load-tools`.
`load_skill` loads them with the instructions, which saves Assistant a model
round on every simple request. Each one still requires the person's normal
access, and a chat's tool scope still applies. Keep the
list short: every loaded operation adds its schema to each later model request.

```md
---
name: inventory-counting
description: Use for stock counts in Cloud Inventory …
load-tools:
  - inventory.location.list
  - inventory.count.record
---
```

Link references relatively, as `references/<file>.md`. The links work in the
checkout. Cloud stores links as written and mounts them in loaded instructions
as `/skills/<name>/references/<file>.md`. Stored and exported `SKILL.md` files
keep relative links. Assistant reads a reference only when the instructions
send it there.

`skill()` validates the Skill when the app starts. A wrong Skill stops the
start with an error that names it:

| Rule | Limit |
| --- | --- |
| `name` | Lowercase letters, numbers, and single hyphens; at most 64 characters; unique within the app |
| `description` | 1 to 1,024 characters |
| Instructions | At most 100,000 characters and 500 lines |
| References | Paths `references/<file>.md`; at most 50 files, 100,000 characters each, 1,000,000 together |
| Mentioned references | Every `references/<file>.md` the instructions mention must be declared |
| `load-tools` | Optional; 1 to 25 unique capability IDs or built-in tool names |
| Optional frontmatter | Any other field is kept and exported unchanged; JSON-representable values, at most 20,000 characters |
| All Skills of one app | Their catalog lines (`- name: description`) fit the 8,000-character Assistant catalog |

The last rule exists because Assistant sees the name and description of every
Skill it may use in each turn. One app cannot fill that catalog on its own.

Gustav shows the registered app icon next to an app Skill. For a personal
Skill, choose a symbol in its editor and save the change with the other
fields. The choice travels in the optional `cloud-icon` field in
`SKILL.md` (for example, `cloud-icon: mail`). Choosing the default symbol
removes the field. The Skills tab counts the entries that match the search,
including app Skills and Skills shared with the person.

Set `disable-model-invocation: true` in the frontmatter to keep a Skill out of
the model catalog and `search_skills`. People can still select it with `/`.
Assistant can reload a selected Skill by its attached ID in later turns;
loading it by name is refused. This setting controls discovery, not access;
a Skill ID from another source, such as the `ai.skills.list` capability, still loads.

## Updates follow the content

There is no version number. Cloud compares a hash of the complete content: name,
description, instructions, optional frontmatter, and every reference. When a
release changes any of it, the next start of the app updates the installed
Skill. Personal **Enabled** settings, access, the Skill ID, and chats that
already loaded the Skill stay as they are; a chat that loaded the Skill keeps
that revision for the rest of the turn.

The app publishes its Skills with its registration. During a rolling update, the most recently
started instance decides the content. Core installs and updates the Skills in
the background; it never runs app code. Successful publication is remembered by
content hash, so with Core 0.68 or later unchanged heartbeats do not write the
catalog again. Missing schemas and failed writes remain retryable. The publisher of the advertised
hash checks for its catalog on its own heartbeat; a missing catalog produces
a warning and is republished without requiring a restart.

Core keeps the catalog hash advertised in the observed registry, regardless of
publication age. Other hashes and catalogs of removed apps receive one day of
grace. An older replica taking over republishes its catalog before advertising
it. Publication clears pending deletion in the same transaction. This removes
catalog sources only. Installed Skills, administrator changes, and deletion
markers remain intact. Unavailable apps are excluded from Skill discovery.
See [upgrade behavior and automatic legacy renewals](/en/docs/operations/scaling-and-shutdown#upgrade-skill-publication)
when an application upgrades before Core.

To rename a Skill, ship it under the new name. The old one becomes unavailable
and an administrator can delete it.

## Who can use an app Skill

An app Skill is offered to a person who may open the app, according to its access declaration or legacy navigation audience:

- `nav.requiresRoles` limits the Skills like the navigation; `guest` admits
  guests. A Skill of an app with `requiresRoles: ["user"]` is not offered to
  guests.
- An app reached only through the admin area, with `adminHref` and no own
  `nav`, offers its Skills to administrators.
- Without either declaration, everyone who is signed in can use them.

Cloud installs each new app Skill with `read` access for all signed-in
accounts, within this audience. The exception is an account of a person that has
rights of its own. It reads an app Skill only after somebody shares that Skill with it.

An administrator can still give a specific person, group, or service account
access. Such a grant does not depend on the app's audience. Cloud refuses it
with `403` for two sorts of accounts:

- **An account of a person that has rights of its own**, unless its owner manages the
  Skill through a grant. Being an administrator is not enough. See
  [Share a Skill with a service account of a person](/en/docs/ai/files-projects-and-personalization#share-a-skill-with-a-service-account-of-a-person).
- **The account with which an app itself signs in.** It reads an app Skill through the
  audience, or through a Project that contains the Skill and is shared with the account.
  To close the Skill to it, remove the access for all signed-in accounts from the Skill,
  and the account from the Project.

Like every Skill, an app Skill can be turned off personally.

A Skill does not need a user. A service account without a user
with kind `standalone` or `agent` counts as signed in but has no roles: it can
use the Skills of apps without either declaration, and other app Skills only through a direct grant. Its
credential must allow at least `read`; write and administration also require
the corresponding scope and grant. App-prefixed scopes also permit app Skill
reads. Resource-bound credentials, such as the API key of a Space, can read the
Skills of every app they may enter, not only of the app that owns the object. With
an app-prefixed scope, such as `spaces:read`, a key enters only that app. Each read
requires app access and one of these grants: a Skill grant with the account of the key,
the audience of an app that is open to every signed-in caller, or access to a Project
that contains the Skill. The Project counts for the same apps as the audience. Broker
access allows reads only. It opens neither the Project itself nor Skills of people.
The key of an object uses a Skill of a person when it is shared with its account, with
`write` at most. The account with which an app itself signs in never does. Skill HTTP
management requires a user-backed actor and Core app access; see
[Skill access](/en/docs/ai/files-projects-and-personalization#reuse-shared-skills).

When the app is stopped or removed, Cloud keeps its Skills but no longer offers
them. They do not appear in Assistant, cannot be loaded, and their reference
files are not readable. They return when the app registers again. The same
applies to a Skill the app no longer ships.

## Administrators can override an app Skill

**Administration > AI Skills** shows the source of every Skill, such as
**From app Inventory**, and its state:

| State | Meaning |
| --- | --- |
| **Current** | The content is the app's version. |
| **Customized** | An administrator changed the Skill. The app has not shipped new content since. |
| **App update available** | The Skill is customized and the app ships different content. |
| **App not available** | The app is stopped, removed, or no longer ships this Skill. |

App Skills ship with read access only. To change one, an administrator gives
themselves or another person write access under **Permissions** and edits it in
**Assistant settings > Skills**. Cloud keeps the change; app updates no longer
replace it. **Compare with app version** shows the differences, and **Reset to
app version** replaces the content with the app's version and lets later
updates apply again.

Deleting an app Skill is permanent across restarts: Cloud does not install it
again. **Restore** under **App Skills not installed** installs it again from
the app's version.

When a Skill with the same name already exists, Cloud does not install the app
Skill and never changes the existing one. The administration page lists it as
**Name in use**. An administrator can either take over the existing Skill for
the app with **Use existing Skill**, which keeps its content as a customization,
or rename or delete the other Skill and then select **Install**.

The same actions are available through the CLI:

```bash
cld admin ai skills list
cld admin ai skills reset <skill-id> --revision <revision> --app-version <app-version> --yes
cld admin ai skills restore <app-id> <name> --yes
cld admin ai skills adopt <app-id> <name> --yes
```

`list` shows each Skill's `revision` and `appVersion`. A reset applies only the
app version you name, so content the app publishes after your review is never
applied unseen; the command then fails and you compare again.

## Test a Skill

Test the declaration like other app code. Importing `SKILLS` runs the same
validation as the app start:

```ts
import { expect, test } from "bun:test";
import { SKILLS } from "./skills";

test("ships the counting Skill with its count sheet", () => {
  const counting = SKILLS.find((entry) => entry.name === "inventory-counting");
  expect(counting?.references.map((reference) => reference.path)).toEqual(["references/count-sheets.md"]);
  expect(counting?.instructions).toContain("inventory.location.list");
});
```

Check that every capability ID the Skill names exists and that Assistant can
complete the workflow with a person's normal access. For `load-tools`, compile
the app's manifest and compare:

```ts
import { aiSkillLoadTools } from "@k2b/cloud/ai";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { inventoryCapabilities } from "./capabilities";

test("Skills load only declared capabilities", () => {
  const manifest = compileCapabilityManifest("inventory", inventoryCapabilities);
  const declared = [...manifest.queries, ...manifest.actions].map((operation) => `inventory.${operation.localId}`);
  for (const skill of SKILLS) for (const name of aiSkillLoadTools(skill.extraFrontmatter)) expect(declared).toContain(name);
});
```
