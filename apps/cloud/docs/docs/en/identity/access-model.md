---
title: Who may do what
navTitle: Who may do what
section: Identity and access
order: 305
description: Five words and three rules explain accounts, permissions, API keys, and applications.
tags: [identity, accounts, authorization, api-keys]
updated: 2027-01-02
---

# Who may do what

Cloud uses five words and three rules to explain access.

## Five words

| Word | Meaning |
| --- | --- |
| **Account** | A person or a service account. A service account belongs to a program. The organization, an object such as a mailbox, or a person owns it. A person can also own an account [with rights of its own](#give-a-program-less-than-you-have). |
| **Group** | Many accounts together. |
| **Permission** (German: **Recht**) | An account or group, a level, and an object. The levels are **View**, **Edit**, and **Manage** (German: **Ansehen**, **Bearbeiten**, **Verwalten**). |
| **API key** | On an account, another sign-in that may do what that account may do. A personal key only for AI models reaches nothing else. For an account of the organization, an OAuth client ID and secret are the other form. On an object, a key may do one thing on that object and acts for no other account. The key can also enter other apps that are open to all signed-in people, but there it can only read what is public, and gets what is shared with its account. Cloud stores it on a resource-bound account of that object. |
| **Manifest** | The app's declaration (`defineApp`): what it offers and needs from the platform. Deploying the app grants its declared platform permissions; a few, such as reading other apps' mail, also need an operator's grant. |

## Three rules

1. Every call on an object runs as one account. The provider checks that
   account's permission on the object and the action's rules.
2. An app has no permissions of its own on objects. With a person, it passes
   that person through. Alone, it uses an account of the organization or an object API key stored
   in a setting. An app may call platform services without a person
   (`appCaller()`), but that reaches no object.
3. Background work runs as its owner, like crontab, with the owner's current
   permissions. The owner can also let it run through one of their service accounts that
   have all their rights. Then the history names both.

The administrator is root: able to repair access, but with no automatic access
to content. The exception is outgoing app mail in the administrator's
notification view.

## Who decides about background work

A [mandate](/en/docs/identity/background-mandates) lets an application work later
without a sign-in.

| The mandate acts as | Create, widen, resume | Pause, revoke | After an unlock |
| --- | --- | --- | --- |
| A person | This person or an administrator | Also the application that owns the work | Works again |
| A service account with all rights of its person | Only this person | This person, an administrator, or the application that owns the work | Stays paused until this person resumes it |
| A service account of a person with rights of its own | Nobody, there is no such mandate | – | – |
| An [agent](/en/docs/identity/background-mandates#the-mandate-of-an-agent) | Nobody, it comes with the agent | Nobody, it ends with the agent | A personal agent stays paused until its person opens the Assistant |
| A service account of the organization or of an object | An administrator | Also the application that owns the work | Works again when the account is enabled |

## Give a program less than you have

A personal API key may do everything its person may do. An account of a person
with rights of its own may do less: it reaches only the objects to which this
person added it, and what is public. It never reaches more than the person does.

Every permission of such an account names the permission that allowed it, its
**basis**. The basis is the entry of the same object through which the person
manages it: their own, one of a group they are in, also through other groups, or
one for all signed-in people.

- **Adding the account** needs **Manage** on the object. If you manage an object
  only because you administer the installation, there is no such entry, and Cloud
  refuses.
- **The level** is **View** or **Edit**, never **Manage**.
- **At rest:** if the person gets a lower level or leaves the group, the
  permission of the account stays in the list but does not count. The same holds if
  the object moves to a folder that the person does not manage. It counts again as
  soon as the person manages the object through the same entry.
- **Gone:** if the entry of the person is deleted, the permission of the account
  is deleted with it. The person adds the account again when they manage the
  object again.
- **The person counts too.** If the person is locked, expired, disabled, or
  deleted, the account cannot sign in and gets no live updates, and work that it
  left behind, such as a scheduled mail, does not run. On the day the person
  expires, open connections of the account end at the same moment as theirs. It
  enters an app only if the person may enter it.

The account is not the person. It cannot open their drafts, chats, or settings,
it is in no group, it gets nothing from "all signed-in people", and it cannot
create an object at the top level, such as a Space.

A **personal agent** is the opposite: its account may do exactly what its person may do.
So you never share an object with the agent. Share it with the person instead. Cloud
refuses the account of a personal agent in every share and in every group.

A **shared agent** belongs to nobody. People and groups get **Use** or **Manage** at it, and
its account reaches only what somebody shares with this account. Only a person manages an agent,
in the browser or in the mobile app. A service account, an API key and the personal agent of a
manager get at most **Use**. At least one person or group keeps **Manage**. See
[who can get access to a shared agent](/en/docs/reference/migrations-ai#shared-agents).

Whoever manages a shared agent finds it by its name in the access dialog of every application, and
shares an object with it there as with a person. The dialog calls it **Agent** and offers every
level except **Manage**. Nobody else finds it, and administrators do not either. Everyone who may
see who has access to the object sees its name there. See
[The account of a shared agent](/en/docs/identity/service-accounts#the-account-of-a-shared-agent).

There is no dialog yet to create an account with rights of its own or to add it to an object. For
the route that creates one and the functions that add it to an object, see
[An account of a person with rights of its own](/en/docs/identity/service-accounts#an-account-of-a-person-with-rights-of-its-own).

## Groups inside groups

A group can contain other groups. A member of the inner group is also a member
of every group that contains it, at any depth, so a permission for the outer
group reaches them too. Local groups refuse a nesting that would lead back to
the same group. Groups from FreeIPA can form such a cycle; then the members of
every group in the cycle count in each of them.

Administrators see which groups contain which under **Accounts → Groups →
Relations**, with `cld accounts groups relations <group>`, or with
`GET /api/accounts/groups/relations`. The view shows levels around one group:
the groups that contain it on the left, the groups it contains on the right,
each group once. A level shows 10 groups until you choose to see more, and the
next level continues only from the groups shown. Choose a group to see its
details, or make it the focus. **List** shows the same relations as a tree for
the keyboard and screen readers. A dashed edge leads back into a cycle; the
details name one real cycle through the group. **Managers** adds which groups
manage which; such a circle is allowed and changes no membership. The view shows
group names and member counts, never member names. Personal Linux groups are
left out, so a cycle through a personal group does not show.

To stay within a quarter second of server time, one answer reads at most
20,000 membership edges and 20,000 management edges. If an installation has
more, the view says so, some groups may be missing, and cycles were checked
only in the edges that were read (`truncated`, `cyclesComplete: false` in the
API).

## If you know Unix

| Cloud | Unix analogy |
| --- | --- |
| Account | User or service user |
| Group | Group |
| Permission | chmod or ACL |
| API key | authorized_keys, or a link for one object action |
| Manifest | Package |

## Words outside this model

Scopes on keys of the organization are no longer a separate concept: the permissions of
the account decide what the key may do. “As the app” is not an identity with
object permissions. Runtime keys are platform internals, not another account
or permission model.

The detailed pages describe the supported APIs and existing credential formats:
[Resource authorization](/en/docs/identity/authorization),
[App access](/en/docs/identity/app-access),
[Service accounts](/en/docs/identity/service-accounts),
[Background mandates](/en/docs/identity/background-mandates), and
[OAuth](/en/docs/identity/oauth).
