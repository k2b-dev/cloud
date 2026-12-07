---
title: Project timeline template Code
navTitle: Project timeline Code
section: Operations
order: 556
description: Enable a read-only project timeline for a configured group of base readers.
tags: [grids, templates, code]
updated: 2026-12-07
---

# Project timeline template Code

New project-planning bases save an inactive, owner-bound Code project with a
**Project timeline** page. The manager configures its group, grants the Code
account Read access to the base, approves and activates it explicitly.
Visitors also need Read access to the base. Creation and archive import do not
grant access or activate Code. Existing bases retain their stored source;
there is no migration.

The page only reads. Project, task and dependency queries each read at most
50 rows per page, with paging. Revoking the Code account's grant stops later
reads. Unexpected failures return an HTML page with status 500; deploy Core,
checker and runner with the [HTML status contract](/en/docs/operations/code-checker#html-error-responses-and-run-counts)
before checking this source.

See [Project planning template](/en/docs/reference/grids-v2-templates#project-planning-template)
for the timeline's scope and limitations. No service, worker or setting is added.
