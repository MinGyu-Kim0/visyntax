import type { KeyboardEvent } from "react";

export function focusNeighbor(event: KeyboardEvent<HTMLDivElement>) {
  const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
  const index = buttons.findIndex((button) => button === event.target);
  const next: Record<string, number> = {
    ArrowUp: index - 1,
    ArrowLeft: index - 1,
    ArrowDown: index + 1,
    ArrowRight: index + 1,
    Home: 0,
    End: buttons.length - 1,
  };
  const destination = next[event.key];
  if (destination === undefined) return;
  event.preventDefault();
  buttons[destination]?.focus();
}
