import type { Result, ServiceError } from "../result";

/**
 * Why a function gave no result:
 * - `DAMAGED`: the file is no PDF, is cut off, or contradicts itself.
 * - `PASSWORD_REQUIRED`: the file opens only with a password.
 * - `RESTRICTED`: the file opens without a password but is protected with an owner password.
 * - `UNSUPPORTED`: the pages of the file are built by a form program (dynamic XFA) and are not in the file, or the file
 *   is packed or protected in a way that the library does not know, for example with a certificate.
 * - `INVALID_PICTURE`: the picture is no PNG or JPEG, is cut off or damaged, or is of a kind that no PDF can show.
 * - `TOO_LARGE`, `TOO_MANY_PAGES`: a limit was reached.
 * - `FORM_NOT_FIRST`: one file has form fields and is not the first one. It works when this file, `document`, comes first.
 * - `SEVERAL_FORMS`: more than one file has form fields. Only one can. `document` is the second of them.
 * - `INVALID_INPUT`: the call names no file, a page that does not exist, an impossible rotation, or a place for a
 *   picture that is not completely on the page.
 * - `ABORTED`: the signal stopped the work.
 * - `UNAVAILABLE`: the optional package `@cantoo/pdf-lib` is not installed.
 */
export type PdfErrorCode =
  | "DAMAGED"
  | "PASSWORD_REQUIRED"
  | "RESTRICTED"
  | "UNSUPPORTED"
  | "INVALID_PICTURE"
  | "TOO_LARGE"
  | "TOO_MANY_PAGES"
  | "FORM_NOT_FIRST"
  | "SEVERAL_FORMS"
  | "INVALID_INPUT"
  | "ABORTED"
  | "UNAVAILABLE";

/** `document` is the zero-based position of the file in the call, when one file is the reason. */
export type PdfError = ServiceError<PdfErrorCode> & { document?: number };
export type PdfResult<T> = Result<T, PdfError>;

export type PdfOptions = {
  /** Largest size of all files of the call together, in bytes. Default 100 MiB. */
  maxBytes?: number;
  /** Largest number of pages of all files of the call together. Default 5000. */
  maxPages?: number;
  signal?: AbortSignal;
};

/**
 * Something that the result does not carry on as it was in `document`, the zero-based position of the file in the call.
 * Texts for people belong to the caller.
 */
export type PdfNotice = { document: number } & (
  | /** The file was signed. The field is still there, but its signature no longer fits the content. */ {
      code: "signature_invalidated";
      field: string;
    }
  | /**
   * Text comments of this file may look different. They have no stored look, so viewers draw them with a font of the form.
   * Only the first file keeps its form.
   */ { code: "comment_look_changed" }
  | /** Files that belonged to something that is not in the result, for example to a tag of an appended file. */ {
      code: "attachments_removed";
      files: string[];
    }
  | /** The second description of the form (XFA) is gone. The normal form fields are kept. */ { code: "xfa_removed" }
  | /** Bookmarks whose page or other target is not in the result. */ { code: "bookmarks_removed"; count: number }
  | /** Links and actions that lost what they name, for example a page or an article, or that could act on another file. */ {
      code: "links_removed";
      count: number;
    }
  | /** Named places that another file already uses, or whose page is not in the result. */ { code: "destinations_removed"; count: number }
  | /** The tags for screen readers of an appended file. */ { code: "tags_removed" }
  | /** Screen readers still follow the order before the pages moved. */ { code: "reading_order_unchanged" }
  | /** Title, author and other data about an appended file. */ { code: "metadata_removed" }
  | /**
   * Another setting of the document, named as in the PDF standard, for example `Names.JavaScript`. An entry of a page that
   * the standard does not know has `Page.` in front of its name.
   */ {
      code: "document_entry_removed";
      entry: string;
    }
  | /**
   * This setting or action of the file, named as in the PDF standard, now also counts for the pages of the other files.
   * Examples are `Lang`, `OutputIntents` and `JavaScript`.
   */ { code: "document_entry_shared"; entry: string }
  | /** The first file claims a standard such as `PDF/A-3B`, and pages or a picture were added. Nobody checked whether the result still meets it. */ {
      code: "standard_unverified";
      standard: string;
    }
  | /** The result holds several electronic invoices, so it is no valid electronic invoice. `document` is the first file. */ {
      code: "multiple_invoices";
      files: string[];
    }
);

export type PdfFile = { bytes: Uint8Array<ArrayBuffer>; notices: PdfNotice[] };

/** Where a picture goes, on the page as a person sees it: after its rotation and within its crop. */
export type PdfPicturePlace = {
  /** One-based page number. */
  page: number;
  /** From the left edge of the page to the left edge of the picture, in points (1/72 inch), as in `PdfPageInfo`. */
  x: number;
  /** From the top edge of the page down to the top edge of the picture, in points. */
  y: number;
  /** Size on the page in points. The picture fills it. */
  width: number;
  /** Without it, the picture keeps its proportions. */
  height?: number;
};

export type PdfPageInfo = {
  /** One-based page number, as every function here takes it. */
  number: number;
  /** Visible width and height in points (1/72 inch), after the crop and the rotation, as a person sees the page. */
  width: number;
  height: number;
  /** Clockwise rotation that is already part of `width` and `height`. */
  rotation: 0 | 90 | 180 | 270;
};
export type PdfFieldInfo = { name: string; kind: "text" | "button" | "choice" | "signature" | "other" };
export type PdfAttachmentInfo = {
  name: string;
  /** The page that shows the attachment, also when the document lists it as well. Missing when no page shows it. */
  page?: number;
};
export type PdfInfo =
  | { /** The file opens only with a password, so nothing else is known. */ protection: "password" }
  | {
      /** `restricted`: opens without a password but has an owner password. The functions here refuse to change it. */
      protection: "none" | "restricted";
      pages: PdfPageInfo[];
      fields: PdfFieldInfo[];
      /** Names of the fields that hold a digital signature. Every change makes these signatures invalid. */
      signatures: string[];
      attachments: PdfAttachmentInfo[];
      /** The pages are built by a form program (dynamic XFA). The functions here refuse to change it. */
      dynamicForm: boolean;
    };
