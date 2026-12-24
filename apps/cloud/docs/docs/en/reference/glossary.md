---
title: Cloud glossary
navTitle: Glossary
section: Reference
order: 1245
description: Use one English and one German term for each Cloud product concept in interface text.
tags: [glossary, terminology, writing, english, german]
updated: 2026-12-24
---

# Cloud glossary

Use the term in this glossary for each product concept. Do not use the listed
synonyms. One term has one meaning in English and in German.

The glossary covers words that people read in Cloud: labels,
messages, and notifications. The developer vocabulary is in
[Vocabulary and statuses](/en/docs/reference/vocabulary-and-statuses).

## Access and identity

| English | German | Meaning | Not in English | Not in German |
| --- | --- | --- | --- | --- |
| access | Zugriff | What a person, group, or service account can do with a resource. Write “give access”, „Zugriff geben“. | `permission`, `permissions`, `rights`, `privilege`, `privileges`, `grant`, `grants`, `granted`, `granting` | `Berechtigung*`, `Zugriffsrecht*`, `Rechte`, `Rechten` |
| **View**, **Edit**, **Manage** | **Ansehen**, **Bearbeiten**, **Verwalten** | The shared access levels. Write “**Edit** access”, „Zugriff **Bearbeiten**“. An app with its own level labels quotes those labels. | `read access`, `write access`, `admin access`, `admin rights` | `Lesezugriff`, `Schreibzugriff`, `Adminzugriff`, `Leserecht*`, `Schreibrecht*`, `Adminrecht*`, `Administratorrecht*`, `Verwaltungsrecht*`, `Bearbeitungsrecht*` |
| administrator | Administration | The role that manages the Cloud installation in the admin area. A person with **Manage** access to one resource is not an administrator. | `admin`, `admins`, `sysadmin` | `Admin`, `Admins`, `Administrator`, `Administratoren`, `Administratorin*` |
| account | Konto | A person, an agent, or a service account. | — | `Account`, `Benutzerkonto*` |
| service account | Dienstkonto | The account that Code of a resource or an app runs as. It has no sign-in and no API key. | `service user`, `technical user`, `bot`, `bots` | `Servicekonto*`, `Service-Account*`, `Dienstaccount*`, `Bot`, `Bots` |
| agent | Agent | An account without a person that an administrator creates for programs. It signs in with an API key or an OAuth client. | — | — |
| handle | Kennung | The copyable identifier of a service account, such as code-7k2q9m4xwt. | — | `Handle` |
| sign in, sign out | anmelden, abmelden | Start or end a session. | `log in`, `log out`, `logged in`, `login`, `logon` | `einloggen`, `ausloggen`, `eingeloggt`, `ausgeloggt`, `Login` |
| API key | API Key | A secret that an integration uses instead of a password. | `API token`, `API tokens` | `API-Token*`, `API-Key*`, `API-Schlüssel*` |

The API and the CLI keep the technical name `service_account` for agents and
service accounts, such as `cld … --service-account`. Interface text
use the terms above.

## Sharing and work

| English | German | Meaning | Not in English | Not in German |
| --- | --- | --- | --- | --- |
| share, sharing | teilen, Freigabe | Give other people access to a resource. „Freigabe“ is the sharing area or one share. | — | `Zugriffsfreigabe*`, `Lesefreigabe*` |
| approve, approval | freigeben, Freigabe | A person confirms a change or a version before it takes effect, such as „Diese Version braucht die Freigabe des Cloud-Admins“. Name who approves, so the approval does not read as a share. | `sign off`, `sign-off` | — |
| claim | übernehmen | Take a task or a shift so that others see who works on it. Use „übernehmen“ only in this sense; for settings write „anwenden“ or „speichern“. | `pick up`, `grab` | `beanspruchen` |
| assign, assignee | zuweisen, zugewiesene Person | Make a person responsible for an item. In Spaces, a person's claim is the working state of one assignee. | — | — |
| notification | Benachrichtigung | A message from Cloud about a change or an event. | — | `Mitteilung*`, `Notification*` |

## Content

| English | German | Meaning | Not in English | Not in German |
| --- | --- | --- | --- | --- |
| app | App | A Cloud application such as Mail or Spaces. | `application`, `applications` | `Anwendung`, `Anwendungen`, `Applikation*` |
| public site | Webseite | An app-owned website on domains assigned to the app; visitors use its own session. | — | — |
| app domain | App-Domain | A host assigned to one app’s public site. | — | — |
| item | Element | A thing in an app, such as a note, a task, or a message. Name its type or its app. When neither is known, write “from an app”, „aus einer App“. | `Cloud resource`, `Cloud resources`, `Cloud element`, `Cloud elements` | `Cloud-Ressource*`, `Cloud-Element*` |
| delete | löschen | Destroy an object or move it to the trash. | — | — |
| remove | entfernen | Take an object out of a list, a group, or a link. The object continues to exist. | — | — |
| trash | Papierkorb | Deleted items wait here until Cloud deletes them permanently. | `bin`, `recycle bin`, `wastebasket` | `Mülleimer` |
| folder | Ordner | A container for files. Use “directory”, „Verzeichnis“ only for the user directory. | — | — |
| upload | hochladen | Copy a file from a device to Cloud. | — | `uploaden` |
| email | E-Mail | A message sent through an email address. Mail is the app. | `e-mail`, `e-mails` | `Email`, `Emails`, `eMail` |

## Interaction

| English | German | Meaning | Not in English | Not in German |
| --- | --- | --- | --- | --- |
| choose | wählen | Activate a button, menu item, tab, or option with a mouse, touch, or keyboard. | `click*`, `tap`, `taps`, `tapped` | `klick*`, `anklick*` |
| select | auswählen | Mark one or more items, for example with a checkbox. | — | — |
| press | drücken | Use a key on the keyboard. Write the key in bold: **Enter**. | — | — |

## Known interface conflicts

The interface still uses some terms against this glossary. These are the main
conflicts. Product text quotes these labels exactly until the interface changes, and
new interface text follows the glossary.

- Access tabs and columns in several apps say **Permissions**,
  **Berechtigungen**, or **Zugriffsrechte**.
- Role labels say **Admin**, and so does the English access level of an API
  key.
- Notebooks labels who can delete and lock notes **Everyone who can write**,
  **Alle mit Schreibrechten**, and **Admins only**, **Nur Admins**.
- The Assistant uses „Freigabe“ and „freigeben“ for approvals, for example
  **Freigabe erforderlich**, **Immer freigeben**, and **Gespeicherte
  Freigaben**.
- Spaces labels “take over a claim” **Übernehmen**, the same word as the claim,
  and “release a claim” **Übernahme freigeben**.
- The Mail editor labels “apply” **Übernehmen**.
- The Assistant, Chat, Spaces, and shared result cards still say **Cloud
  resource** or **Cloud element**, **Cloud-Ressource** or **Cloud-Element**.
- German sign-in messages ask people to contact „einen Administrator“.
