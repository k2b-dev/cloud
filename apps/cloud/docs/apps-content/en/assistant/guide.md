---
title: Work with Gustav
navTitle: User guide
section: Work
order: 101
description: Draft a reply in a private chat, check sources, and choose what to share with a Project.
tags: [assistant, gustav, guide, chats, files, projects, skills]
updated: 2027-01-02
---

# Work with Gustav

## Use Assistant

1. Open **Gustav → New chat**. Choose **No Project** below the message field.
2. Enter this request and choose **Send message**.

   > Write a two-sentence reply here in the chat. The samples arrived on
   > Tuesday. We will send the test results on Friday. Thank Sam for waiting.
   > Use only these notes. Do not open Mail, create a draft, or send anything.

3. Check that the reply thanks Sam and promises the results on Friday. If a
   detail is wrong, correct it in the same chat.
4. Ask “Make it a little warmer and keep both dates.” Compare the answers
   before copying the one you want.

A conversation starter fills the message field so you can edit it before
sending. If Gustav reports **No model available**, ask an administrator to
check your model access.

**Response details** shows the model, time, and usage for one answer. Change
the model between replies if you need a different capability. To explore
another version without changing the original, choose **Continue in a new chat**
on an answer. The new chat copies the conversation through that answer and
its files. Retrying a message runs it again in the current chat.

## Work with files and sources

Choose **+** or type `/` in the message field. Search the menu or press Escape
to close it. You can attach up to 16 items per message.

| What you have | What to do |
| --- | --- |
| A PDF, spreadsheet, or image | Choose **Attach file** for a device file or a copy from an app such as Files. You can also drop files or paste a screenshot. |
| A Cloud resource | Choose **Insert from Cloud** to put a reference at the cursor. Gustav receives the resource as an attachment. |
| Long notes | Paste them. If **Pasted text** appears, the notes become a chat file. Use **Show in text field** when available to edit them first. |
| A public download | Give Gustav the exact HTTPS file URL. Gustav can import a document, image, or raw file. For a private download, upload the file yourself. |

For a price comparison, attach both offers and ask “Show the total including
tax, the delivery date, and the page for each figure. Flag anything missing.”
Check the pages yourself before you order. Gustav can read supported Office,
OpenDocument, RTF, EPUB, CSV, and PDF files and inspect images.

Open **Sources** to check the search query and source pages. **Files** lists
uploads and results. Under **Now**, open a result to preview it, then choose
**Open large** or **Download**. Use `Cmd/Ctrl+Alt+B` to show a hidden panel.

For a printable result, ask for a PDF. Specify A4 and page numbers for a
report, or supply a logo and layout for a letter. Remote images and fonts do
not load during printing. Attach them first. To keep the PDF outside the
chat, download it or ask Gustav to save it in [Files](/en/apps/filesv2).
Check the destination and who can read it before approving the upload.

### Find dictation recordings

The microphone saves a recording with the chat. Look under **Voice inputs**
in the file picker by date and time. Gustav can transcribe the recording again.
Audio you attach yourself stays with the other chat files.

If the upload fails, the recording stays in the current window. Open the
retry menu by the message field to try again or discard the recording.
Gustav keeps the side panel open until you resolve the failure.

## Review an action

Open **Waiting for you** to find unanswered requests. Check the app, target,
and preview. For email, verify the sender, recipients, text, and attachments.
If anything is wrong, decline and describe the correction in the chat.

- Sending email and deleting data require a fresh decision each time.
- **Don't ask again in this chat**, when offered, covers matching requests in
  this chat. Review or revoke those choices under **Secrets & approvals**.
  **Personalize → Approvals** lists choices that apply across chats, including
  earlier **Always approve** decisions. Revoking one takes effect on the next
  matching request.
- If the connection drops, reopen the chat. **Check again** asks the app
  what happened without repeating the action. If no check is available, look
  in the app before asking Gustav to try again.

