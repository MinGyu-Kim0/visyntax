import type { ReactNode } from "react";
import type { StructureNode } from "../shared/structure";
import type { SelectNode } from "./StructureView";

export interface SourceLinks {
  activeId: string | null;
  currentId: string | undefined;
  select: SelectNode;
}

interface LinkProps {
  links: SourceLinks;
  node: StructureNode;
  title: string;
  description?: string | undefined;
  tabIndex?: number;
  children: ReactNode;
}

export function SourceLink({ links, node, title, description, children, tabIndex }: LinkProps) {
  const declaration = node.kind !== "call" && node.kind !== "decorator";
  const place =
    node.line + 1 + "행" + (node.character !== undefined ? " " + (node.character + 1) + "열" : "");
  const selected = links.activeId === node.nodeId;
  const current = links.currentId === node.nodeId;
  return (
    <button
      className="source-link"
      tabIndex={tabIndex}
      aria-label={title + " · " + place}
      aria-current={selected ? "location" : undefined}
      data-current={current || undefined}
      aria-description={
        [current && "현재 실행 위치", description].filter(Boolean).join(" · ") || undefined
      }
      onClick={() => links.select(node.nodeId, declaration ? "selectDeclaration" : "selectNode")}
    >
      <span>{children}</span>
      <small>
        {current && <strong>현재</strong>}
        {selected && <strong>선택</strong>}
        {place}
      </small>
    </button>
  );
}
