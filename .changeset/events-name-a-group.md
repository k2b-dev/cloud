---
"@k2b/cloud": minor
"@k2b/cloud-product": minor
---

An application can say which larger thing an event belongs to, for example the conversation of a message. Its event declaration takes an optional `group` with a local type, and `publish` then needs the ID of that thing. `appEventGroup()` from `@k2b/cloud/events` returns the group of an event, or its subject if it has none. A group needs no reader and changes nothing about who receives an event. Nothing changes for events without one, and the version of an event stays the same.

The events of an app in the administration, `cld events ls`, `cld apps show`, the event tools for MCP and the types for Code name the group where an application declares one. Update Core before the applications: an event with a group waits in the outbox of its application until Core knows the field.
