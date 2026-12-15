"""승인된 단일 파일의 실행 기록을 수집한다."""

import atexit
import gc
import inspect
import json
import linecache
import os
import sys
import traceback
from types import CodeType, FunctionType, ModuleType


SUSPENDABLE = inspect.CO_GENERATOR | inspect.CO_COROUTINE | inspect.CO_ASYNC_GENERATOR


def synchronous_codes(program):
    # 이름이나 경로가 같은 다른 모듈을 제외하고 승인한 코드 객체만 따라간다.
    pending = [program]
    while pending:
        code = pending.pop()
        if not code.co_flags & SUSPENDABLE:
            yield code
        pending.extend(value for value in code.co_consts if isinstance(value, CodeType))


def frame_kind(code):
    if code.co_name == "<module>":
        return "module"
    if not code.co_flags & inspect.CO_NEWLOCALS:
        return "class"
    return "function"


class Recorder:
    def __init__(self, program, send):
        # 종료 콜백까지 코드 객체를 유지해 다른 코드가 같은 주소를 재사용하지 않게 한다.
        self.codes = {id(code): code for code in synchronous_codes(program)}
        self.send = send
        self.seq = 0
        self.call_id = 0
        self.stack = []

    def enter(self, code):
        self.call_id += 1
        parent = self.stack[-1] if self.stack else None
        self.stack.append(self.call_id)
        return {"frame": frame_kind(code), "name": code.co_name[:120], "parentCallId": parent}

    def returned_function(self, value):
        # 래퍼가 이름을 바꿔도 진입할 때와 같은 코드 위치를 쓴다. 반환값은 보내지 않는다.
        if type(value) is not FunctionType:
            return None
        code = value.__code__
        if id(code) not in self.codes:
            return None
        return {"name": code.co_name[:120], "line": code.co_firstlineno - 1}

    def has_pending_finalizers(self):
        if not any(
            "__del__" in code.co_names or "__del__" in code.co_consts
            for code in self.codes.values()
        ):
            return False
        # 객체를 강제로 정리하거나 사용자 속성 접근자를 실행하지 않고 유형만 확인한다.
        checked = set()
        for obj in gc.get_objects():
            cls = type(obj)
            if id(cls) in checked or gc.is_finalized(obj):
                continue
            checked.add(id(cls))
            method = inspect.getattr_static(cls, "__del__", None)
            if type(method) is staticmethod or type(method) is classmethod:
                method = method.__func__
            if type(method) is FunctionType and id(method.__code__) in self.codes:
                return True
        return False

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
            returned = self.returned_function(arg)
            if returned:
                event["returnedFunction"] = returned
        self.send(event=event)
        return self.trace


def error_line(error, trace, name):
    line = error.lineno if isinstance(error, SyntaxError) and error.filename == name else None
    for frame, number in traceback.walk_tb(trace):
        if frame.f_code.co_filename == name:
            line = number
    return line - 1 if line and line > 0 else None


def exception_info(error, trace, name):
    return {
        "status": "exception",
        "name": type(error).__name__[:120],
        "line": error_line(error, trace, name),
    }


def prepare_exception_hook(error, request):
    # 저장본이 교체돼도 오류 출력에는 실행 시점의 원문을 사용한다.
    name = request["fileName"]
    source = request["source"]
    linecache.cache[name] = (len(source), None, source.splitlines(True), name)
    trace = error.__traceback__.tb_next
    missing = object()
    hook = getattr(sys, "excepthook", missing)

    # CPython이 예외 처리 블록을 벗어나 훅을 호출할 때 기록기 프레임을 제외한다.
    def report(kind, value, _trace):
        value.__traceback__ = trace
        sys.last_traceback = trace
        if hook is missing:
            del sys.excepthook
            print("sys.excepthook is missing", file=sys.stderr)
        else:
            sys.excepthook = hook
        if hook is missing or hook is sys.__excepthook__:
            traceback.print_exception(kind, value, trace)
            return
        try:
            hook(kind, value, trace)
        except BaseException as hook_error:
            hook_error.__traceback__ = hook_error.__traceback__.tb_next
            raise

    sys.excepthook = report
    return exception_info(error, trace, name)


def run(request, send, close):
    name = request["fileName"]
    recorder = None
    failure = None
    atexit.register(close)

    # atexit는 등록의 역순으로 실행한다. 사용자 콜백을 모두 관측한 뒤 기록을 닫는다.
    @atexit.register
    def finish():
        trace = sys.gettrace()
        sys.settrace(None)
        if sys.unraisablehook is report_exit_exception:
            sys.unraisablehook = previous_hook
        if failure is not None:
            send(end=failure)
        elif recorder is None or recorder.stack or trace != recorder.trace:
            send(end={"status": "interrupted"})
        elif recorder.has_pending_finalizers():
            send(end={"status": "pendingFinalizers"})
        else:
            send(end={"status": "complete"})

    def report_exit_exception(info):
        nonlocal failure
        # CPython은 종료 콜백의 미처리 예외를 이 경로로 알리고도 정상 종료할 수 있다.
        if failure is None and "atexit" in (info.err_msg or ""):
            failure = exception_info(info.exc_value, info.exc_traceback, name)
        previous_hook(info)

    def detach_child():
        # fork는 추적 함수, 종료 콜백과 파이프까지 복제한다. 원래 프로세스만 기록한다.
        sys.settrace(None)
        atexit.unregister(finish)
        close()

    if hasattr(os, "register_at_fork"):
        os.register_at_fork(after_in_child=detach_child)

    try:
        program = compile(request["source"], name, "exec", dont_inherit=True)
        module = ModuleType("__main__")
        module.__file__ = name
        sys.modules["__main__"] = module
        sys.argv = [name]
        sys.path.insert(0, os.path.dirname(name))
        recorder = Recorder(program, send)
        sys.settrace(recorder.trace)
        exec(program, module.__dict__)
    except SystemExit as error:
        code = error.code
        if code is not None and (not isinstance(code, int) or code != 0):
            failure = exception_info(error, error.__traceback__.tb_next, name)
        raise
    except BaseException as error:
        failure = prepare_exception_hook(error, request)
        raise
    finally:
        previous_hook = sys.unraisablehook
        sys.unraisablehook = report_exit_exception


def main():
    request = json.load(sys.stdin.buffer)
    if request["schemaVersion"] != 1:
        raise ValueError("지원하지 않는 기록 요청입니다.")
    os.set_inheritable(3, False)
    pipe = open(3, "w", encoding="ascii", newline="\n", buffering=1)

    def send(**packet):
        packet.update(schemaVersion=1, requestId=request["requestId"])
        pipe.write(json.dumps(packet, separators=(",", ":")) + "\n")

    run(request, send, pipe.close)


if __name__ == "__main__":
    main()
