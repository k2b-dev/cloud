import type { CodeChartDescription, CodePageTree } from "./page-contract";
/**
 * TSX blocks return descriptions, never DOM nodes or callbacks. Core checks and draws them.
 * Nest fields/columns in their block; `cld code check` and Core enforce nesting that JSX cannot type.
 */
export type CodePageNode = CodePageTree["children"][number];
declare const __codePageBlock: unique symbol;
/** Opaque SDK block; only blocks make pages. */
export type CodePageBlock = { readonly [__codePageBlock]: true };
export type CodePageChild = CodePageBlock | readonly CodePageChild[] | false | null | undefined;
export type CodePageComponent<P> = (props: P) => CodePageBlock;
type CodeNodeProps<K extends CodePageNode["kind"]> = Omit<Extract<CodePageNode, { kind: K }>, "kind">;
type Parts = { children?: CodePageChild };
type NoChildren = { children?: never };
type CodeSectionNode = Extract<CodePageNode, { kind: "Section" }>;
export declare const Page: CodePageComponent<Omit<CodePageTree, "kind" | "version" | "children"> & Parts>;
export declare const Section: CodePageComponent<Omit<CodeSectionNode, "kind" | "children"> & Parts>;
type TextChildren = string | number | readonly (string | number)[];
export declare const Text: CodePageComponent<{ text?: string; children?: TextChildren }>;
export declare const Heading: CodePageComponent<{ text?: string; children?: TextChildren; level?: 2 | 3 | 4 }>;

/** Key figure in `Stats`: value, change and comparison. */
export declare const Stat: CodePageComponent<CodeNodeProps<"Stats">["items"][number] & NoChildren>;
/** Up to six `Stat` children. */
export declare const Stats: CodePageComponent<Parts>;
/** `Table` column; `key` names its row field. */
export declare const Column: CodePageComponent<CodeNodeProps<"Table">["columns"][number] & NoChildren>;
/** Data rows with `Column` children. */
export declare const Table: CodePageComponent<Omit<CodeNodeProps<"Table">, "columns"> & Parts>;
/** Label/value in `Detail`. */
export declare const Item: CodePageComponent<CodeNodeProps<"Detail">["items"][number] & NoChildren>;
export declare const Detail: CodePageComponent<Omit<CodeNodeProps<"Detail">, "items"> & Parts>;

type CodePageField = CodeNodeProps<"Form">["fields"][number];
type FieldProps<V> = Omit<CodePageField, "type" | "value" | "options"> & { value?: V } & NoChildren;
/** One choice inside `Field.Select`. */
export declare const Option: CodePageComponent<NonNullable<CodePageField["options"]>[number] & NoChildren>;
/** `Form` children; submitted values use `name`. */
export declare const Field: {
  Text: CodePageComponent<FieldProps<string>>;
  Email: CodePageComponent<FieldProps<string>>;
  Number: CodePageComponent<FieldProps<number>>;
  Textarea: CodePageComponent<FieldProps<string>>;
  Checkbox: CodePageComponent<FieldProps<boolean>>;
  /** Text field with camera input for scanned codes. */
  Scan: CodePageComponent<FieldProps<string>>;
  /** Its choices are `Option` children. */
  Select: CodePageComponent<Omit<FieldProps<string>, "children"> & Parts>;
};
/** POSTs `Field` children to this Code's route. */
export declare const Form: CodePageComponent<Omit<CodeNodeProps<"Form">, "fields"> & Parts>;
export declare const Link: CodePageComponent<CodeNodeProps<"Link"> & NoChildren>;
export declare const Button: CodePageComponent<Omit<Extract<CodePageNode, { kind: "Button" }>, "kind"> & NoChildren>;
export declare const Notice: CodePageComponent<CodeNodeProps<"Notice"> & NoChildren>;

type CodeChartProps<K> = CodeChartDescription extends infer D
  ? D extends { kind: infer Kind }
    ? K extends Kind
      ? Omit<D, "kind"> & Pick<CodeNodeProps<"Chart">, "width" | "height"> & NoChildren
      : never
    : never
  : never;
/** Chart data as props, like `@k2b/ui/charts`; `Chart.Empty` holds its place without data. */
export declare const Chart: {
  [K in CodeChartDescription["kind"] as Capitalize<K>]: CodePageComponent<CodeChartProps<K>>;
} & {
  Empty: CodePageComponent<{ title: string; empty: string } & Pick<CodeNodeProps<"Chart">, "width" | "height"> & NoChildren>;
};
export declare function jsx<P>(component: CodePageComponent<P>, props: P | null, ...children: CodePageChild[]): CodePageBlock;
export declare namespace jsx {
  namespace JSX {
    type Element = CodePageBlock;
    interface ElementChildrenAttribute {
      children: {};
    }
    interface IntrinsicElements {}
  }
}
