import type { ReactNode } from "react";
import type { DecoratorFlow } from "../shared/decorators";
import { SourceLink, type SourceLinks } from "./SourceLink";

interface Props {
  flows: DecoratorFlow[];
  links: SourceLinks;
  status: string;
}

function Nest({ flow, links }: { flow: DecoratorFlow; links: SourceLinks }) {
  const { target, layers } = flow;
  const tag = (layer: typeof target) => (
    <SourceLink key={layer.nodeId} node={layer} links={links} title={layer.label}>
      <code>
        <bdi>{layer.label}</bdi>
      </code>
    </SourceLink>
  );
  // 좁은 패널에서는 세 겹까지만 들여쓰고 나머지 @도 원문 순서로 보인다.
  let content: ReactNode = (
    <>
      {layers.slice(3).map(tag)}
      <div className="original">
        <SourceLink node={target} links={links} title={"원본 " + target.label}>
          <span>원본</span>{" "}
          <code>
            <bdi>{target.label}</bdi>
          </code>
        </SourceLink>
      </div>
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

export function DecoratorView({ flows, links, status }: Props) {
  if (!flows.length) return null;
  return (
    <section className="relations" aria-label="데코레이터">
      <header>
        <h2>데코레이터</h2>
        <span>{status}</span>
      </header>
      {flows.map((flow) => (
        <div className="decorated" key={flow.target.nodeId}>
          <Nest flow={flow} links={links} />
        </div>
      ))}
    </section>
  );
}
