import type { DefinitionIndex } from "./definitions";
import type { ObservedCall, Timeline } from "./playback";
import type { StructureNode } from "./structure";

interface Application {
  layer: StructureNode;
  call: ObservedCall;
  returned: StructureNode | undefined;
}

export interface DecoratorFlow {
  target: StructureNode;
  layers: StructureNode[];
  applications: Application[];
  uncertain: boolean;
}

function findSites(index: DefinitionIndex) {
  const flows: DecoratorFlow[] = [];
  const sites = new Map<number, { flow: DecoratorFlow; layer: StructureNode }>();
  for (const target of index.nodes) {
    if (target.kind !== "function" && target.kind !== "method") continue;
    const layers = index.layers.get(target.line);
    if (!layers) continue;
    const flow: DecoratorFlow = { target, layers, applications: [], uncertain: false };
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
  return flows;
}
