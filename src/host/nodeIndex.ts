import { compare, type Point, type SourceRange, type SyntaxNode } from "./analysis";

export interface EditorSelection extends SourceRange {
  active: Point;
}

function selectedIndex(nodes: SyntaxNode[], selection: EditorSelection) {
  // 소스 순서에서 안쪽 노드가 뒤에 온다. 전체 선택은 끝에 놓인 커서보다 우선한다.
  let containing = -1;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const { start, end } = nodes[i]!.range;
    if (compare(start, selection.start) === 0 && compare(end, selection.end) === 0) return i;
    if (
      containing < 0 &&
      compare(start, selection.active) <= 0 &&
      compare(selection.active, end) < 0
    ) {
      containing = i;
    }
  }
  return containing;
}

function candidates(nodes: SyntaxNode[], index: number) {
  const call = nodes[index];
  if (!call?.callee) return [];
  if (call.definitionIndex !== undefined) return [call.definitionIndex];
  const visible = new Set<number | undefined>([undefined]);
  let parent = call.parent;
  while (parent !== undefined) {
    visible.add(parent);
    parent = nodes[parent]!.parent;
  }
  return nodes.flatMap((node, i) => {
    const declaration = node.kind === "function" || node.kind === "class";
    return declaration && node.label === call.callee && visible.has(node.parent) ? [i] : [];
  });
}

export function createNodeIndex(sourceId: number, input: SyntaxNode[]) {
  const ranges = new Map<string, SourceRange>();
  const depths: number[] = [];
  const labels = input.map(({ kind, label, range }) => `${range.start.line}:${kind}:${label}`);
  const counts = new Map<string, number>();
  for (const key of labels) counts.set(key, (counts.get(key) ?? 0) + 1);
  const nodes = input.map(({ parent, range, ...fields }, i) => {
    const nodeId = `node-${sourceId}-${i}`;
    ranges.set(nodeId, range);
    const depth = parent === undefined ? 0 : depths[parent]! + 1;
    depths.push(depth);
    const node = { nodeId, ...fields, depth, line: range.start.line };
    return counts.get(labels[i]!) === 1 ? node : { ...node, character: range.start.character };
  });

  function focus(selection: EditorSelection) {
    const index = selectedIndex(input, selection);
    return {
      activeId: nodes[index]?.nodeId ?? null,
      definitionIds: candidates(input, index).map((i) => nodes[i]!.nodeId),
    };
  }

  function isDeclaration(id: string) {
    const kind = nodes.find((node) => node.nodeId === id)?.kind;
    return kind === "class" || kind === "function" || kind === "method";
  }

  return { nodes, focus, isDeclaration, rangeFor: (id: string) => ranges.get(id) };
}
