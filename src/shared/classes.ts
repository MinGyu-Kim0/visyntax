import type { DefinitionIndex } from "./definitions";
import { callSteps, type FlowStep, type Timeline } from "./playback";
import type { StructureNode } from "./structure";

// undefined는 해당 관계가 없고, null은 후보를 하나로 좁힐 수 없는 경우다.
export interface MethodInfo {
  node: StructureNode;
  overrides: StructureNode | null | undefined;
  superCalls: StructureNode[];
}

export interface ClassInfo {
  node: StructureNode;
  base: StructureNode | null | undefined;
  methods: MethodInfo[];
}

interface Creation {
  node: StructureNode;
  target: StructureNode | null;
}

function classCandidate(index: DefinitionIndex, site: StructureNode) {
  const candidates = index.candidates(site);
  if (!candidates.some((node) => node.kind === "class")) return;
  return candidates.length === 1 ? candidates[0]! : null;
}

function inherited(node: ClassInfo, method: StructureNode, classes: Map<StructureNode, ClassInfo>) {
  if (method.canOverride === false) return;
  const seen = new Set([node.node]);
  while (node.base) {
    if (seen.has(node.base)) return null;
    seen.add(node.base);
    node = classes.get(node.base)!;
    const methods = node.methods.filter(
      (m) => m.node.label === method.label && m.node.canOverride !== false,
    );
    if (methods.length) return methods.length === 1 ? methods[0]!.node : null;
  }
  return node.base;
}

export function classRelations(index: DefinitionIndex, timeline?: Timeline) {
  const classes = new Map<StructureNode, ClassInfo>();
  const methods = new Map<string, MethodInfo>();
  const instances: Creation[] = [];
  for (const node of index.nodes) {
    if (node.kind === "class") {
      const base = typeof node.base === "string" ? (classCandidate(index, node) ?? null) : node.base;
      classes.set(node, { node, base, methods: [] });
    }
    if (node.kind === "method") {
      const owner = index.parents.get(node);
      const method: MethodInfo = { node, overrides: undefined, superCalls: [] };
      if (owner) classes.get(owner)?.methods.push(method);
      methods.set(node.nodeId, method);
    }
    if (node.superMethod) {
      let parent = index.parents.get(node);
      while (parent?.kind === "call") parent = index.parents.get(parent);
      if (parent) methods.get(parent.nodeId)?.superCalls.push(node);
    }
    if (node.callee) {
      const target = classCandidate(index, node);
      if (target !== undefined) instances.push({ node, target });
    }
  }
  for (const cls of classes.values()) {
    for (const method of cls.methods) method.overrides = inherited(cls, method.node, classes);
  }
  const steps: FlowStep[] = [];
  if (timeline && methods.size) {
    for (const step of callSteps(timeline)) {
      if (step.call.definition && methods.has(step.call.definition.nodeId)) steps.push(step);
    }
  }
  return { classes: [...classes.values()], instances, steps };
}

export type ClassRelations = ReturnType<typeof classRelations>;
