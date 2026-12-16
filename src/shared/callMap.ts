import type { DefinitionIndex } from "./definitions";
import type { StructureNode } from "./structure";

export function indexCallMap(index: DefinitionIndex) {
  const incoming = new Map<StructureNode, StructureNode[]>();
  let overview: StructureNode | undefined;
  for (const node of index.nodes) {
    if (!node.callee) continue;
    const matches = index.candidates(node);
    if (matches.length !== 1) continue;
    const target = matches[0]!;
    // 생성식과 장식된 함수 호출은 각각의 관계 그림에서 다룬다.
    // 내부 호출을 선택해도 바깥 호출에서 클래스 본문이나 장식 전 원본으로 선을 잇지 않는다.
    if (target.kind === "class" || index.layers.has(target.line)) continue;
    const calls = incoming.get(target) ?? [];
    calls.push(node);
    incoming.set(target, calls);
    if (!overview || calls.length > incoming.get(overview)!.length) overview = target;
  }

  function container(site: StructureNode) {
    let parent = index.parents.get(site);
    while (parent?.kind === "call") parent = index.parents.get(parent);
    return parent;
  }

  return (activeId: string | null) => {
    const active = activeId === null ? undefined : index.nodes.find((n) => n.nodeId === activeId);
    let target = activeId === null ? overview : active;
    if (active?.kind === "call") {
      if (!active.callee) return;
      const candidates = index.candidates(active);
      if (candidates.length !== 1)
        return { sites: [active], total: 1, candidateCount: candidates.length };
      target = candidates[0];
    }
    if (!target) return;
    const calls = incoming.get(target);
    if (!calls) return;
    // 두 위치를 나란히 놓고, 세 번째부터는 선택한 호출과 바로 앞 호출을 비교한다.
    const start = active ? Math.max(0, calls.indexOf(active) - 1) : 0;
    const sites = calls.slice(start, start + 2);
    const parent = container(sites[0]!);
    const owner = !sites[1] || container(sites[1]) === parent ? parent : undefined;
    const entries = owner && owner !== target ? incoming.get(owner) : undefined;
    const entry = entries?.length === 1 ? entries[0] : undefined;
    return { sites, total: calls.length, target, owner, entry, candidateCount: 1 };
  };
}
