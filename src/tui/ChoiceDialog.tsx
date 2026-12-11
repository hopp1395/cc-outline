import { Text, useInput } from "ink";
import { useState } from "react";
import { Dialog, type Layout } from "./layout.js";
import type { ChoiceOption } from "./resumeChoice.js";

export interface Choice<T extends string = string> {
  title: string;
  /** A few lines of detail below the title. */
  lines: string[];
  options: ChoiceOption<T>[];
  /** The option selected at first. */
  initial: number;
  onChoose: (id: T) => void;
}

const MAX_WIDTH = 64;

/**
 * Asks which of a few options to take: ↑↓ move (past disabled ones), Enter takes the selected one,
 * the digits take theirs at once, Esc cancels. Takes all keys while open.
 */
/** The columns a choice dialog's lines have, inside its border and padding. */
export const choiceRoom = (layout: Layout) => Math.min(MAX_WIDTH, layout.columns - 4) - 4;

export function ChoiceDialog<T extends string>({
  layout,
  choice,
  onClose,
}: {
  layout: Layout;
  choice: Choice<T>;
  onClose: () => void;
}) {
  const { options } = choice;
  const [selected, setSelected] = useState(choice.initial);
  const take = (i: number) => {
    const option = options[i];
    if (!option || option.disabled) return;
    choice.onChoose(option.id);
  };
  useInput((input, key) => {
    if (key.escape) return onClose();
    if (key.return) return take(selected);
    const digit = Number(input);
    if (Number.isInteger(digit) && digit >= 1 && digit <= options.length) return take(digit - 1);
    const step = key.upArrow ? -1 : key.downArrow ? 1 : 0;
    if (!step) return;
    for (let i = selected + step; i >= 0 && i < options.length; i += step) {
      if (!options[i]!.disabled) return setSelected(i);
    }
  });

  const width = Math.min(MAX_WIDTH, layout.columns - 4);
  // The digits of the options that can be taken.
  const takeable = options.flatMap((o, i) => (o.disabled ? [] : [i + 1]));
  // Title, blank, lines, blank, two rows per option, blank, keys, plus the border. Where that is taller than
  // the pane, only the selected option keeps its detail row.
  const zone = options.findIndex((o) => o.danger);
  const full = choice.lines.length + options.length * 2 + 7 + (zone >= 0 ? 1 : 0);
  const compact = full > layout.rows - 1;
  const height = compact ? choice.lines.length + options.length + 8 + (zone >= 0 ? 1 : 0) : full;
  return (
    <Dialog layout={layout} width={width} height={height}>
      <Text bold color="cyan" wrap="truncate">
        {choice.title}
      </Text>
      <Text> </Text>
      {choice.lines.map((line, i) => (
        <Text key={i} wrap="truncate">
          {line}
        </Text>
      ))}
      <Text> </Text>
      {options.map((o, i) => {
        const isSelected = i === selected;
        const rule =
          i === zone ? (
            <Text key={`${o.id}-zone`} color="red" wrap="truncate">
              {`── Danger zone ${"─".repeat(Math.max(0, width - 20))}`}
            </Text>
          ) : null;
        const label = (
          <Text key={`${o.id}-label`} wrap="truncate" dimColor={o.disabled !== undefined}>
            <Text color="yellow">{i + 1}</Text> <Text color="cyan">{isSelected ? "›" : " "}</Text>{" "}
            <Text bold={isSelected} inverse={isSelected} color={o.danger ? "red" : undefined}>{` ${o.label} `}</Text>
          </Text>
        );
        if (compact && !isSelected) return [rule, label];
        return [
          rule,
          label,
          <Text key={`${o.id}-detail`} wrap="truncate" dimColor color={o.disabled ? "yellow" : undefined}>
            {"     "}
            {o.disabled ?? o.detail}
          </Text>,
        ];
      })}
      <Text> </Text>
      <Text wrap="truncate">
        {/* Only what does something: ↑↓ with another option to go to, Enter on one that can be taken, the digits of those. */}
        {takeable.length > 1 && (
          <>
            <Text color="yellow">↑↓</Text> choose{"   "}
          </>
        )}
        {!options[selected]?.disabled && (
          <>
            <Text color="yellow">Enter</Text> ok{"   "}
          </>
        )}
        {takeable.length > 0 && (
          <>
            <Text color="yellow">{takeable.join(" ")}</Text> take{"   "}
          </>
        )}
        <Text color="yellow">Esc</Text> cancel
      </Text>
    </Dialog>
  );
}
