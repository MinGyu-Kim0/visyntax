import type { KeyboardEvent } from "react";

export function moveListFocus(
  list: HTMLElement | null,
  event: KeyboardEvent<HTMLButtonElement>,
  index: number,
) {
  if (!list) return;
  let next: number;
  switch (event.key) {
    case "ArrowUp":
      next = Math.max(index - 1, 0);
      break;
    case "ArrowDown":
      next = Math.min(index + 1, list.children.length - 1);
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = list.children.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  list.children[next]?.querySelector("button")?.focus();
}
