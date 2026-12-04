/** Read what a person would see in Slack Block Kit, for tests. */
type Block = { type: string; [field: string]: unknown };
type Element = { type: string; text?: unknown; elements?: Element[]; [field: string]: unknown };

function richText(element: Element): string {
  if (element.type === "text") return String(element.text ?? "");
  if (element.type === "date") return `<date ${element.timestamp}|${element.fallback}>`;
  if (element.type === "rich_text_list") {
    return (element.elements ?? []).map((item, index) =>
      (element.style === "ordered" ? `${index + 1}. ` : "• ") + richText(item)).join("\n");
  }
  return (element.elements ?? []).map(richText).join("");
}

function cell(value: Element): string {
  return value.type === "raw_text" ? String(value.text ?? "") : (value.elements ?? []).map(richText).join("\n");
}

/**
 * One string per block that shows text: sections, context lines and rich text.
 * A native card gives one line per part; a table one line per row, cells joined with " | ".
 */
export function blockLines(blocks: Block[] | undefined): string[] {
  return (blocks ?? []).flatMap(block => {
    if (block.type === "header") return [(block.text as { text: string }).text];
    if (block.type === "section") {
      // A section's text, then each of its fields as its own line.
      const text = block.text ? [(block.text as { text: string }).text] : [];
      return [...text, ...((block.fields ?? []) as { text: string }[]).map(field => field.text)];
    }
    if (block.type === "context") {
      return [(block.elements as { text?: string }[]).map(element => element.text ?? "").join(" ")];
    }
    if (block.type === "rich_text") return [(block.elements as Element[]).map(richText).join("\n")];
    if (block.type === "card") {
      return (["title", "subtitle", "body", "subtext"] as const).flatMap(part =>
        block[part] ? [(block[part] as { text: string }).text] : []);
    }
    if (block.type === "table") return (block.rows as Element[][]).map(row => row.map(cell).join(" | "));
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
  url?: string;
  options?: { text: { text: string }; value: string; url?: string }[];
};

/** Every interactive element, in order: action rows, a card's actions and a section's button. */
export function blockControls(blocks: Block[] | undefined): Control[] {
  return (blocks ?? []).flatMap(block =>
    block.type === "actions" ? block.elements as Control[]
      : block.type === "card" ? block.actions as Control[] ?? []
      : block.type === "section" && block.accessory ? [block.accessory as Control]
      : []);
}

/** A message's blocks, then the blocks of each attachment, in the order Slack shows them. */
export function messageBlocks(message: { blocks?: Block[]; attachments?: { blocks?: Block[] }[] }): Block[] {
  return [...(message.blocks ?? []), ...(message.attachments ?? []).flatMap(attachment => attachment.blocks ?? [])];
}
