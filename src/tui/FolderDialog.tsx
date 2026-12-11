import { Text, useInput, usePaste } from "ink";
import stringWidth from "string-width";
import { useState } from "react";
import { editLine, insertable, lineOf, type LineState } from "../filter.js";
import { Dialog, type Layout } from "./layout.js";

const MAX_WIDTH = 72;

/**
 * Asks for a folder's path, filled with `initial` (selected, so typing replaces it): Enter hands it to `onSubmit`, which returns why
 * it can't be taken (shown red below the line) or undefined; Esc cancels. Every other key edits the path.
 */
export function FolderDialog({
  layout,
  title,
  lines,
  initial,
  onSubmit,
  onCancel,
}: {
  layout: Layout;
  title: string;
  /** A line or two below the title. */
  lines: string[];
  initial: string;
  onSubmit: (text: string) => string | undefined;
  onCancel: () => void;
}) {
  const [line, setLine] = useState<LineState>(() => lineOf(initial));
  const [error, setError] = useState<string>();
  useInput((input, key) => {
    if (key.escape) return onCancel();
    if (key.return) return setError(onSubmit(line.text));
    const next = editLine(line, input, key);
    if (next !== line) {
      setLine(next);
      setError(undefined);
    }
  });
  usePaste((text) => setLine((l) => editLine(l, insertable(text), {})));

  const width = Math.min(MAX_WIDTH, layout.columns - 4);
  // Inside the border and padding, less the prompt and a column for the cursor at the end.
  const room = width - 4 - 2 - 1;
  const { text, cursor, selected } = line;
  let start = 0;
  while (stringWidth(text.slice(start, cursor)) > room) start++;
  // Title, blank, lines, blank, input, error, blank, keys, plus the border.
  return (
    <Dialog layout={layout} width={width} height={lines.length + 9}>
      <Text bold color="cyan" wrap="truncate">
        {title}
      </Text>
      <Text> </Text>
      {lines.map((l, i) => (
        <Text key={i} wrap="truncate">
          {l}
        </Text>
      ))}
      <Text> </Text>
      <Text wrap="truncate">
        <Text color="yellow">› </Text>
        {selected ? (
          <>
            <Text inverse>{text.slice(start)}</Text>
            <Text inverse> </Text>
          </>
        ) : (
          <>
            {text.slice(start, cursor)}
            <Text inverse>{text.slice(cursor, cursor + 1) || " "}</Text>
            {text.slice(cursor + 1)}
          </>
        )}
      </Text>
      <Text color="red" wrap="truncate">
        {error ?? " "}
      </Text>
      <Text> </Text>
      <Text wrap="truncate">
        <Text color="yellow">Enter</Text> take it{"   "}
        <Text color="yellow">Esc</Text> cancel
        {text !== "" && (
          <>
            {"   "}
            <Text color="yellow">^U</Text> clear
          </>
        )}
      </Text>
    </Dialog>
  );
}
