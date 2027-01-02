---
title: Plan and take shifts in Venues
navTitle: User guide
section: Everyday
order: 201
description: Find gaps in the schedule, subscribe to your shifts, and check opening hours before visitors see them.
tags: [venues, guide, shifts, calendar, feedback, public-pages]
updated: 2026-12-31
---

# Plan and take shifts in Venues

**Read** access lets you check coverage without signing up or changing what
visitors see.

## Use Venues

1. Open **Venues**, choose a venue, and open **Schedule**.
2. Open **All shifts** and choose **Only gaps**. The calendar keeps shifts
   that still need people and have not ended.
3. Select a shift to see its times, staffing target, and who has signed up.
   Close the details and switch back to **All shifts** to see covered shifts too.

If the filtered calendar is empty, check the same dates under **All shifts**.
A covered week and a week with no shifts both have no gaps.

No venue yet? **New venue** creates a blank venue or starts from a template.
**Both make the page public immediately.** For a private start,
[create a venue with its public page off](/en/apps/venue/automation#create-a-venue-with-its-public-page-off),
then [preview opening hours](#preview-opening-hours).

## Take or leave a shift

With **Staff** or **Admin** access, open an available shift and choose
**Take shift**. For a weekly shift, leave the following weeks unchecked to
take just this date. Check **My shifts** for the result. A one-off shift
appears only on its date.

**Sign up** asks when you are coming. **A shift from the plan** lists the
shifts that still have a place. **Load more** brings later weeks. If someone
else takes the last place while the list is open, a message says so. **Your
own time** takes a start, an end, and a note, and uses no place in the plan.
If the venue's settings allow only one of the two, the question does not
appear. Taking or leaving a shift can change opening status and trigger
notifications. To give up your place, open your shift, choose
**Leave**, and confirm. Someone else can take the spot immediately.

For a personal iCal feed, open **My shifts → Subscribe to calendar → Open in
calendar app**. The feed covers every venue and uses Cloud's default language.
**Anyone with the link can see your shifts.** If it leaks, choose **Renew link**
and subscribe again on every device. The old link stops working immediately.

## Preview opening hours

Use a practice venue with **Admin** access and its public page already off.

1. Open **Public page** and check that **Public page on** is off. Leave it off.
2. In **Venue settings → Hours and shifts**, choose **Hours** under
   **Opening hours**. Set Monday from **09:00** to **12:00** and choose **Add**.
3. Return to **Public page**. Check Monday in **Preview**. The hours are saved
   and visible to you while visitors still see an unavailable page.

All times use the venue's time zone and a 24-hour clock. An end of **24:00**
means midnight. Under **Venue settings → General**, choose whether regular
hours, staffing, or both determine opening status.

Under **Hours and shifts**, choose **Exception** for a single date. A closed
day overrides even a staffed shift. A **Special opening** replaces regular
hours and opens the venue during that interval in every mode. Notes on
opening hours and exceptions are visible to visitors when published.

## Plan staffing and grant access

An empty schedule shows admins **Set up this venue**. Under **Venue settings
→ Hours and shifts**, choose **Shift**. Enter a title and select **Every week**
or **Once**. Each selected weekday creates a separate weekly shift. For a
one-off, choose a date from today through 366 days ahead.

Set the times, **Target people**, and optional **Max people**. When staffing
controls opening, one sign-up normally suffices. **Require target staffing
to open** makes the shift count only once it reaches its target. Choose
**Pause shift** to stop planning occurrences.

Open **Venue settings → Access → Edit access** to share the venue. Each level
includes the permissions above it.

| Level | What it allows |
| --- | --- |
| Read | See the schedule, your own shifts, and public content. You can leave your own shift. |
| Staff (`write`) | Sign up, review feedback, and read drafts through the API or CLI. |
| Admin | Change schedules, access, public content, and feedback settings, and remove others from shifts. |

Only admins see **Venue settings** and the **Public page** editor. Other
members can open **Public page** for its address. **For guests** is a page to
read and scroll. **For a monitor** fills the screen, is dark, and does not
scroll. **Keeps itself up to date** reloads the content every 15 seconds.

### Connect a screen or a program

A screen, a till, or a website that reads a venue gets a service account with an API key of
its own. As an admin, open **Venue settings → Access → Service accounts** and create one.
Choose the lowest level that works:

| Level | What the program can do |
| --- | --- |
| **View** | Read the schedule, the opening status, and public content |
| **Edit** | Also read feedback and drafts |
| **Manage** | Also change schedules, access, public content, and settings, and delete the venue |

Cloud shows the key once, so store it at once. Such an account takes no shifts: that needs
a person, or an API key that acts for one. Deleting the venue deletes its service accounts, and
their keys stop working.

You can also share a venue with a service account of your own. Open **Venue settings → Access →
Edit access** and select the add field. Your accounts stand there before you type. Choose one, or
choose **New service account** to create it. The account gets access when you choose **Save**.

On the [command line](/en/docs/operations/cli-administration), sign in with the `admin` scope, and
share the venue with the account by its name or ID:

```bash
cld login <profile> --scope 'openid profile email offline_access read write admin'
cld account service-accounts list
cld venue access grant "Cafe Counter" --service-account "Wall screen" --permission read
```

Only you can add your account. Other admins see it in the list with your name. They can
change its level to View or Edit, and can remove its entry. An account that acts with all your
rights needs no share, because it reaches what you reach.

This share gives the account at most `write`. It rests on the entry that makes you an admin: your own,
that of a group, or the one for all signed-in people. If that entry no longer does, the entry of the
account says **Paused** and gives it nothing. The account can then still read what is public: the
venue if its access list has the entry **Public**, and the opening status if the public page is on.
Admins can change or remove a paused entry under **Edit access**. If somebody removes the entry that
made you an admin, the one of your account goes with it. A paused entry counts again if the same
entry makes you an admin again. If you are an admin through another entry, choose **Add again** in the
row of your account and save.

## Manage the public page and feedback

Under **Public page → Add section**, choose a notice, Markdown, links, or a
menu. Turn off **Show on the public page** before saving a draft. Arrange
sections and check **Preview**. The preview shows visible sections even when
the page is off. Review [image privacy](#menu-images-and-image-privacy)
before adding a menu image.

Switching **Public page on** makes the status and visible sections available
without signing in. Use **Copy page link** for visitors. The page follows
their Cloud theme or device appearance. Today's exception appears in the
status. **Changed hours** lists later exceptions in the 30-day
window starting today. Staffed openings show times without internal shift names.

**Copy monitor link** gives you a dark display that refreshes without scrolling.
It uses one column on tall screens or when there are no exceptions, staffed
openings, or feedback code to show beside the hours.
Long lists show **+N more**. The feedback QR code appears when it fits.

When feedback is enabled, visitors choose **Rate**, select one to five stars,
and optionally add a comment. Staff and admins can open **Feedback** and use
**Comments → Only with comment** or search the comments.

## Menu images and image privacy

**Anyone with a menu image's address can open it, even in a draft or with
the page off.** Only upload images suitable for public use. Use WebP, PNG,
JPEG, or GIF up to 256 KiB. Cloud removes metadata from these formats
without re-encoding the stored image. See [Image upload privacy](/en/docs/platform/image-upload-privacy).

If you see **External image – please upload it again**, upload a new copy or
remove the image before changing that item. Removing or replacing an image,
deleting a section, or deleting a venue removes stored images after the change
succeeds, unless another section still uses them.

## Notifications

Open **Notifications** in your profile to choose channels. Cloud recommends
browser delivery with email as a fallback. On iPhone and iPad, install Cloud
on the Home Screen for browser notifications.

| Notice | Who receives it and when |
| --- | --- |
| Shift reminder (`venue.shiftReminder`) | About 24 hours before the start if you signed up at least 24 hours ahead and still have Staff or Admin access |
| Shift cancellation (`venue.shiftCancelled`) | Admins, except the person who acted, when someone leaves or is removed from an upcoming shift |
| Understaffed shift (`venue.shiftUnderstaffed`) | Admins, once per shift starting within 24 hours that still needs people |

Paused or deleted shifts and closed days skip reminders and gap notices.
**Closed unless staffed** means the shift needs its target to open and no
regular or special opening covers any part of it.

Admin notices go to people with direct or group grants. Broad public or
signed-in grants supply no recipients. Notices use the venue's time zone and
Cloud's default language. Open a notice to check the shift in the schedule.
If a cancellation notice fails, the cancellation still stands.

## Fix common problems

| What you see | What to check or do |
| --- | --- |
| A shift is missing | Switch to **All shifts** and check the date. **Sign up** lists only shifts with a free place that you have not taken. Choose **Load more** for later weeks. If loading fails, choose **Retry**. Loaded shifts stay available. |
| No **Take shift** | Check your access, whether the venue allows planned shifts, and whether the shift has ended, is full, or is already under **My shifts**. |
| Wrong opening status | Check the venue's time zone, opening mode, exceptions, and staffing target. Verify the result in **Preview**. |
| **This page is not available** | Disabled and unknown venues look the same. Ask an admin to check the link and **Public page on**. |
| A section will not save | Use a full web, email, or phone link or a path starting with a single slash. Check the limits of 12 sections and 60 menu items across the venue, including drafts. |
| Calendar stopped updating | A renewed link replaces the old one. Subscribe again, then allow time for your calendar app to refresh. |
