---
title: Booking template Code
navTitle: Booking template Code
section: Operations
order: 555
description: Enable a personal booking page with explicit Code access and a named time zone.
tags: [grids, templates, code]
updated: 2026-12-07
---

# Booking template Code

New appointment bases save an inactive, owner-bound Code project with a personal
booking page. The page explicitly shares Code-read data with its configured
group, without granting visitors base access, and requires administrator approval.
It lists only the visitor's own bookings. The manager sets its group, grants the Code
account Edit access to the base, obtains approval and activates it. Its time zone
defaults to the creator's or the Cloud's zone, matching the example data; the
manager can change the IANA zone in the source. Creation and archive
import grant no access and activate no Code. Existing bases keep their stored
source; this change performs no migration.

Grids continues to enforce the resource overlap rule at the write boundary.
The page uses bounded record queries and assigns the signed-in person. Revoking
the Code account's base grant stops later reads and writes. The page's unexpected
failure response uses the [HTML status contract](/en/docs/operations/code-checker#html-error-responses-and-run-counts):
deploy Core, checker and runner with that contract before checking this source.

See [Appointment planning template](/en/docs/reference/grids-v2-templates#appointment-planning-template)
for the page's scope and setup. No extra service, setting or worker is needed.
