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
