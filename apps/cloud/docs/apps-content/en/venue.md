---
title: Venues
navTitle: Venues
section: Everyday
order: 200
description: Plan shifts for a staffed place, show visitors when it opens, and collect feedback.
tags: [venues, shifts, schedules, public-pages]
updated: 2026-12-31
---

# Venues

Use Venues for a service desk, café, or other place where opening hours may
depend on who signs up. Each venue has its own schedule, team, and public page.

Start with the [user guide](/en/apps/venue/guide#use-venues) to find a staffing
gap without taking a shift. To set up a new venue without publishing it, use
[Automation](/en/apps/venue/automation#create-a-venue-with-its-public-page-off).
**New venue** in the app turns the public page on at creation.

## Understand the Venues model

| Use | For |
| --- | --- |
| Opening hours | Weekly times when visitors can come in |
| Exception | A closed day or special hours on a particular date |
| Shift | A weekly or one-off time slot with a staffing target |
| Assignment | One person's commitment to a shift or a time they added themselves |
| Public page | Opening status, notices, menus, links, and optional anonymous feedback |

An exception changes opening hours. It creates no shifts. Taking a shift can
change the public status if the venue opens when staffed.

## How Venues fits Cloud

Cloud controls access to the schedule and sends
[shift notifications](/en/apps/venue/guide#notifications). The **Venue today**
widget on your [Dashboard](/en/apps/dashboard) shows opening status, staffing
gaps, and your next shift for the first venue you can read in alphabetical
order. Visitors need no Cloud account to see a public page.

## Related developer documentation

See [Venues automation](/en/apps/venue/automation) for CLI commands and
capabilities, the [HTTP reference](/en/apps/venue/api) for request schemas,
and [dashboard widgets](/en/docs/platform/dashboard-widgets),
[resource authorization](/en/docs/identity/authorization), and
[service accounts of an object](/en/docs/identity/resource-api-keys) for shared contracts.

## Deployment requirements

See [Deployment requirements](/en/docs/operations/deployment-requirements)
for prerequisites and functional checks. Connect the
[object store](/en/docs/platform/object-store) under **Administration → Storage**
for new menu images. Pending deletions wait in `venue.menu_image_cleanup`
until storage is available.

The `venue:shift-notices` scheduler runs every 15 minutes on NATS, catches up
once after downtime, and scans the next 24 hours in batches of 100 venues
and sign-ups. It needs no additional configuration. Idempotency keys prevent
duplicate notices for the same sign-up or shift occurrence. Venues logs any
failure to send a cancellation notice.

At startup, Venues adds the optional shift date, weekday constraint, and index.
Existing shifts stay weekly with `date: null`. **Older releases treat one-off
shifts as weekly.** Before rolling back to such a release, pause or remove
one-off shifts or restore the pre-upgrade database.
