import { randomBytes } from "node:crypto";
import { readFileSync, writeSync } from "node:fs";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
import { schemaVersion } from "../shared/messages";
import type { TraceEnd, TraceEvent } from "../shared/trace";
import { createEvents } from "./events";
import { instrument } from "./instrument";

interface Input {
  fileName: string;
  requestId: number;
  source: string;
  schemaVersion: number;
}

export function recordScript() {
  const input: Input = JSON.parse(readFileSync(0, "utf8"));
  if (input.schemaVersion !== schemaVersion) throw new Error("Unknown recording version");
  const { fileName, source, requestId } = input;
  function send(packet: { event: TraceEvent } | { end: TraceEnd }) {
    writeSync(3, JSON.stringify({ schemaVersion, requestId, ...packet }) + "\n");
  }
  const key = "__visyntax_" + randomBytes(16).toString("hex");
  const javascript = process.argv[2] === "typescript"
    ? stripTypeScriptTypes(source, { mode: "strip" })
    : source;
  const { code, originalLine } = instrument(javascript, key);
  const events = createEvents((event) => send({ event }), originalLine);
  Object.defineProperty(globalThis, key, { value: events });
  events.enter("<module>", null);
  execute(fileName, code);
  events.leave();
  send({ end: { status: "complete" } });
}

// 진입 파일만 승인한 문자열로 공급하고 의존성은 원래 파일을 기준으로 찾는다.
function execute(fileName: string, source: string) {
  const url = pathToFileURL(fileName).href;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "visyntax:entry") return { url, shortCircuit: true };
      return next(specifier, context);
    },
    load(target, context, next) {
      if (target === url) return { source, format: "commonjs", shortCircuit: true };
      return next(target, context);
    },
  });
  process.argv = [process.execPath, fileName];
  try {
    createRequire(fileName)("visyntax:entry");
  } finally {
    hooks.deregister();
  }
}
