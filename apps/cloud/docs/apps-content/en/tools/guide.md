---
title: Convert colors, images, and documents in Tools
navTitle: User guide
section: Everyday
order: 231
description: Copy a color, resize photos, convert documents, and check network requests.
tags: [tools, images, documents, network, guide]
updated: 2026-12-21
---

# Convert colors, images, and documents in Tools

## Copy a color for a web page

1. Open **Tools**, search for `RGB`, and choose **Colors**.
2. Replace **HEX** with `#2563eb`. The preview turns blue and **RGB** shows
   `37, 99, 235`. Check **On white** and **On black** for the contrast ratios.
3. Choose **Copy** beside **RGB**. Paste `rgb(37, 99, 235)` into your stylesheet.

Use six hex digits. If a search finds nothing, choose **Clear search**.
Reload and Back keep your search in the URL.

## Find a tool

**Used often** offers four shortcuts. The overview, sidebar, and phone menu
group the same tools by task.

| Group | What you can do |
| --- | --- |
| **Images** | Convert a batch or use **Edit photo** to crop, annotate, or redact one image |
| **Documents** | Extract Markdown or print it to PDF |
| **Text and codes** | Generate email links, QR codes, UUIDs, or sample text. Convert colors or encode and decode Base64, Hex, and Base32 |
| **Security** | Generate passwords, calculate checksums, or encrypt and decrypt text |
| **Network** | Measure your connection or send and inspect webhooks |

## Compare text checksums

Enter text once to see SHA-256, SHA-384, SHA-512, Git blob IDs and FNV-1a.
The browser calculates these values locally. Clearing the text clears the results.
If a calculation fails, choose **Retry** to run it again with the same text.

To compare a Git object ID, choose the format your repository uses, SHA-1 or
SHA-256. Git includes the object type and the length of the UTF-8 data.
A final newline counts. FNV-1a is a non-cryptographic checksum.

## Edit a photo

Drag a crop corner and choose **Apply**. **Reset crop** restores the whole
photo. Double-click a slider to reset just that setting. **Reset** restores
the adjustments, including rotation.

In **Markup**, choose **Text** and click the photo to add a label. To change
its wording or typeface, double-click the label with **Select** or choose
**Edit text** in **Layers**. Rectangles and circles can have a fill. Choose
**No colour** for an outline. Sizes refer to pixels in the current image.

The **Eraser** removes every mark it touches, including redactions.
**Undo markup** restores the entire stroke in one step. Review the exported
copy before sharing it. The original file stays on your device.

## Convert images in bulk

1. Open **Convert images** and drop your files or choose **Add images**.
   You can mix formats, rotate individual images, and remove unwanted ones.
2. Choose JPEG, PNG, or WebP. Set **Width at most** or **Height at most** to
   resize after rotation. Images keep their proportions and never scale up.
3. Check the count on **Export**. A selection limits the export to those
   images. Choose **Clear selection** to export the whole batch.
4. Export one image for a direct download or several for a ZIP file.

JPEG and WebP let you adjust quality. For JPEG, choose a background to fill
transparent areas. Use PNG or WebP to keep transparency.

Processing stays in your browser. Format support varies. Export turns vector
images into pixels and animations into stills, and drops source metadata.
**Copy as Base64 HTML** puts complete `<img>` tags on the clipboard. For email,
hosted images tend to work in more readers.

When you convert a large batch, only the rows around the current view are drawn. Your selections and rotations stay in place as you scroll.

## Convert a document to Markdown

Sign in first. Cloud processes the document and result in memory without
saving either. Open **Document to Markdown**, then drop one file or select
**Choose document**. Review **Markdown** alongside **How it reads**, then
choose **Copy** or **Download .md**.

You can convert PDF, Word, RTF, PowerPoint, Excel (`.xlsx`), CSV, and EPUB
files as well as OpenDocument text, presentations, and spreadsheets. Use an
unencrypted file up to 20 MB with a filename of at most 255 characters.
Image-only scans need optical character recognition (OCR) first.

**Preview shortened** means the download also stops at the 1 MB limit.
Split the original into smaller documents to recover the rest. **Cancel**
stops the browser request. The server may finish the current conversion.

## Convert Markdown to PDF

Sign in and open **Markdown to PDF**. Cloud processes the Markdown, CSS, and
PDF in memory without saving them.

1. Paste up to 256 KiB of Markdown. Choose **Document**, **Report**, or
   **Compact** under **Template**.
2. For your own layout, choose **Custom** and edit the complete stylesheet
   below the editor. It replaces the template and accepts up to 32 KiB of CSS,
   including `@page` rules.
3. Choose **Generate PDF**, review the pages, then choose **Download**.
   After editing the text, template, or CSS, generate the PDF again.

Raw HTML stays inert. Images appear as links. External stylesheets, fonts,
and CSS resource URLs are blocked.

## Measure your connection

Open **Speed test** and check the measurement server. It sees your IP address
and test traffic. It receives no Cloud credentials or personal files.

Choose **Quick · 14 s** to use less data or **Accurate · 29 s** for a variable
connection. Choose **Start test**. A steady rate can finish early. **Stop**
cancels the run. After completion, **Copy result** copies JSON.

The gauge first shows the ping, until the download has a speed. While a test
runs, the gauge and the chart then show the speed averaged over about a
second. An upload that your browser sends in large blocks therefore reads as one
steady speed. The result is measured on its own and can differ a little. Each
phase starts at zero. When the test is done, the gauge goes back to zero, and
the results stay above the chart.

Compare **Ping** with **Loaded latency** to see how much transfers affect
response time. Jitter shows how much ping varies. If the test fails, check
your connection and choose **Run again**. If the server sets a retry delay,
wait for the countdown.

## Inspect a webhook

Sign in with your own account. Anyone with the receiving address can send
requests. Keep it private and use sample data. Cloud stores the history and
masks headers such as `Authorization` and `Cookie`. Paths and bodies can
still contain private data.

1. Open **Webhook Tester → New endpoint**, enter a name, and choose **Create**.
2. Open the endpoint menu, choose **Copy address**, and send a test request
   to that address.
3. Open **Received** and choose **Refresh**. Select the request to inspect
   its path, headers, and body.

Deleting the endpoint stops new requests. Earlier requests stay in the list.