Keep passwords and tokens out of messages and attachments. Use a private
[secret request](/en/docs/platform/code-secrets#ask-for-private-entry-in-gustav)
when a connection needs a credential.

## Follow ongoing work

While Gustav works, follow the plan above the message field. Further messages
appear under **Queued** and wait their turn even if you switch chats or reload.
Each chat has room for 20 of your messages and 32 from automations, with
up to 250 MiB of queued attachments in total.

- Open **Queued** to see every message. The pencil puts your message back
  into the message field with its files and references, and the cross removes
  an entry. You can edit your own messages and those marked **Not sent** because
  their sender may no longer send.
- The arrow (**Send now**) interrupts the current answer to take the selected message
  next. A tool already running can finish. Stopping an answer leaves queued
  messages in place.
- If your message fails to start and automatic retries end, choose **Send again**
  or **Remove** so later messages can proceed.
- If a message says **Not sent** because an API key has ended or your account
  could not use Cloud at that moment, the pencil puts it into the message field.
  Send it yourself from there. Later messages go on as soon as this one has
  left the queue, also when you remove it.
- If a file of the message has changed since, the pencil leaves the message in
  the queue and says which file it is. The same happens if you changed the draft
  in another window.

If Cloud cannot finish an answer, for example because of an update, the answer
says that it was interrupted and keeps what is there so far. Look at the last
steps, then choose **Try again** to have the message answered again, or
**Continue**. Only the newest answer of the chat offers them. Cloud does not
start it again by itself.

For a reminder, ask “Remind me here tomorrow at 9 am Berlin time to check
Sam's results.” Verify the time under **Alarms**. Ask Gustav to move or cancel
it in this chat. Use **Catch up** under **Now** for a missed one-time alarm.

## Keep active chats in view

Open a chat's **…** menu. Choose **Edit chat** to name it, **Chat details**
to inspect it, or **Pin to the top** to keep it active. On a phone, open the
navigation menu to find your chats.

| Choice | What happens |
| --- | --- |
| **Mark chat done** | Moves the chat to **Done** with its history and files intact. Unpin it and stop any running answer first. |
| **Reopen chat** | Keeps it active until you mark it done again. Sending another message also brings a done chat back. |
| **Archive** | Hides it from normal search, pauses alarms, and permanently discards queued messages. |

After seven days without use, idle chats normally move to **Done**. Reading
a chat marks it read. Sending a message, starting a run, or reopening it
counts as activity. Pinned chats and chats with pending work stay active.
Unpinning restores the previous completion choice.

If a chat is missing, check **All chats → Open**, **Done**, and **Archive**.
You can restore an archived chat from its row. **New chat** reuses a plain
empty chat so you do not accumulate blank conversations.

When you open Gustav on a [supported resource page](/en/docs/ai/assistant-places),
you have one private chat for that resource. **Start over** archives it. Your
next message starts a new one.

## Actions in Cloud search

Choose **New chat** in Cloud search to start without sending a message. In a
Project, the Project action starts a chat there. Use `Cmd/Ctrl+Alt+N` for a new
chat or `D` outside a text field to mark an idle chat done or reopen it.

### Search chats from the global palette

**Search all chats** finds titles and messages in your non-archived chats.
**Search this chat** finds a message in the current conversation.
`Cmd/Ctrl+Shift+K` searches the open chat or opens chat search elsewhere.
Select a message to jump to it, or use `Cmd/Ctrl+Enter` to open it in a new tab.

In a Project, sidebar search finds your chats in that Project. To find the
Project itself, choose **Search Projects** from **Projects** and enter part
of its name or description. Remove the search chip to search all of Cloud.

## Project access and linked Skills

Choose **Projects → New Project** for work that needs the same background
across chats. For example, put approved product names under **Context** and
a rule to use those names under **Settings → Instructions**. Choose the
Project before sending your first message.

| Access | What each level adds |
| --- | --- |
| **View** | Start private chats and read the shared context, including copies of files and knowledge |
| **Edit** | Add or change knowledge, files, and Cloud references under **Context** |
| **Manage** | Change instructions, the default model, and access under **Settings** |

Use **Add files**, **Add images**, or drop files into **Context** to share
copies. Use a Cloud reference when each person should see the current source
only if they already have access. A reference grants no access.

Managers choose **Settings → Members → Invite** to change access for people,
groups, service accounts, or all signed-in users. Changes apply immediately.
Keep at least one manager. Projects and Skills cannot be public.

Under **Context → Skills**, choose **+** to link a Skill. Linking and unlinking
require **Manage** on both resources. Members inherit read access to the
Skill, including its instructions and references. Editing rights stay unchanged.
Unlinking or leaving the Project removes only inherited access. Direct grants
and other Project memberships still apply. Skill managers see only the names
of Projects they can access.

Readable Skills start enabled. Gustav loads them when needed. A Skill grants
no access to the resources it mentions. Under **Personalize → Skills**, you
can disable one for yourself without affecting other members.

## Choose what Gustav remembers

Open **Personalize → Personalization**. **Use in Gustav chats** controls
whether saved memories inform future answers. **Learn from private chats**
controls whether Gustav learns from your own messages, including private
Project chats. Turn off both to stop using and learning memories. Review,
edit, or delete existing entries under **Memories**.

## Use your AI models in other programs

Other programs can use your AI models, for example a dictation app. Open
**Personalize → AI gateway**. The tab is there if an administrator turned the gateway on.

1. Copy the address and the ID of a model into the program.
2. Under **Access**, select the field and choose **New service account**, one for each program.
   You can make its key at the same time. Copy the key right away, because Cloud shows it only
   once. You can also choose an account that you have already.
3. Choose **Save**, and enter the key in the program.

Access here opens your models only: no chats, no files, and nothing Gustav remembers. An
account that you also use elsewhere keeps what it has there. What a program uses counts toward
your limit.

Each account shows when its key was last used. Cloud records this with a short delay. If
an account is paused, its row says so there instead.

To stop a program, remove its account under **Access** and save. This takes only the models
away. The account and its key stay, and so does everything else the account may use.

A service account that may do everything you may do is not in this list. Its key can use the
address at once.

## Image upload privacy

Gustav removes location and device metadata from new JPEG, PNG, WebP,
and GIF images in chats and Projects. Image quality, orientation, color profiles,
transparency, and supported animation stay intact. A malformed image can fail
with HTTP 422. Export a fresh copy and try again.

Earlier uploads, originals in Files, and other formats such as HEIC, TIFF,
AVIF, SVG, BMP, and video can retain metadata. Check them before sharing.
See [Image upload privacy](/en/docs/platform/image-upload-privacy) for limits.
