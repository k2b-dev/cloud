---
title: Automate Venues
navTitle: Automation
section: Everyday
order: 202
description: Create a venue privately, inspect shifts, and connect schedules and public status to other applications.
tags: [venues, automation, cli, shifts, capabilities, public-pages]
updated: 2026-12-13
---

# Automate Venues

Use the [CLI](#automate-venues-from-the-terminal) for scripts,
[capabilities](#capability-action-targets) for agents and other applications,
and the [HTTP reference](/en/apps/venue/api) for routes and request schemas.

## Automate Venues from the terminal

Replace `work` with your signed-in [Cloud CLI](/en/docs/operations/cli-administration)
profile. Install the module if needed with `cld --profile work plugins install venue`.
Start with read access. Replace `Cafe01` with an ID from the first result.

```bash
cld --profile work --json venue list
cld --profile work --json venue get Cafe01
cld --profile work --json venue shifts list Cafe01
```

`list` reads every page of accessible venues. Use a six-character ID, exact
slug, or exact name. Ambiguous matches list candidate IDs. The dashboard
from `get` includes the venue and schedule. In the shift list, check
`items` for the template and date. A weekly template has `date: null`.

For a venue with `publicEnabled: true`, run
`cld --profile work --json venue status Cafe01` to see what visitors can read.
A disabled page returns 404. Use `get` for the internal schedule.

### Create a venue with its public page off

Use a personal account to create a venue. This command gives you Admin
access to the new venue. Keep `--private` to prevent immediate
publication. Choose a unique slug and the time zone of the place.

```bash
cld --profile work --json venue create --name "Practice desk" --slug practice-desk --timezone Europe/Berlin --private
```

Check for `publicEnabled: false` and open the returned `permalink` to
[preview opening hours](/en/apps/venue/guide#preview-opening-hours).
If the slug is taken, change it and retry. For HTTP creation, explicitly
send `publicEnabled: false`. Omitting it enables the public page.

## Plan a one-off shift through the API

With Admin access, [create a shift](/en/apps/venue/api?op=POST+%2Fvenues%2F%7Bid%7D%2Ftemplates).
Supply `title`, `startTime`, and `endTime`. Set `date` to a day from today through
366 days ahead in the venue's time zone, using `YYYY-MM-DD`. Omit `weekday` or match
the date. A weekly shift needs `weekday` (Sunday is 0) and an absent or null
`date`. The [batch operation](/en/apps/venue/api?op=POST+%2Fvenues%2F%7Bid%7D%2Ftemplates%2Fbatch)
creates up to seven templates of either kind together or none.

A [template update](/en/apps/venue/api?op=PATCH+%2Fvenues%2F%7Bid%7D%2Ftemplates%2F%7BresourceId%7D)
replaces the settings. Keep the date on a one-off. A new
date must meet the same limits, but keeping an old date allows past edits.
You cannot change between weekly and one-off. Paused (`active: false`) and
deleted templates produce no slots.

The dashboard lists weekly shifts in `templates` along with one-offs from seven
days ago through 366 days ahead. Use `slots` for the requested calendar range,
including older dates. For a one-off,
`POST /api/venue/venues/{id}/templates/{templateId}/signup-weeks` accepts only
its own date.
Check the returned sign-ups even on HTTP 201. Full or already assigned dates
are skipped, so the list can be empty.

## Capability action targets

Use the `venue.` prefix. Start with `venue.list` for grants and IDs.
`venue.search` also finds public venues. Use `venue.status` for opening times.
`feedback.summary` returns 30 days of ratings without comments and requires
Staff or Admin access.

1. Call `shift.list` with `venueId` and optionally `startDate` and `days`
   (1–31, default 14). It omits participant identities. Narrow the date range
   if more than 100 active templates match.
2. Pass the returned `venueId`, `templateId`, and `date` together to
   `shift.read`. Both Queries return `recurring: true` for weekly shifts.
3. To take that shift, send `target: { type: "venue.venue", id: venueId }`
   beside `input: { templateId, date }` to `assignment.signup`. Verify with
   `assignment.mine`.

All three assignment Actions need a person, the same venue target format,
and an idempotency key. Reuse the key for retries of the same request.
Chat and MCP use the flat field `venue`. Review and execution check that
the template or assignment belongs to the target.

- Both sign-up Actions require Staff or Admin access and the corresponding
  sign-up mode. For `assignment.signup_free`, pass `startsAt` and `endsAt` with
  time zone offsets for at most 24 hours within the next year.
- `assignment.cancel` takes your own `assignmentId` from `assignment.mine`.
  Read access suffices. Cancellation releases the place. Admins can remove
  others through the workspace or CLI.

## Integrate public pages and calendars

Use `cld --profile work --json venue sections list Cafe01` to check visibility.
Read access returns public sections only. Staff and admins also see drafts.
Only admins can edit. `cld --profile work venue sections update` changes only
supplied fields, so a title edit keeps a draft hidden. See
`cld --profile work venue help` and each command's `--help` before making changes.

These operations require the workspace or HTTP API.

| Task | Request |
| --- | --- |
| Preview a disabled page as admin | [Public preview](/en/apps/venue/api?op=GET+%2Fvenues%2F%7Bid%7D%2Fpublic-preview) returns public status including `upcomingExceptions` for today and the next 29 days. |
| Reorder sections as admin | [Set section order](/en/apps/venue/api?op=PUT+%2Fvenues%2F%7Bid%7D%2Fsections%2Forder) takes every ID once in `sectionIds`. Missing or repeated IDs return 400, foreign IDs 404. The order stays unchanged on failure. |
| Read ratings with comments | As Staff or Admin, set `includeFeedbackEntries=true` and `feedbackComments=true` on the dashboard. Counts still cover all ratings. |
| Renew your personal calendar | [Renewal](/en/apps/venue/api?op=POST+%2Fcalendar%2Fmy%2Frenew) invalidates the old URL immediately (404). [Subscribe again](/en/apps/venue/guide#take-or-leave-a-shift) with the new URL. |

Older section links at `/app/venue/{id}/public-sections/{sectionId}` lead admins
to `/app/venue/{id}/public?section={sectionId}` and others to the schedule.

### Handle public content errors

- Invalid links return 400 with a path such as `content.links.1.href`.
  Use `https:`, `http:`, `mailto:`, `tel:`, or a local path starting with
  a single `/`. A bare domain such as `www.example.org` fails.
- HTTP 422 with `PUBLIC_SECTION_LIMIT` or `MENU_ITEM_LIMIT` means the change
  would exceed 12 sections or 60 menu items, including drafts.
- Check [image privacy](/en/apps/venue/guide#menu-images-and-image-privacy)
  before uploading. Logos and banners stay inline. New menu images become
  public object URLs. Existing inline menu images migrate on save when storage
  is available. Reads leave them alone.
- For `MENU_IMAGE_INVALID` (422), check the type, size, and bytes, or use a
  stored image URL from this venue. Unchanged items can retain older external
  URLs. For `MALFORMED_IMAGE` (422), replace the damaged file. If you see
  `storage_not_configured` (503), [connect storage](/en/apps/venue#deployment-requirements)
  or save without new images. The failed request saved nothing.
