---
title: Inventory template Code
navTitle: Inventory template Code
section: Operations
order: 553
description: Enable borrower and return-desk pages with explicit Code access.
tags: [grids, templates, code]
updated: 2026-12-07
---

# Inventory template Code

New inventory bases can install a checked, inactive Code project using the same
owner-installation contract as invoice bases. Existing bases keep their stored
source. No migration, automatic activation or extra grant is performed.

Managers configure the two page audiences independently, grant the Code account
Edit access, review the version and activate it. A revoked grant stops subsequent
reads and writes. The borrower page uses the signed-in visitor's ID; return-desk
access is separate. The borrower page explicitly shares Code-read data only with
its configured group and requires administrator approval; borrowers do not need
base access. Return-desk visitors also need Read access to the base. Existing
projects retain their source until a manager submits and approves a new version.
See [Inventory template](/en/docs/reference/grids-v2-templates#inventory-template)
for the setup and archive contract.

This release also adds bounded filters and reference titles to the public
`grids.v2.records.list` capability. Regenerate a project's SDK before using these
fields. The permission-aware record page service owns filtering, counting and
pagination. No new environment variable or background worker is required.
