import { useLayoutEffect, useRef } from "react";

export function useControlFocus(fallback: (group: HTMLDivElement) => HTMLElement | null) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const group = ref.current;
    // 비활성화된 조작부의 초점만 이어 간다. 편집기에서 입력 중인 경우는 제외한다.
    if (!group || !document.hasFocus()) return;
    const focused = document.activeElement;
    if (focused?.matches(":disabled") && group.contains(focused)) fallback(group)?.focus();
  });
  return ref;
}
