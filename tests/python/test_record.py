import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "src" / "python" / "record.py"
EXAMPLE = """def double(n):
    return n * 2

def total(n):
    first = double(n)
    second = double(n + 1)
    return first + second

print(total(3))
"""
# 테스트에서도 프로그램의 두 출력과 관측용 파일 설명자 3을 구별한다.
LAUNCH = """import os, runpy, sys
fd = os.open("events", os.O_CREAT | os.O_WRONLY)
if fd != 3:
    os.dup2(fd, 3)
    os.close(fd)
runpy.run_path(sys.argv[1], run_name="__main__")
"""


class RecordingTests(unittest.TestCase):
    def record(self, source, *, code=0):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / "한 글.py"
            file.write_text("raise AssertionError('disk copy')", encoding="utf-8")
            (file.parent / "helper.py").write_text("def other(): return 7", encoding="utf-8")
            request = {
                "schemaVersion": 1,
                "requestId": 12,
                "source": source,
                "fileName": str(file),
            }
            result = subprocess.run(
                [sys.executable, "-I", "-S", "-B", "-u", "-X", "utf8", "-c", LAUNCH, str(SCRIPT)],
                cwd=folder,
                input=json.dumps(request).encode(),
                capture_output=True,
                timeout=5,
            )
            self.assertEqual(result.returncode, code, result.stderr.decode())
            packets = [json.loads(line) for line in (file.parent / "events").read_bytes().splitlines()]
        self.assertTrue(packets, "추적 이벤트가 없습니다.")
        for packet in packets:
            self.assertEqual(packet["schemaVersion"], 1)
            self.assertEqual(packet["requestId"], 12)
        self.events = [packet["event"] for packet in packets[:-1]]
        for seq, event in enumerate(self.events, 1):
            self.assertEqual(event["seq"], seq)
        self.calls = [event for event in self.events if event["kind"] == "call"]
        self.end = packets[-1]["end"]
        self.stdout = result.stdout.decode()
        self.stderr = result.stderr.decode()

    def test_repeated_calls_rejoin_the_same_parent(self):
        self.record(EXAMPLE)
        self.assertEqual(self.stdout, "14\n")
        self.assertEqual(self.stderr, "")
        self.assertEqual(self.end, {"status": "complete"})
        self.assertEqual(
            [(call["name"], call["callId"], call["parentCallId"]) for call in self.calls],
            [("<module>", 1, None), ("total", 2, 1), ("double", 3, 2), ("double", 4, 2)],
        )
        self.assertEqual(self.calls[0]["frame"], "module")
        for child, line in [(3, 5), (4, 6)]:
            exit_event = next(e for e in self.events if e["callId"] == child and e["kind"] == "return")
            resumed = self.events[exit_event["seq"]]
            self.assertEqual((resumed["kind"], resumed["callId"], resumed["line"]), ("line", 2, line))
        for event in self.events:
            self.assertTrue(event["line"] is None or 0 <= event["line"] < 9)

    def test_recursive_frames_have_distinct_ids_and_unwind_in_reverse(self):
        self.record("def f(n):\n    if n: f(n-1)\nf(3)")
        self.assertEqual([e["callId"] for e in self.calls], [1, 2, 3, 4, 5])
        self.assertEqual([e["parentCallId"] for e in self.calls], [None, 1, 2, 3, 4])
        exits = [e["callId"] for e in self.events if e["kind"] == "return"]
        self.assertEqual(exits, [5, 4, 3, 2, 1])

    def test_only_identifies_returned_functions_from_the_approved_snapshot(self):
        self.record("""import helper
def log(fn):
    def wrapper():
        return fn()
    wrapper.__name__ = "renamed"
    return wrapper
@log
def original():
    return "private"
def foreign():
    return helper.other
class LooksLikeFunction:
    @property
    def __code__(self):
        raise AssertionError("attribute access")
def instance():
    return LooksLikeFunction()
original()
foreign()
instance()
""")
        self.assertEqual(self.end, {"status": "complete"})
        targets = [e for e in self.events if "returnedFunction" in e]
        self.assertEqual(len(targets), 1)
        self.assertEqual(targets[0]["kind"], "return")
        self.assertEqual(targets[0]["callId"], self.calls[1]["callId"])
        self.assertEqual(targets[0]["returnedFunction"], {"name": "wrapper", "line": 2})
        self.assertNotIn("private", json.dumps(self.events))
        self.assertNotIn("renamed", json.dumps(self.events))

    def test_runs_snapshot_as_main_in_the_file_directory_with_closed_input(self):
        self.record("""import __main__, os, sys
assert __main__.__dict__ is globals()
assert __name__ == "__main__" and __file__ == os.path.abspath("한 글.py")
assert sys.argv == [__file__] and sys.stdin.read() == ""
assert sys.flags.isolated and sys.flags.no_site
print('한😀')
print('경고', file=sys.stderr)
""")
        self.assertEqual(self.stdout, "한😀\n")
        self.assertEqual(self.stderr, "경고\n")

    def test_only_synchronous_target_code_on_the_main_thread_is_traced(self):
        self.record("""import helper, threading
class ClassBody:
    def method(self):
        return helper.other()
def elsewhere():
    pass
def stream():
    yield 1
thread = threading.Thread(target=elsewhere)
thread.start()
thread.join()
assert list(stream()) == [1]
print(ClassBody().method())
""")
        self.assertEqual(self.stdout, "7\n")
        self.assertEqual(
            [(call["name"], call["frame"]) for call in self.calls],
            [("<module>", "module"), ("ClassBody", "class"), ("method", "function")],
        )

    def test_caught_exception_does_not_end_recording_or_capture_variable_values(self):
        self.record("""def caught():
    try:
        raise ValueError('not collected')
    except ValueError:
        return None
caught()
print('continued')
""")
        self.assertEqual(self.end, {"status": "complete"})
        self.assertEqual(self.stdout, "continued\n")
        self.assertEqual(self.stderr, "")
        exceptions = [e for e in self.events if e["kind"] == "exception"]
        self.assertEqual([(e["name"], e["line"]) for e in exceptions], [("ValueError", 2)])
        self.assertNotIn("not collected", json.dumps(self.events))
        self.assertEqual(self.events[-2]["line"], 6)

    def test_unhandled_exception_reports_origin_and_preserves_the_last_events(self):
        self.record("def fail():\n    return 1 / 0\nfail()\n", code=1)
        self.assertEqual(self.end, {"status": "exception", "name": "ZeroDivisionError", "line": 1})
        self.assertIn("ZeroDivisionError", self.stderr)
        self.assertIn("return 1 / 0", self.stderr)
        self.assertNotIn("disk copy", self.stderr)
        self.assertNotIn("record.py", self.stderr)
        self.assertEqual([e["callId"] for e in self.events if e["kind"] == "exception"], [2, 1])
        self.assertEqual(self.events[-1]["kind"], "return")

    def test_custom_exception_hook_sees_only_user_frames_and_runs_before_exit(self):
        self.record("""import sys, atexit
def report(kind, error, trace):
    assert sys.excepthook is report
    assert sys.exc_info()[0] is None
    assert error.__traceback__ is trace
    assert trace.tb_frame.f_code.co_filename == __file__
    assert trace.tb_next.tb_next is None
    print(kind.__name__, trace.tb_lineno, trace.tb_next.tb_lineno)
def cleanup():
    print('exit')
atexit.register(cleanup)
sys.excepthook = report
def divide():
    return 1 / 0
divide()
""", code=1)
        self.assertEqual(self.stdout, "ZeroDivisionError 15 14\nexit\n")
        self.assertEqual(self.stderr, "")
        self.assertEqual(self.end, {"status": "exception", "name": "ZeroDivisionError", "line": 13})
        self.assertEqual(
            [(call["name"], call["parentCallId"]) for call in self.calls],
            [("<module>", None), ("divide", 1), ("report", None), ("cleanup", None)],
        )

    def test_broken_or_missing_exception_hook_preserves_the_original_error(self):
        for setup, message in [
            ("sys.excepthook = lambda *_: 1 / 0", "ZeroDivisionError"),
            ("sys.excepthook = None", "TypeError"),
            ("del sys.excepthook", "sys.excepthook is missing"),
        ]:
            with self.subTest(setup=setup):
                self.record(f"import sys\n{setup}\nraise ValueError('original')", code=1)
                self.assertEqual(self.end, {"status": "exception", "name": "ValueError", "line": 2})
                self.assertIn(message, self.stderr)
                self.assertIn("ValueError: original", self.stderr)
                self.assertNotIn("record.py", self.stderr)
                self.assertNotIn("disk copy", self.stderr)

    def test_compile_error_before_first_event_has_no_fabricated_frame(self):
        self.record("return 7", code=1)
        self.assertEqual(self.end, {"status": "exception", "name": "SyntaxError", "line": 0})
        self.assertEqual(self.events, [])

    def test_normal_exit_does_not_turn_into_an_unhandled_error(self):
        self.record("import sys\nsys.exit(0)\nprint('never')")
        self.assertEqual(self.end, {"status": "complete"})
        self.assertEqual(self.stdout, "")
        self.record("raise SystemExit(3)", code=3)
        self.assertEqual(self.end, {"status": "exception", "name": "SystemExit", "line": 0})
        self.assertEqual(self.stderr, "")
        self.record("""import sys
sys.excepthook = lambda *_: print("unexpected")
sys.exit("설정이 없습니다")
""", code=1)
        self.assertEqual(self.end, {"status": "exception", "name": "SystemExit", "line": 2})
        self.assertEqual(self.stderr, "설정이 없습니다\n")
        self.assertEqual(self.stdout, "")

    def test_exit_callbacks_are_recorded_in_order_without_a_returned_parent(self):
        self.record("""import atexit
def show(value):
    print(value)
def goodbye():
    show('bye')
atexit.register(goodbye)
atexit.register(show, 'first')
""")
        self.assertEqual(self.stdout, "first\nbye\n")
        self.assertEqual(self.end, {"status": "complete"})
        self.assertEqual(
            [(e["name"], e["callId"], e["parentCallId"]) for e in self.calls],
            [("<module>", 1, None), ("show", 2, None), ("goodbye", 3, None), ("show", 4, 3)],
        )
        self.assertIn(("line", 3, 4), [(e["kind"], e["callId"], e["line"]) for e in self.events])
        self.assertEqual(self.events[-1]["kind"], "return")

    def test_exit_callbacks_run_before_the_error_packet_on_failure(self):
        self.record("""import atexit
@atexit.register
def goodbye():
    print('bye')
1 / 0
""", code=1)
        self.assertEqual(self.stdout, "bye\n")
        self.assertEqual(self.end, {"status": "exception", "name": "ZeroDivisionError", "line": 4})
        self.assertEqual([call["name"] for call in self.calls], ["<module>", "goodbye"])

    def test_exit_failure_keeps_the_first_error_and_continues_other_callbacks(self):
        source = """import atexit
@atexit.register
def last():
    print("last")
def divide():
    return 1 / 0
@atexit.register
def fail():
    divide()
"""
        self.record(source)
        self.assertEqual(self.end, {"status": "exception", "name": "ZeroDivisionError", "line": 5})
        self.assertEqual(self.stdout, "last\n")
        self.assertEqual(self.stderr.count("ZeroDivisionError"), 1)
        self.assertEqual([call["name"] for call in self.calls], ["<module>", "fail", "divide", "last"])
        self.record(source + "raise ValueError()\n", code=1)
        self.assertEqual(self.end, {"status": "exception", "name": "ValueError", "line": 9})
        self.assertIn("ZeroDivisionError", self.stderr)
        self.record(source + "import sys\nsys.unraisablehook = lambda info: print(info.exc_type.__name__)")
        self.assertEqual(self.end, {"status": "exception", "name": "ZeroDivisionError", "line": 5})
        self.assertEqual(self.stdout, "ZeroDivisionError\nlast\n")
        self.assertEqual(self.stderr, "")

    def test_caught_error_in_exit_callback_does_not_mark_the_run_as_failed(self):
        self.record("""import atexit
@atexit.register
def handled():
    try:
        1 / 0
    except ZeroDivisionError:
        print('handled')
""")
        self.assertEqual(self.stdout, "handled\n")
        self.assertEqual(self.end, {"status": "complete"})
        self.assertEqual(self.stderr, "")

    def test_finalizers_still_pending_at_shutdown_make_the_recording_partial(self):
        source = """class C:
    def __del__(self):
        print('cleanup')
class Child(C):
    pass
"""
        self.record(source + "items = [Child()]")
        self.assertEqual(self.end, {"status": "pendingFinalizers"})
        self.assertNotIn("__del__", [e["name"] for e in self.calls])
        self.record(source + "c = C()\ndel c")
        self.assertEqual(self.end, {"status": "complete"})
        self.assertEqual(self.stdout, "cleanup\n")
        self.assertEqual([e["name"] for e in self.calls].count("__del__"), 1)
        self.record(source)
        self.assertEqual(self.end, {"status": "complete"})
        for decorator, params in [("staticmethod", ""), ("classmethod", "cls")]:
            with self.subTest(decorator=decorator):
                self.record(f"class C:\n    @{decorator}\n    def __del__({params}): pass\nc = C()")
                self.assertEqual(self.end, {"status": "pendingFinalizers"})
        self.record(source + "c = C()\n1 / 0", code=1)
        self.assertEqual(self.end, {"status": "exception", "name": "ZeroDivisionError", "line": 6})

    def test_disrupted_trace_is_never_reported_complete(self):
        self.record("import sys\nsys.settrace(None)\nprint(42)")
        self.assertEqual(self.stdout, "42\n")
        self.assertEqual(self.end, {"status": "interrupted"})
        self.assertFalse(any(e["kind"] == "return" for e in self.events))
