---
title: Notebooks
navTitle: Notebooks
section: Work
order: 120
description: Write shared notes and handbooks, organize pages, and read them in Book view.
tags: [notebooks, markdown, collaboration]
updated: 2026-12-21
---

# Notebooks

Keep meeting notes, decisions, research, and internal handbooks in Markdown.
People with Edit access write together; readers use **Book**, with a page tree,
search, and tags. Book still requires sign-in and notebook access.

Start with the [user guide](/en/apps/notebooks/guide#create-your-first-note) to
write a page and read it in Book. Use [Automation](/en/apps/notebooks/automation)
for the CLI, agents, and feat/code.

## Understand the Notebooks model

| Part | What it means for your work |
| --- | --- |
| Notebook | One access boundary for notes, files, settings, and exports |
| Note | A Markdown page in the notebook's tree; its first heading supplies its title |
| Passage comment | A discussion attached to selected text in a note |
| Link and tag | Connections and labels parsed from the note's content |
| Named data | Visible Markdown properties, tables, or lists used by queries and charts |
| Saved version | A recovery snapshot that can include several contributors |

Create a separate notebook when the audience changes. Notes and attachments
inherit the notebook's access. Queries read saved notes in that notebook;
they do not change notes or query other notebooks.

## How Notebooks fits Cloud

Link to related Cloud resources instead of copying their content. Attach files
from your device or a connected app such as [Files](/en/apps/filesv2).
**Edit with AI** opens an Assistant chat with the current page and discussion;
each proposed change still passes Notebooks' access checks.

Cloud supplies accounts and sharing. See the [access guide](/en/apps/notebooks/guide#share-a-notebook)
for View, Edit, and Manage, and the [automation guide](/en/apps/notebooks/automation#capability-action-targets)
for capability targets and concurrent edits.

## Related developer documentation

Use the [HTTP reference](/en/apps/notebooks/api) for request schemas,
[Notebooks automation capabilities](/en/docs/reference/notebooks-automation)
for event and action policies, and [resource authorization](/en/docs/identity/authorization)
for the shared access contract.

## Deployment requirements

Operators can find prerequisites, integrations, configuration, and functional
checks in [Deployment requirements](/en/docs/operations/deployment-requirements).
Snapshot networking is covered under [Operate S3 snapshots](/en/apps/notebooks/automation#operate-s3-snapshots).
