"""승인된 단일 파일의 실행 기록을 수집한다."""

import inspect
import json
import linecache
import os
import sys
import traceback
from types import CodeType, ModuleType


SUSPENDABLE = inspect.CO_GENERATOR | inspect.CO_COROUTINE | inspect.CO_ASYNC_GENERATOR


def synchronous_codes(program):
    # 이름이나 경로가 같은 다른 모듈을 제외하고 승인한 코드 객체만 따라간다.
    pending = [program]
    while pending:
        code = pending.pop()
        if not code.co_flags & SUSPENDABLE:
            yield id(code)
        pending.extend(value for value in code.co_consts if isinstance(value, CodeType))


def frame_kind(code):
    if code.co_name == "<module>":
        return "module"
    if not code.co_flags & inspect.CO_NEWLOCALS:
        return "class"
    return "function"


class Recorder:
    def __init__(self, program, send):
        self.codes = set(synchronous_codes(program))
        self.send = send
        self.seq = 0
        self.call_id = 0
        self.stack = []

    def enter(self, code):
        self.call_id += 1
        parent = self.stack[-1] if self.stack else None
        self.stack.append(self.call_id)
        return {"frame": frame_kind(code), "name": code.co_name[:120], "parentCallId": parent}

    def trace(self, frame, kind, arg):
        if id(frame.f_code) not in self.codes:
            return None

        self.seq += 1
        line = frame.f_lineno
        event = {
            "seq": self.seq,
            "kind": kind,
            "line": line - 1 if line and line > 0 else None,
        }
        if kind == "call":
            event.update(self.enter(frame.f_code))
        elif kind == "exception":
            event["name"] = arg[0].__name__[:120]
        event["callId"] = self.stack[-1]
        if kind == "return":
            self.stack.pop()
        self.send(event=event)
        return self.trace


def error_line(error, trace, name):
    line = error.lineno if isinstance(error, SyntaxError) and error.filename == name else None
    for frame, number in traceback.walk_tb(trace):
        if frame.f_code.co_filename == name:
            line = number
    return line - 1 if line and line > 0 else None


def report_exception(error, request, send):
    # 저장본이 교체돼도 오류 출력에는 실행 시점의 원문을 사용한다.
    name = request["fileName"]
    source = request["source"]
    linecache.cache[name] = (len(source), None, source.splitlines(True), name)
    trace = error.__traceback__.tb_next
    send(end={
        "status": "exception",
        "name": type(error).__name__[:120],
        "line": error_line(error, trace, name),
    })
    traceback.print_exception(type(error), error, trace)
    raise SystemExit(1)


def run(request, send):
    name = request["fileName"]
    try:
        program = compile(request["source"], name, "exec", dont_inherit=True)
    except SyntaxError as error:
        report_exception(error, request, send)
    module = ModuleType("__main__")
    module.__file__ = name
    sys.modules["__main__"] = module
    sys.argv = [name]
    sys.path.insert(0, os.path.dirname(name))
    recorder = Recorder(program, send)
    sys.settrace(recorder.trace)
    try:
        try:
            exec(program, module.__dict__)
        finally:
            sys.settrace(None)
    except BaseException as error:
        if not (isinstance(error, SystemExit) and error.code in (0, None)):
            report_exception(error, request, send)
    # 예외 전파 때도 return 값은 None이다. 실제 종료 결과와 열린 프레임을 확인한다.
    send(end={"status": "interrupted" if recorder.stack else "complete"})


def main():
    request = json.load(sys.stdin.buffer)
    if request["schemaVersion"] != 1:
        raise ValueError("지원하지 않는 기록 요청입니다.")
    os.set_inheritable(3, False)
    with open(3, "w", encoding="ascii", newline="\n", buffering=1) as pipe:
        def send(**packet):
            packet.update(schemaVersion=1, requestId=request["requestId"])
            pipe.write(json.dumps(packet, separators=(",", ":")) + "\n")

        run(request, send)


if __name__ == "__main__":
    main()
