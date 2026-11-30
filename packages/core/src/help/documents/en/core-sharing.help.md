---
id: core-sharing
kind: reference
title: Share access
icon: ti ti-lock-access
description: Who may view, edit or manage an object, and how the service accounts of code are added.
updated: 2026-11-30
order: 113
---

Every shared object has an **Access** dialog, such as a space, a notebook or a mailbox. It shows who has access, and nothing applies before **Save**.

## Levels {icon="lock-access"}

:::reference
- **View:** sees the content.
- **Edit:** adds and changes content.
- **Manage:** also changes settings and access. At least one entry keeps this level, so the last one can be neither lowered nor removed.
:::

Some apps offer further levels, such as Mail with "View assigned only". In a row's menu, each level says what it allows.

## Add people, groups and agents {icon="users"}

Search the field at the top by name, email or group. Choose the level beside the field before adding. An agent is an account without a person that an administrator creates. It gets only what you give it here.

## Service accounts of code {icon="code"}

Code runs as the service account of its object, such as "Code of Einkauf 2027". No search by name finds it. Add it by its exact handle, such as `code-7k2q9m4xwt`; the code page shows the handle. A service account gets at most **Edit**. Whoever edits the code acts with this right, including everything the code does not call today.

## Inherited access {icon="corner-down-right"}

Some objects inherit access from what contains them. The dialog shows this access under "Inherited from …" read-only. Change it where the link leads.
