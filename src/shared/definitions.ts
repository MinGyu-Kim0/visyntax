import type { StructureNode } from "./structure";

type Entry = { frame: "function" | "class" | "module"; name: string; line: number | null };

export function indexDefinitions(nodes: readonly StructureNode[]) {
  const byName = new Map<string, StructureNode[]>();
  const parents = new Map<StructureNode, StructureNode>();
  const stack: StructureNode[] = [];
  const layers = new Map<number, StructureNode[]>();
  const entries = new Map<number, StructureNode | null>();

  for (const node of nodes) {
    const parent = stack[node.depth - 1];
    if (parent) parents.set(node, parent);
    stack[node.depth] = node;
    if (node.decorator) {
      const target = node.decorator.targetLine;
      const group = layers.get(target) ?? [];
      group.push(node);
      layers.set(target, group);
    }
    if (node.kind === "decorator" || node.kind === "call") continue;
    if (node.kind === "class" || node.kind === "function") {
      const matches = byName.get(node.label) ?? [];
      matches.push(node);
      byName.set(node.label, matches);
    }
    // 데코레이터가 있으면 첫 표현식의 행에서 원본 프레임이 시작될 수 있다.
    const first = layers.get(node.line)?.[0]?.decorator?.expressionLine;
    for (const line of first === undefined ? [node.line] : [first, node.line]) {
      entries.set(line, entries.has(line) ? null : node);
    }
  }

  function candidates(site: StructureNode) {
    const name = site.kind === "class" ? site.base : site.callee;
    if (!name) return [];
    if (site.definitionIndex !== undefined) {
      const target = nodes[site.definitionIndex];
      return target ? [target] : [];
    }
    const matches = byName.get(name);
    if (!matches) return [];
    const visible = new Set<StructureNode | undefined>([undefined]);
    for (let parent = parents.get(site); parent; parent = parents.get(parent)) visible.add(parent);
    return matches.filter((node) => node !== site && visible.has(parents.get(node)));
  }

  function at({ frame, name, line }: Entry) {
    if (frame === "module" || line === null) return;
    const node = entries.get(line);
    if (!node || node.label !== name || (node.kind === "class") !== (frame === "class")) return;
    return node;
  }

  function nameOf(node: StructureNode) {
    const owner = parents.get(node);
    return node.kind === "method" && owner?.kind === "class"
      ? owner.label + "." + node.label
      : node.label;
  }

  function resolve(entry: Entry) {
    const node = at(entry);
    return node && { nodeId: node.nodeId, label: nameOf(node) };
  }

  return { nodes, parents, layers, candidates, at, nameOf, resolve };
}

export type DefinitionIndex = ReturnType<typeof indexDefinitions>;
