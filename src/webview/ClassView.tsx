import type { ClassRelations } from "../shared/classes";
import { SourceLink, type SourceLinks } from "./SourceLink";

interface Props {
  relations: ClassRelations;
  links: SourceLinks;
}

export function ClassView({ relations: { classes, instances }, links }: Props) {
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
              <div key={method.node.nodeId} className="method">
                <SourceLink
                  node={method.node}
                  links={links}
                  title={node.label + "." + method.node.label}
                >
                  <code>
                    <bdi>{method.node.label}</bdi>
                  </code>
                </SourceLink>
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
            ))}
          </div>
        );
      })}
      <Instances instances={instances} links={links} />
    </section>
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
