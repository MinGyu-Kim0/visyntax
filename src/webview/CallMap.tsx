import { useMemo, type KeyboardEvent } from "react";
import { indexCallMap } from "../shared/callMap";
import type { DefinitionIndex } from "../shared/definitions";
import type { StructureNode } from "../shared/structure";
import { SourceLink, type SourceLinks } from "./SourceLink";

function focusNeighbor(event: KeyboardEvent<HTMLDivElement>) {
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

function Connector({ split, active }: { split: boolean; active: boolean }) {
  return (
    <span className="connector" data-active={active || undefined} aria-hidden="true">
      <svg viewBox="0 0 100 32" preserveAspectRatio="none">
        <path
          d={split ? "M50 0 V5 C50 23 85 9 85 26 V30" : "M50 0 V30"}
          vectorEffect="non-scaling-stroke"
          strokeDasharray="4 4"
        />
      </svg>
    </span>
  );
}

interface Props {
  index: DefinitionIndex;
  links: SourceLinks;
  hasRelations: boolean;
}

export function CallMap({ index, links, hasRelations }: Props) {
  const diagram = useMemo(() => indexCallMap(index), [index]);
  const model = diagram(links.activeId);
  if (!model || (hasRelations && !links.activeId)) return null;
  const { sites, owner, entry, target, total, candidateCount } = model;
  // 생성식과 장식된 함수는 각 관계 그림에서 다룬다. 특히 장식 전 원본을 호출 대상으로 단정하지 않는다.
  if (target && (target.kind === "class" || index.layers.has(target.line))) return null;
  const focusId = links.activeId ?? sites[0]!.nodeId;

  function source(node: StructureNode, role: string) {
    return (
      <SourceLink
        key={node.nodeId}
        node={node}
        links={links}
        title={"그림 · " + node.label + " " + role}
        tabIndex={node.nodeId === focusId ? 0 : -1}
      >
        <code>
          <bdi>{node.label}</bdi>
        </code>
      </SourceLink>
    );
  }

  return (
    <section className="relations call-map" aria-label="호출과 정의">
      <header>
        <h2>호출과 정의</h2>
        <span>정적 분석</span>
      </header>
      <div
        role="toolbar"
        aria-label="호출 위치와 정의 탐색"
        aria-description="방향키로 이동하고 Enter로 원문을 엽니다."
        onKeyDown={focusNeighbor}
      >
        {entry && (
          <div className="map-entry">
            {source(entry, "호출 위치")}
            <Connector split={false} active={false} />
          </div>
        )}
        <div className="map-scope">
          {owner && source(owner, "포함 범위")}
          <div className="map-sites">
            {sites.map((site) => source(site, "호출 위치"))}
          </div>
        </div>
        {target && (
          <>
            <div className="map-edges">
              {sites.map((site) => (
                <Connector
                  key={site.nodeId}
                  split={sites.length > 1}
                  active={site.nodeId === links.activeId || target.nodeId === links.activeId}
                />
              ))}
            </div>
            <div className="map-target">{source(target, "정의 후보")}</div>
          </>
        )}
      </div>
      <p>
        {target
          ? "호출식 " + total + "곳 · 점선은 같은 파일의 정의 후보입니다."
          : candidateCount
            ? "정의 후보가 " + candidateCount + "개입니다. 코드 구조에서 각각 확인하세요."
            : "같은 파일에서 정의 후보를 찾지 못했습니다."}
        {total > sites.length && " 다른 호출은 코드 구조에서 선택하세요."}
      </p>
    </section>
  );
}
