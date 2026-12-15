import type { DefinitionIndex } from "./definitions";
import { callSteps, type FlowStep, type ObservedCall, type Timeline } from "./playback";
import type { StructureNode } from "./structure";

interface Application {
  layer: StructureNode;
  call: ObservedCall;
  returned: StructureNode | undefined;
}

export interface DecoratorFlow {
  target: StructureNode;
  name: string;
  untracked: "suspendable" | "truncated" | undefined;
  layers: StructureNode[];
  applications: Application[];
  uncertain: boolean;
  definitionSteps: FlowStep[];
  steps: FlowStep[];
  originalCount: number;
  wrapperDefinitions: Map<StructureNode, StructureNode | null>;
  wrapperLayers: Map<number, StructureNode>;
}

function findSites(index: DefinitionIndex) {
  const flows: DecoratorFlow[] = [];
  const sites = new Map<number, { flow: DecoratorFlow; layer: StructureNode }>();
  for (const target of index.nodes) {
    if (target.kind !== "function" && target.kind !== "method") continue;
    const layers = index.layers.get(target.line);
    if (!layers) continue;
    const untracked = target.suspendable
      ? "suspendable"
      : target.label.endsWith("…")
        ? "truncated"
        : undefined;
    const flow: DecoratorFlow = {
      target,
      name: index.nameOf(target),
      untracked,
      layers,
      applications: [],
      uncertain: !!untracked,
      definitionSteps: [],
      steps: [],
      originalCount: 0,
      wrapperDefinitions: new Map(),
      wrapperLayers: new Map(),
    };
    flows.push(flow);
    for (const layer of layers) {
      const { expressionLine, name } = layer.decorator!;
      if (!name) flow.uncertain = true;
      else sites.set(expressionLine, { flow, layer });
    }
  }
  return { flows, sites };
}

export function decoratorFlows(index: DefinitionIndex, timeline?: Timeline) {
  const { flows, sites } = findSites(index);
  if (!timeline || !flows.length) return flows;
  // @ 표현식의 계산과 적용은 같은 행에 나타난다. 정의를 실행한 부모의 직접 호출만 본다.
  for (const call of timeline.calls) {
    if (call.parentLine === null || call.parentCallId === null) continue;
    const site = sites.get(call.parentLine);
    if (!site) continue;
    const { flow, layer } = site;
    const owner = index.parents.get(flow.target);
    const parent = timeline.calls[call.parentCallId - 1]!;
    if (owner ? parent.definition?.nodeId !== owner.nodeId : parent.frame !== "module") continue;
    if (call.frame !== "function" || !call.definition || layer.decorator?.name !== call.name)
      continue;
    const code = timeline.exits.get(call.callId)?.returnedFunction;
    const returned = code && index.at({ frame: "function", ...code });
    flow.applications.push({ layer, call, returned });
    if (!returned) flow.uncertain = true;
  }
  for (const flow of flows) {
    const observed = new Set(flow.applications.map((a) => a.layer));
    if (flow.layers.some((layer) => !observed.has(layer))) flow.uncertain = true;
  }
  connectCalls(index, flows, timeline);
  return flows;
}

interface Wrapper {
  layer: StructureNode;
  flow: DecoratorFlow;
  since: number;
}

function definedInside(index: DefinitionIndex, node: StructureNode, call: ObservedCall) {
  return !!call.definition && index.parents.get(node)?.nodeId === call.definition.nodeId;
}

function forwardsResult(previous: Application | undefined, current: Application) {
  // 바깥 데코레이터가 직전 결과를 그대로 돌려주면 래퍼가 하나 더 생기지 않는다.
  return (
    previous &&
    previous.call.parentCallId === current.call.parentCallId &&
    previous.layer.line > current.layer.line &&
    previous.returned === current.returned
  );
}

function indexWrappers(index: DefinitionIndex, flows: DecoratorFlow[], timeline: Timeline) {
  const wrappers = new Map<string, Wrapper | null>();
  const applied = new Map<number, DecoratorFlow>();
  for (const flow of flows) {
    for (const [i, application] of flow.applications.entries()) {
      const { returned, call, layer } = application;
      applied.set(call.callId, flow);
      if (
        !returned ||
        returned === flow.target ||
        forwardsResult(flow.applications[i - 1], application)
      )
        continue;
      if (!definedInside(index, returned, call)) {
        flow.uncertain = true;
        continue;
      }
      const priorResult = flow.wrapperDefinitions.get(layer);
      flow.wrapperDefinitions.set(
        layer,
        priorResult === undefined || priorResult === returned ? returned : null,
      );
      // 같은 래퍼 코드가 여러 원본을 감쌀 수 있다. 코드 위치만으로 특정 원본에 배정하지 않는다.
      const prior = wrappers.get(returned.nodeId);
      if (prior === undefined) {
        wrappers.set(returned.nodeId, { layer, flow, since: timeline.exits.get(call.callId)!.seq });
      } else if (prior?.layer !== layer) {
        if (prior) prior.flow.uncertain = true;
        flow.uncertain = true;
        wrappers.set(returned.nodeId, null);
      }
    }
  }
  // deco(other)처럼 @ 밖에서도 같은 코드의 래퍼를 만들면 소속을 확정할 수 없다.
  for (const [id, exit] of timeline.exits) {
    if (applied.has(id) || !exit.returnedFunction) continue;
    const returned = index.at({ frame: "function", ...exit.returnedFunction });
    if (!returned) continue;
    const wrapper = wrappers.get(returned.nodeId);
    if (!wrapper || !definedInside(index, returned, timeline.calls[id - 1]!)) continue;
    wrapper.flow.uncertain = true;
    wrappers.delete(returned.nodeId);
  }
  return { wrappers, applied };
}

function connectCalls(index: DefinitionIndex, flows: DecoratorFlow[], timeline: Timeline) {
  const originals = new Map(flows.map((flow) => [flow.target.nodeId, flow]));
  const { wrappers, applied } = indexWrappers(index, flows, timeline);
  const applying = new Map<DecoratorFlow, number>();
  function append(flow: DecoratorFlow, step: FlowStep) {
    if (applying.get(flow)) flow.definitionSteps.push(step);
    else flow.steps.push(step);
  }
  for (const step of callSteps(timeline)) {
    const { call } = step;
    if (!call.definition) continue;
    const application = applied.get(call.callId);
    if (application) {
      // 적용 함수가 원본을 직접 실행할 수도 있다. 그 호출은 정의 구간에 남긴다.
      const depth = applying.get(application) ?? 0;
      applying.set(application, depth + (step.kind === "call" ? 1 : -1));
      if (step.kind === "call") application.definitionSteps.push(step);
    }
    const id = call.definition.nodeId;
    const original = originals.get(id);
    if (original) {
      append(original, step);
      if (step.kind === "call") original.originalCount++;
    }
    const wrapper = wrappers.get(id);
    if (wrapper && call.seq > wrapper.since) {
      wrapper.flow.wrapperLayers.set(call.callId, wrapper.layer);
      append(wrapper.flow, step);
    }
  }
}
