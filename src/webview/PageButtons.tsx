import { useControlFocus } from "./useControlFocus";

interface PageButtonsProps {
  title: string;
  playing?: boolean;
  start: number;
  size: number;
  total: number;
  onChange(start: number): void;
}

export function PageButtons({ title, playing, start, size, total, onChange }: PageButtonsProps) {
  const group = useControlFocus((el) => el.querySelector<HTMLButtonElement>("button:enabled"));
  if (total <= size) return null;
  return (
    <div className="pages" ref={group} role="group" aria-label={title + " 묶음"}>
      <button disabled={start === 0} onClick={() => onChange(start - size)}>
        이전 {size}개
      </button>
      <span role="status" aria-live={playing ? "off" : "polite"}>
        {start + 1}–{Math.min(start + size, total)} / {total.toLocaleString("ko-KR")}
      </span>
      <button disabled={start + size >= total} onClick={() => onChange(start + size)}>
        다음 {size}개
      </button>
    </div>
  );
}
