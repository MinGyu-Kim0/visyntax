import { useLayoutEffect, useRef, type FocusEvent } from "react";

export function useControlFocus(fallback: (group: HTMLDivElement) => HTMLElement | null) {
  const ref = useRef<HTMLDivElement>(null);
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const group = ref.current;
    const control = focused.current;
    if (!control?.matches(":disabled")) return;
    focused.current = null;
    // VS Code 1.100은 버튼이 비활성화되는 순간 초점을 body로 먼저 옮긴다.
    const active = document.activeElement;
    if (active !== control && active !== document.body) return;
    if (document.hasFocus() && group?.contains(control)) fallback(group)?.focus();
  });
  return {
    ref,
    onFocus(event: FocusEvent<HTMLDivElement>) {
      focused.current = event.target;
    },
    onBlur(event: FocusEvent<HTMLDivElement>) {
      if (!event.target.matches(":disabled")) focused.current = null;
    },
  };
}
