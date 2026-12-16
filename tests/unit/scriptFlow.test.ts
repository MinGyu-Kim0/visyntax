import { transformSync } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createNodeIndex } from "../../src/host/nodeIndex";
import { analyzeScript } from "../../src/javascript/analyze";
import { indexDefinitions } from "../../src/shared/definitions";
import type { ScriptLanguage } from "../../src/shared/languages";
import { createTimeline } from "../../src/shared/playback";
import { TraceOrder, type TraceEvent } from "../../src/shared/trace";
import { scriptExample } from "../examples";

// M7의 고정 예제 실험이다. 확장의 실제 기록기는 scriptRecorder.test.ts에서 별도로 검사한다.
function fixture(language: ScriptLanguage) {
  const types = language === "typescript" ? "type Value = number;\n" : "";
  const body = scriptExample(language)
    .replaceAll(": number", ": Value")
    .replace("return n * 2;", 'enter("double"); return leave(n * 2);')
    .replace("const first =", 'enter("total");\n  const first =')
    .replace("return first + second;", "return leave(first + second);")
    .replace("console.log(total(3));", "const output = total(3);");
  return types + body + "console.log(JSON.stringify({ output, observations }));\n";
}

type Observation =
  | { kind: "call"; name: string; callId: number; parentCallId: number; site: string }
  | { kind: "return"; callId: number; value: number };

function observe(language: ScriptLanguage) {
  const source = `const observations = [], stack = [1];
let next = 1;
function enter(name) {
  const site = new Error().stack.split("\\n")[3];
  const callId = ++next;
  observations.push({ kind: "call", name, callId, parentCallId: stack.at(-1), site });
  stack.push(callId);
}
function leave(value) {
  observations.push({ kind: "return", callId: stack.pop(), value });
  return value;
}
` + fixture(language);
  const program =
    language === "javascript"
      ? source
      : transformSync(source, {
          loader: "ts",
          target: "node20",
          sourcefile: "sample.ts",
          sourcemap: "inline",
        }).code;
  const directory = mkdtempSync(join(tmpdir(), "visyntax-node-"));
  try {
    const file = join(directory, "sample.cjs");
    writeFileSync(file, program);
    const stdout = execFileSync(process.execPath, ["--enable-source-maps", file], {
      cwd: directory,
      env: {},
      encoding: "utf8",
      timeout: 3000,
    });
    const result: { output: number; observations: Observation[] } = JSON.parse(stdout);
    return { source, ...result };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function mapCalls(source: string, language: ScriptLanguage, observations: Observation[]) {
  const result = analyzeScript(source, language);
  if (result.status !== "ready") throw new Error("Missing structure");
  const index = createNodeIndex(1, result.nodes);
  const events: TraceEvent[] = [
    {
      kind: "call", frame: "module", name: "<module>", seq: 1,
      callId: 1, parentCallId: null, line: null,
    },
  ];
  const locations: number[] = [];
  for (const item of observations) {
    const { callId } = item;
    if (item.kind === "return") {
      events.push({ kind: "return", callId, seq: events.length + 1, line: null });
      continue;
    }
    const { name, parentCallId, site } = item;
    const match = site.match(/sample\.(ts|cjs):(\d+):(\d+)\)?$/);
    expect(match?.[1]).toBe(language === "typescript" ? "ts" : "cjs");
    const point = { line: Number(match![2]) - 1, character: Number(match![3]) - 1 };
    const focus = index.focus({ start: point, end: point, active: point });
    expect(focus.definitionIds).toHaveLength(1);
    const declaration = index.rangeFor(focus.definitionIds[0]!)!;
    expect(index.rangeFor(focus.activeId!)?.start).toEqual(point);
    expect(index.nodes.find((node) => node.nodeId === focus.activeId)?.callee).toBe(name);
    if (name === "double") locations.push(point.line);
    events.push({ kind: "line", callId: parentCallId, seq: events.length + 1, line: point.line });
    events.push({
      kind: "call", frame: "function", callId, parentCallId, name,
      seq: events.length + 1, line: declaration.start.line,
    });
  }
  events.push({ kind: "return", callId: 1, seq: events.length + 1, line: null });
  const order = new TraceOrder();
  expect(events.every((event) => order.append(event)) && order.canEnd("complete")).toBe(true);
  const timeline = createTimeline(events, indexDefinitions(index.nodes).resolve);
  return { timeline, locations };
}

it.each(["javascript", "typescript"] as const)(
  "maps two real Node.js calls and returns back to the original %s code",
  (language) => {
    const { source, output, observations } = observe(language);
    expect(output).toBe(14);
    const { timeline, locations } = mapCalls(source, language, observations);
    expect(timeline.calls.slice(2).map((call) => [call.callId, call.definition?.label])).toEqual([
      [3, "double"],
      [4, "double"],
    ]);
    const returns = observations.filter((item) => item.kind === "return");
    expect(returns.map((item) => item.value)).toEqual([6, 8, 14]);
    expect(new Set(locations).size).toBe(2);
    for (const [i, id] of [3, 4].entries()) {
      const after = timeline.steps[timeline.exits.get(id)!.seq]!;
      expect(after.frame?.call.name).toBe("total");
      expect(after.line).toBe(locations[i]);
    }
  },
);
