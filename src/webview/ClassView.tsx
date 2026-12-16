import { useMemo, useState } from "react";
import type { StructureNode } from "../shared/structure";
import type { ClassInfo, ClassRelations, MethodInfo } from "../shared/classes";
import { SourceLink, type SourceLinks } from "./SourceLink";
import { FlowList, type FlowControls } from "./FlowList";
import { callName, describeReturn } from "./traceLabels";

interface Props extends FlowControls {
  relations: ClassRelations;
  links?: SourceLinks;
  status: string;
}

export function ClassView({
  relations: { classes, instances, steps },
  links,
  status,
  ...controls
}: Props) {
  const [pair, compare] = useState<MethodInfo | null>(null);
  const edges = useMemo(() => inheritanceEdges(classes), [classes]);
  const creations = useMemo(() => groupInstances(instances), [instances]);
  if (!classes.length) return null;
  const flow = (
    <FlowList
      title="메서드 호출 순서"
      columns={2}
      steps={steps}
      {...controls}
      describe={({ call, kind, seq }) =>
        kind === "call"
          ? callName(call) + " 진입"
          : describeReturn(callName(call), controls.playback.timeline?.steps[seq]?.frame?.call)
      }
    />
  );
  if (!links)
    return steps.length ? (
      <section className="relations" aria-label="메서드 흐름">
        {flow}
      </section>
    ) : null;
  return (
    <section className="relations" aria-label="클래스 관계">
      <header>
        <h2>클래스 관계</h2>
        <span>{status}</span>
      </header>
      <p>상속과 예상 타입은 이름으로 찾은 후보입니다.</p>
      {edges.map((edge, i) => {
        const { node, base, methods, calls } = edge;
        const inheritance = base
          ? base.label + " 상속"
          : base === null
            ? "상속 대상 확인 불가"
            : undefined;
        return (
          <div className="class-group" key={node.nodeId}>
            <Inheritance
              edge={edge}
              adjacent={!!base && classes[i - 1]?.node === base && !creations.has(base)}
              links={links}
              pair={pair}
            />
            <div className="class-box">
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
                  connected={calls}
                  owner={node.label}
                  links={links}
                  pair={pair}
                  compare={compare}
                />
              ))}
            </div>
            <Instances sites={creations.get(node)} links={links} />
          </div>
        );
      })}
      <Instances sites={creations.get(null)} links={links} />
      {flow}
    </section>
  );
}

function SuperLink({ call, links }: { call: StructureNode; links: SourceLinks }) {
  return (
    <SourceLink node={call} links={links} title={call.label} description="상위 구현 호출 구문">
      <code>
        <bdi>{call.label}</bdi>
      </code>{" "}
      상위 구현 호출 구문
    </SourceLink>
  );
}

interface ClassEdge extends ClassInfo {
  calls: Set<StructureNode>;
  direct: Set<StructureNode>;
}

function inheritanceEdges(classes: ClassInfo[]): ClassEdge[] {
  const owners = new Map<StructureNode, StructureNode>();
  for (const { node, methods } of classes) {
    for (const method of methods) owners.set(method.node, node);
  }
  return classes.map(({ node, base, methods }) => {
    const calls = new Set<StructureNode>();
    const direct = new Set<StructureNode>();
    for (const { node: method, overrides, superCalls } of methods) {
      // 같은 이름의 직접 재정의만 두 선언 사이에 놓는다. 나머지는 원래 메서드에 남긴다.
      if (!overrides || owners.get(overrides) !== base) continue;
      direct.add(method);
      for (const call of superCalls) {
        if (call.superMethod === overrides.label) calls.add(call);
      }
    }
    return { node, base, methods, calls, direct };
  });
}

function Inheritance({
  edge,
  adjacent,
  links,
  pair,
}: {
  edge: ClassEdge;
  adjacent: boolean;
  links: SourceLinks;
  pair: MethodInfo | null;
}) {
  const { node, base, direct, calls } = edge;
  if (!base) return null;
  const comparing = pair && direct.has(pair.node) && pair.overrides;
  return (
    <div className="inheritance" role="group" aria-label={node.label + "에서 " + base.label + " 상속"}>
      {!adjacent && (
        <SourceLink node={base} links={links} title={"상속 대상 " + base.label}>
          상속 대상{" "}
          <code>
            <bdi>{base.label}</bdi>
          </code>
        </SourceLink>
      )}
      <div className="bridges">
        {calls.size > 0 && (
          <div className="super-path">
            {[...calls].map((call) => (
              <SuperLink key={call.nodeId} call={call} links={links} />
            ))}
          </div>
        )}
        <div className="base-path">
          <span>
            상속
            {comparing && (
              <strong>{comparing.line + 1}행과 {pair.node.line + 1}행 비교</strong>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}

interface MethodProps {
  connected: ReadonlySet<StructureNode>;
  method: MethodInfo;
  owner: string;
  links: SourceLinks;
  pair: MethodInfo | null;
  compare(pair: MethodInfo | null): void;
}

function MethodRow({ method, owner, links, pair, compare, connected }: MethodProps) {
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
      {method.superCalls.map((call) =>
        connected.has(call) ? null : <SuperLink key={call.nodeId} call={call} links={links} />,
      )}
    </div>
  );
}

type Sites = ClassRelations["instances"];

function groupInstances(instances: Sites) {
  const groups = new Map<StructureNode | null, Sites>();
  for (const instance of instances) {
    const group = groups.get(instance.target) ?? [];
    group.push(instance);
    groups.set(instance.target, group);
  }
  return groups;
}

function Instances({ sites, links }: { sites: Sites | undefined; links: SourceLinks }) {
  if (!sites?.length) return null;
  const { target } = sites[0]!;
  const name = target ? target.label + " " + (target.line + 1) + "행" : "확인 불가";
  const type = "예상 타입 " + (target?.label ?? "확인 불가");
  return (
    <section
      className="instances"
      aria-label={"인스턴스 생성 위치 · " + name}
      data-linked={!!target || undefined}
    >
      <h3>인스턴스 생성 위치</h3>
      <div className="sites">
        {sites.map(({ node }) => {
          const title = node.assignedTo ? node.assignedTo + " = " + node.label : node.label;
          return (
            <SourceLink key={node.nodeId} node={node} links={links} title={title} description={type}>
              <code>
                <bdi>{target && node.assignedTo ? node.assignedTo : title}</bdi>
              </code>
              <bdi>{type}</bdi>
            </SourceLink>
          );
        })}
      </div>
    </section>
  );
}
