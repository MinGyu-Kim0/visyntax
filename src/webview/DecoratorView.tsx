import { useMemo, type ReactNode } from "react";
import type { DecoratorFlow } from "../shared/decorators";
import type { FlowStep, ObservedCall } from "../shared/playback";
import { FlowList, type FlowControls } from "./FlowList";
import { SourceLink, type SourceLinks } from "./SourceLink";

interface Props extends FlowControls {
  flows: DecoratorFlow[];
  links?: SourceLinks;
  status: string;
}

function Nest({
  flow,
  links,
  count,
  current,
}: {
  flow: DecoratorFlow;
  links: SourceLinks | undefined;
  count: number | undefined;
  current: ObservedCall | undefined;
}) {
  const { target, layers } = flow;
  const applying = flow.applications.find(({ call }) => call === current)?.layer;
  const running = current && flow.wrapperLayers.get(current.callId);
  function tag(node: typeof target) {
    const original = node === target;
    const wrapper = flow.wrapperDefinitions.get(node);
    const active = original ? current?.definition?.nodeId === node.nodeId : running === node;
    const phase = applying === node ? "적용 중" : active ? "실행 중" : undefined;
    const entries = original && count !== undefined ? "원본 진입 " + count + "회" : undefined;
    const label = (
      <>
        {original && "원본 "}
        <code>
          <bdi>{original ? flow.name : node.label}</bdi>
        </code>
        {wrapper && (
          <span className="wrapper">
            {" "}· <bdi>{wrapper.label}</bdi>
          </span>
        )}
        {original && count !== undefined && <strong> · {count}회</strong>}
        {phase && <strong className="phase">{phase}</strong>}
      </>
    );
    return (
      <div className="layer-title" key={node.nodeId} data-active-layer={phase}>
        {links ? (
          <SourceLink
            node={node}
            links={links}
            title={original ? "원본 " + flow.name : node.label}
            description={[entries, phase].filter(Boolean).join(" · ") || undefined}
          >
            {label}
          </SourceLink>
        ) : (
          <div className="layer-caption">{label}</div>
        )}
      </div>
    );
  }
  // 좁은 패널에서는 세 겹까지만 들여쓰고 나머지 @도 원문 순서로 보인다.
  let content: ReactNode = (
    <>
      {layers.slice(3).map(tag)}
      <div className="original">{tag(target)}</div>
    </>
  );
  for (const layer of layers.slice(0, 3).reverse()) {
    content = (
      <div className="layer">
        {tag(layer)}
        {content}
      </div>
    );
  }
  return content;
}

function Flow({ flow, ...controls }: FlowControls & { flow: DecoratorFlow }) {
  const applications = useMemo(
    () => new Map(flow.applications.map(({ call }) => [call.callId, call.name])),
    [flow],
  );
  function describe({ call, kind }: FlowStep) {
    if (applications.has(call.callId)) return call.name + " 적용";
    const layer = flow.wrapperLayers.get(call.callId)?.decorator?.name;
    const subject = layer ?? "원본 " + flow.name;
    if (kind === "call") return subject + " 진입" + (layer ? " · " + call.name : "");
    const parent =
      call.parentCallId &&
      (flow.wrapperLayers.get(call.parentCallId)?.decorator?.name ??
        applications.get(call.parentCallId));
    return subject + " 종료" + (parent ? " · " + parent + " 복귀" : "");
  }
  return (
    <>
      <FlowList title="정의할 때" steps={flow.definitionSteps} describe={describe} {...controls} />
      <FlowList title="호출할 때" steps={flow.steps} describe={describe} {...controls} />
    </>
  );
}

function limitation(flow: DecoratorFlow) {
  if (flow.untracked === "suspendable")
    return "원본 진입 횟수 확인 불가 · 제너레이터와 비동기 함수 본문은 추적하지 않습니다.";
  if (flow.untracked === "truncated") return "원본 진입 횟수 확인 불가 · 함수 이름이 너무 깁니다.";
  return "래퍼 연결 확인 불가 · 실행 기록에서 관측한 함수 이름을 확인하세요.";
}

export function DecoratorView({ flows, links, status, ...controls }: Props) {
  if (!flows.length) return null;
  const title = links ? "데코레이터" : "데코레이터 흐름";
  const complete = controls.playback.timeline && controls.playback.complete;
  return (
    <section className="relations" aria-label={title}>
      <header>
        <h2>{title}</h2>
        <span>{status}</span>
      </header>
      {flows.map((flow) => {
        const place = " · " + (flow.target.line + 1) + "행";
        const count =
          flow.originalCount > 0 || (complete && !flow.uncertain) ? flow.originalCount : undefined;
        return (
          <div
            className="decorated"
            key={flow.target.nodeId}
            role="group"
            aria-label={flow.name + place}
          >
            {!links && (
              <strong>
                <bdi>{flow.name}</bdi>
                {count !== undefined && " · 원본 진입 " + count + "회"}
                {place}
              </strong>
            )}
            <Nest
              flow={flow}
              links={links}
              count={count}
              current={controls.playback.step.frame?.call}
            />
            {flow.uncertain && <p>{limitation(flow)}</p>}
            <Flow flow={flow} {...controls} />
          </div>
        );
      })}
    </section>
  );
}
