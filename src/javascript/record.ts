import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync, writeSync } from "node:fs";
import { findPackageJSON, registerHooks, runMain, stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
import { getCallSites } from "node:util";
import { schemaVersion } from "../shared/messages";
import { maxEvents } from "../shared/recording";
import type { TraceEnd, TraceEvent } from "../shared/trace";
import { createEvents } from "./events";
import { instrument, UnsupportedAsync } from "./instrument";

interface Input {
  fileName: string;
  requestId: number;
  source: string;
  schemaVersion: number;
}

function prepare(source: string, key: string, typescript: boolean) {
  if (
    typeof registerHooks !== "function" ||
    typeof getCallSites !== "function" ||
    (typescript && typeof stripTypeScriptTypes !== "function")
  )
    return { status: "unsupportedRuntime" } as const;
  try {
    const javascript = typescript ? stripTypeScriptTypes(source, { mode: "strip" }) : source;
    return instrument(javascript, key, source);
  } catch (error) {
    if (error instanceof UnsupportedAsync) return { status: "unsupportedAsync" } as const;
    if (error instanceof SyntaxError && typescript) return { status: "unsupportedTypeScript" } as const;
    throw error;
  }
}

function createSender(requestId: number) {
  let ended = false;
  return (packet: { event: TraceEvent } | { moduleReturned: true } | { end: TraceEnd }) => {
    if (ended) return;
    ended = "end" in packet;
    writeSync(3, JSON.stringify({ schemaVersion, requestId, ...packet }) + "\n");
    // Host가 마지막 패킷을 읽고 중단 신호를 보내기 전에 다음 문장에 도달할 수 있다.
    if ("event" in packet && packet.event.seq >= maxEvents) process.exit(0);
  };
}

export function recordScript() {
  const input: Input = JSON.parse(readFileSync(0, "utf8"));
  if (input.schemaVersion !== schemaVersion) throw new Error("Unknown recording version");
  const { fileName, source, requestId } = input;
  const send = createSender(requestId);
  const key = "__visyntax_" + randomBytes(16).toString("hex");
  const program = prepare(source, key, process.argv[2] === "typescript");
  if ("status" in program) return send({ end: program });
  const { code, originalLine, isModule } = program;
  const events = createEvents((event) => send({ event }), originalLine);
  function finish() {
    events.leave();
    // 이후 등록되는 exit 처리기도 관측할 수 있도록 본문 반환만 알린다.
    send({ moduleReturned: true });
  }
  Object.defineProperty(globalThis, key, { value: { ...events, finish } });
  // 사용자 모니터의 본문이 실행되면 현재 줄과 호출 스택이 달라진다.
  let unhandled: ReturnType<typeof events.exception> | undefined;
  const hasUserHandler = () => process.listenerCount("uncaughtException") > 1;
  let handledAtMonitor = false;
  process.on("uncaughtExceptionMonitor", (error) => {
    handledAtMonitor = process.hasUncaughtExceptionCaptureCallback() || hasUserHandler();
    unhandled = handledAtMonitor ? undefined : events.exception(error);
  });
  process.on("uncaughtException", (error) => {
    // prependOnceListener로 앞에 등록한 처리기는 이 시점에 이미 제거됐다.
    if (handledAtMonitor || hasUserHandler()) return;
    const { name, message, line } = unhandled ?? events.exception(error);
    send({ end: { status: "exception", name, line } });
    process.stderr.write(name + (message ? ": " + message : "") + "\n");
    // 종료 코드만 바꾸면 일반 Node.js 실행과 달리 예약한 작업까지 실행된다.
    process.exit(1);
  });
  events.enter("<module>", null);
  // ES 모듈은 runMain이 반환된 뒤 평가될 수 있어 본문 끝에서 종료를 관측한다.
  execute(fileName, code + "\n" + key + ".finish();", isModule);
}

function entryFormat(url: string, hint: string | null | undefined, isModule: boolean) {
  if (hint === "commonjs" || hint === "commonjs-typescript" || /\.c[jt]s$/.test(url))
    return "commonjs";
  if (hint === "module" || hint === "module-typescript" || /\.m[jt]s$/.test(url))
    return "module";
  // 초기 Node.js 22에서는 .ts에 형식 힌트가 없다. 이 경우에만 패키지의 명시적 설정을 본다.
  if (!hint && url.endsWith(".ts")) {
    const manifest = findPackageJSON("./", url);
    if (manifest?.endsWith("package.json")) {
      const { type }: { type?: unknown } = JSON.parse(readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""));
      if (type === "commonjs" || type === "module") return type;
    }
  }
  return isModule ? "module" : "commonjs";
}

function execute(fileName: string, source: string, isModule: boolean) {
  // argv는 열었던 경로를 유지한다. 모듈 형식과 의존성은 링크의 실제 대상을 기준으로 찾는다.
  const url = pathToFileURL(realpathSync(fileName)).href;
  let format: "module" | "commonjs" | undefined;
  registerHooks({
    resolve(specifier, context, next) {
      if (!context.parentURL && (specifier === "visyntax:entry" || specifier === url))
        return { url, shortCircuit: true };
      return next(specifier, context);
    },
    load(target, context, next) {
      if (target !== url) return next(target, context);
      // ESM으로 넘겨진 뒤에는 같은 파일이 형식 힌트 없이 다시 요청될 수 있다.
      format ??= entryFormat(url, context.format, isModule);
      return { source, format, shortCircuit: true };
    },
  });
  process.argv = [process.execPath, fileName];
  runMain("visyntax:entry");
}
