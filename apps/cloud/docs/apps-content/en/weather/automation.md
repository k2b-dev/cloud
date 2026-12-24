---
title: Automate Weather
navTitle: Automation
section: Everyday
order: 242
description: Query a forecast by coordinates, find a city, and work with personal saved locations.
tags: [weather, automation, cli, capabilities]
updated: 2026-12-13
---

# Automate Weather

## Automate Weather from the terminal

Weather uses the [Cloud CLI](/en/docs/operations/cli-administration)
`capabilities` plugin. There is no dedicated `cld weather` module.
Replace `work` with your signed-in profile. If needed, install the plugin
with `cld --profile work plugins install capabilities`.

Start with Berlin's coordinates. This Query works with a user or service
account and saves nothing.

```bash
cld --profile work --json capabilities query weather forecast.get \
  --input '{"source":{"kind":"coordinates","lat":52.52,"lon":13.405}}'
```

Read `current`, `hourly` (up to 12 hours), and `daily` (up to seven days)
in the returned data. Use `forecast.current` with the same input for current
conditions alone. Temperatures are in °C, wind speeds in km/h, and
precipitation in mm.

## Find a city without saving it

Use Core's `address.autocomplete` in place of the retired `weather.city.search`.

```bash
cld --profile work --json capabilities query core address.autocomplete \
  --input '{"text":"Ulm","type":"city","countryCode":"DE"}'
```

Check `stateRegion` in the returned `suggestions` to identify the right city.
Copy its `point.lat` and `point.lon` into the forecast example and keep the
provider attribution.
Uncached searches consume the Cloud's geo budget. If search is unavailable,
follow the recovery details in the error or use known coordinates.

## Read your saved places

Use a profile acting for the person who saved the places. A service account
acting on its own cannot read or change them.

```bash
cld --profile work --json capabilities query weather location.list --input '{"limit":10}'
cld --profile work --json capabilities query weather current --input '{}'
```

The list returns IDs and coordinates. For another page, pass
`page.nextCursor` as `cursor` with the same limit. The `current` Query summarizes up
to seven saved places and gives the total. A place with `current: null`
has no reading available.

Use `location.search` to filter by name or state and `location.read` with
`id` to read one place. For a saved forecast, replace `PLACE_ID` with a
returned ID.

```bash
cld --profile work --json capabilities query weather forecast.get \
  --input '{"source":{"kind":"saved","locationId":"PLACE_ID"}}'
```

## Capability action targets

Both Actions require an idempotency key. Reuse it only when retrying the
same request.

- `weather.location.create` acts on the application. Supply `name`, `lat`, and
  `lon`. For a Core suggestion, copy `city` to `name`, `stateRegion` to `state`
  when available, and keep `provenance`.
- `weather.location.delete` permanently removes one place owned by the current
  user. Pass its `weather.location` reference as the target and `{}` as input.
  Chat and MCP use the flat field `location`. The `locationId` field belongs
  to a saved forecast source.

Inspect live schemas and safety metadata with
`cld --profile work --json capabilities catalog`. Follow `page.nextCursor` with
`--cursor` if needed. See the [HTTP reference](/en/apps/weather/api) for
Weather routes.

## Replace an unreadable Weather setting

Only a Cloud administrator can update settings. To replace an unreadable
value deliberately, send `PUT /api/weather/admin/settings` with an `updates`
object and a `replaceUnreadable` array. Every listed key must belong to Weather
and have a new value in `updates`. For example, the following replaces the
stored default latitude.

```json
{"updates":{"weather.default_lat":"48.401082"},"replaceUnreadable":["weather.default_lat"]}
```
