import { useState } from "react";
import type { ClassRelations, MethodInfo } from "../shared/classes";
import { SourceLink, type SourceLinks } from "./SourceLink";

interface Props {
  relations: ClassRelations;
  links: SourceLinks;
}

export function ClassView({ relations: { classes, instances }, links }: Props) {
  const [pair, compare] = useState<MethodInfo | null>(null);
  if (!classes.length) return null;
  return (
    <section className="relations" aria-label="클래스 관계">
      <h2>클래스 관계</h2>
      <p>상속과 예상 타입은 이름으로 찾은 후보입니다.</p>
      {classes.map(({ node, base, methods }) => {
        const inheritance = base
          ? base.label + " 상속"
          : base === null
            ? "상속 대상 확인 불가"
            : undefined;
        return (
          <div className="class-box" key={node.nodeId}>
            <SourceLink
              node={node}
              links={links}
              title={node.label + " 선언"}
              description={inheritance}
            >
              <code>
                <bdi>{node.label}</bdi>
              </code>
              {inheritance && (
                <span>
                  {" "}
                  · <bdi>{inheritance}</bdi>
                </span>
              )}
            </SourceLink>
            {methods.map((method) => (
              <MethodRow
                key={method.node.nodeId}
                method={method}
                owner={node.label}
                links={links}
                pair={pair}
                compare={compare}
              />
            ))}
          </div>
        );
      })}
      <Instances instances={instances} links={links} />
    </section>
  );
}

interface MethodProps {
  method: MethodInfo;
  owner: string;
  links: SourceLinks;
  pair: MethodInfo | null;
  compare(pair: MethodInfo | null): void;
}

function MethodRow({ method, owner, links, pair, compare }: MethodProps) {
  const title = owner + "." + method.node.label;
  const child = pair?.node === method.node;
  const role = child ? "자식" : pair?.overrides === method.node ? "부모" : undefined;
  return (
    <div className="method" data-compare={role}>
      <SourceLink
        node={method.node}
        links={links}
        title={title}
        description={role && role + " 메서드"}
      >
        <code>
          <bdi>{method.node.label}</bdi>
        </code>
        {role && <strong> · {role}</strong>}
      </SourceLink>
      {method.overrides && (
        <button
          className="compare"
          aria-pressed={child}
          aria-label={title + " 재정의 비교 · 부모 " + (method.overrides.line + 1) + "행"}
          onClick={() => compare(child ? null : method)}
        >
          재정의 비교 · 부모 {method.overrides.line + 1}행
        </button>
      )}
      {method.overrides === null && <small>재정의 확인 불가</small>}
      {method.superCalls.map((call) => (
        <SourceLink
          key={call.nodeId}
          node={call}
          links={links}
          title={call.label}
          description="상위 구현 호출 구문"
        >
          <code>
            <bdi>{call.label}</bdi>
          </code>{" "}
          · 상위 구현 호출 구문
        </SourceLink>
      ))}
    </div>
  );
}

function Instances({
  instances,
  links,
}: Pick<ClassRelations, "instances"> & { links: SourceLinks }) {
  if (!instances.length) return null;
  return (
    <section className="instances" aria-label="인스턴스 생성 위치">
      <h3>인스턴스 생성 위치</h3>
      {instances.map(({ node, target }) => {
        const title = node.assignedTo ? node.assignedTo + " = " + node.label : node.label;
        const type = "예상 타입 " + (target?.label ?? "확인 불가");
        return (
          <SourceLink key={node.nodeId} node={node} links={links} title={title} description={type}>
            <code>
              <bdi>{title}</bdi>
            </code>{" "}
            · <bdi>{type}</bdi>
          </SourceLink>
        );
      })}
    </section>
  );
}
