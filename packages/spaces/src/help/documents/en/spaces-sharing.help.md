---
id: spaces-sharing
title: Share a Space and change settings
icon: ti ti-lock
description: Give people the right access level, change Space settings, and share calendar exports safely.
order: 130
kind: task
---

Give each person and group only the access they need in this Space.

## Open Space settings {icon="settings"}

:::steps
1. Open **…** in the page header.
2. Choose **Space settings**.
:::

The settings open as a page of their own. The Space's name in the page header returns you to the Space.

Four tabs sort the settings by what they change:

- **General** contains the shared name, description, and color. At its end, **Danger zone** deletes the Space permanently.
- **Workflow** contains the statuses, tags, and templates, and your own defaults for this Space. Your defaults apply immediately and only for you.
- **Integrations** contains the calendar feed, the wormholes, the GitHub token for link previews, and API keys. Only people with **Manage** access change wormholes, the token, and API keys.
- **Access** shows who has which access level. It is for people with **Manage** access.

When a form has a footer, review its count of changes and choose **Save changes**. Actions on a list, such as adding a status or revoking a key, save immediately after you confirm them. Access changes apply when you choose **Save** in **Edit access**.

## Choose the access level {icon="shield-lock"}

:::reference
- **View:** See the Space and its items. Change your personal defaults and copy the calendar feed.
- **Edit:** Also create and update items, comments, status, dates, and assignments. Change the Space details, tags, statuses, the automatic Kanban columns, and the column order.
- **Manage:** Also change wormholes, the GitHub token, access, API keys, the calendar export, and deletion.
:::

Everyone with access of their own, direct, through a group, or as a signed-in person, sees who has access and with which level under **Access** at the end of an item’s details. People who only open a public Space do not see that list.

## Give an integration or agent access {icon="key"}

Add its agent under **Space settings → Access**. The entry shows the account name and kind. With **Manage** access and an `admin` token scope, it can manage access through the API. A read-only token cannot change sharing.

To hand management over, give the new account **Manage** access first. Then lower or remove your own entry. An agent can remain as the only manager. You cannot remove the last manager; add another manager before trying again. Resource API keys do not count as managers and stay confined to their own Space.

## Give Code access to this Space {icon="code"}

Code of a mailbox or of another object runs as its service account. The service account gets access to a Space like a person. Only people with **Manage** access to the Space add it. When a Cloud administrator approves a Code version, that approval gives no access to your Space.

:::steps
1. Ask the person who writes the Code for its handle, for example `code-7k2q9m4xwt`.
2. Open **Space settings → Access** and choose **Edit access**.
3. Under **Service accounts**, choose **Add service account** and paste the handle.
4. Choose **View** or **Edit**.
5. Choose **Save**.
:::

The service account now appears under **Service accounts**. The next run of the Code can use the Space. You can also paste the handle into the search for people. A name never finds a service account.

A service account gets **View** or **Edit**, never **Manage**. The access covers everything that the level allows, not only what the Code does today. Whoever edits the Code acts with this access. To end it, remove the service account and choose **Save**. After that, calls of the Code to this Space fail.

## Add a GitHub token {icon="brand-github"}

The GitHub token is optional and belongs to one Space. Spaces stores it encrypted and uses it only to preview GitHub links on items of this Space. Spaces never shows the token again.

Prefer a fine-grained token that can only read issues and pull requests of the repositories that the Space works on. Remove the token when you no longer need it.

## Share a calendar export {icon="calendar-share"}

Use the calendar export when people need scheduled work in an external calendar. **Copy iCal URL** appears only when the export is enabled.

:::warning Calendar links are access links
Anyone with the export URL can read the exported event details.
:::

:::steps
1. Open **…** in the page header.
2. Choose **Copy iCal URL**.
3. Add the copied URL as a subscription in your calendar app.
:::
