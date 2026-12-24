---
title: Weather
navTitle: Weather
section: Everyday
order: 240
description: Save German cities, compare forecasts, and check when rain is likely.
tags: [weather, forecasts, radar, widgets]
updated: 2026-12-13
---

# Weather

## Use Weather

Start with the [user guide](/en/apps/weather/guide#save-your-first-city)
to save a city and check the next 12 hours. Add **Weather** to your
[Dashboard](/en/apps/dashboard) for a quick look at several places, or
[open a display](/en/apps/weather/guide#open-a-display) for a shared screen.

## Understand the Weather model

Your saved locations belong to your account. Weather opens the first place
you saved. Select another under **Locations** to see its current conditions,
hourly outlook, and seven-day forecast. **Rain radar** shows all of Germany.

## How Weather fits Cloud

Core handles city search through Geoapify EU. Weather uses the coordinates
of the place you choose to get forecasts from Bright Sky. Saved places and
known coordinates still work when city search is unavailable.

You can also [read a forecast from the terminal](/en/apps/weather/automation#automate-weather-from-the-terminal)
or [manage saved places](/en/apps/weather/automation#capability-action-targets)
with your own account. See the [forecast request](/en/apps/weather/api?op=GET+%2F)
for the HTTP parameters.

## Related developer documentation

See [App capabilities](/en/docs/platform/capabilities),
[Application settings](/en/docs/platform/settings), and
[Dashboard widgets](/en/docs/platform/dashboard-widgets).

## Deployment requirements

Operators can check [deployment requirements](/en/docs/operations/deployment-requirements)
for forecast and city search dependencies. Administrators can
[replace an unreadable Weather setting](/en/apps/weather/automation#replace-an-unreadable-weather-setting).
