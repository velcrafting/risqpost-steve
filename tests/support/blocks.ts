/** Read what a person would see in Slack Block Kit, for tests. */
type Block = { type: string; [field: string]: unknown };
type Element = { type: string; text?: unknown; elements?: Element[]; [field: string]: unknown };

function richText(element: Element): string {
  if (element.type === "text") return String(element.text ?? "");
  if (element.type === "rich_text_list") {
    return (element.elements ?? []).map((item, index) =>
      (element.style === "ordered" ? `${index + 1}. ` : "• ") + richText(item)).join("\n");
  }
  return (element.elements ?? []).map(richText).join("");
}

/** One string per block that shows text: sections, context lines and rich text. */
export function blockLines(blocks: Block[] | undefined): string[] {
  return (blocks ?? []).flatMap(block => {
    if (block.type === "section" || block.type === "header") return [(block.text as { text: string }).text];
    if (block.type === "context") {
      return [(block.elements as { text?: string }[]).map(element => element.text ?? "").join(" ")];
    }
    if (block.type === "rich_text") return [(block.elements as Element[]).map(richText).join("\n")];
    return [];
  });
}

export type Control = {
  type: string;
  action_id: string;
  value?: string;
  style?: string;
  text?: { text: string };
  confirm?: unknown;
  options?: { text: { text: string }; value: string; url?: string }[];
};

/** Every interactive element, in order. */
export function blockControls(blocks: Block[] | undefined): Control[] {
  return (blocks ?? []).flatMap(block => block.type === "actions" ? block.elements as Control[] : []);
}
