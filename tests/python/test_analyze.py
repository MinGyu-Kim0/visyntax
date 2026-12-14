import json
from pathlib import Path
import subprocess
import sys
import unittest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "src" / "python" / "analyze.py"
EXAMPLE = """def double(n):
    return n * 2

def total(n):
    first = double(n)
    second = double(n + 1)
    return first + second

print(total(3))
"""


class AnalysisTests(unittest.TestCase):
    def analyze(self, source):
        request = {"schemaVersion": 1, "requestId": 42, "source": source}
        process = subprocess.run(
            [sys.executable, "-I", "-S", str(SCRIPT)],
            input=json.dumps(request).encode(),
            capture_output=True,
            timeout=3,
            check=True,
        )
        self.assertEqual(process.stderr, b"")
        response = json.loads(process.stdout)
        self.assertEqual(response["schemaVersion"], 1)
        self.assertEqual(response["requestId"], 42)
        return response["result"]

    def test_collects_definitions_and_calls_without_running_the_file(self):
        result = self.analyze(EXAMPLE + "raise AssertionError\n")
        self.assertEqual(result["status"], "ready")
        nodes = result["nodes"]
        self.assertEqual(
            [(node["kind"], node["label"]) for node in nodes],
            [
                ("function", "double"),
                ("function", "total"),
                ("call", "double(n)"),
                ("call", "double(n + 1)"),
                ("call", "print(total(3))"),
                ("call", "total(3)"),
            ],
        )
        self.assertEqual([node.get("parent") for node in nodes], [None, None, 1, 1, None, 4])
        self.assertEqual([node["callee"] for node in nodes[2:4]], ["double", "double"])
        self.assertEqual(nodes[2]["range"]["start"], {"line": 4, "character": 12})
        self.assertEqual(nodes[3]["range"]["end"], {"line": 5, "character": 26})

    def test_empty_file_has_no_nodes(self):
        self.assertEqual(self.analyze(""), {"status": "ready", "nodes": []})
