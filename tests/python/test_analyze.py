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
        self.assertEqual(response.get("interpreter"), sys.executable)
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

    def test_preview_is_bounded_but_selection_keeps_the_entire_expression(self):
        source = 'log("' + "😀" * 500 + '")'
        call = self.analyze(source)["nodes"][0]
        self.assertLessEqual(len(call["label"]), 120)
        self.assertTrue(call["label"].endswith("…"))
        self.assertEqual(call["range"]["end"]["character"], 1007)

    def test_excessive_node_count_is_not_an_empty_success(self):
        self.assertEqual(self.analyze("f()\n" * 2001), {"status": "tooLarge"})

    def test_maps_all_calls_after_a_long_unicode_prefix_within_the_analysis_limit(self):
        prefix = 'x = "' + "😀" * 255000 + '"; '
        source = prefix + "f(); " * 2000
        self.assertLess(len(source.encode()), 1024 * 1024)
        nodes = self.analyze(source)["nodes"]
        self.assertEqual(len(nodes), 2000)
        start = len(prefix.encode("utf-16-le")) // 2
        for index, node in enumerate(nodes):
            column = start + 5 * index
            self.assertEqual(node["range"]["start"]["character"], column)
            self.assertEqual(node["range"]["end"]["character"], column + 3)

    def test_declaration_and_call_ranges_follow_source_order(self):
        nodes = self.analyze(
            "class Demo:\n"
            "    @staticmethod\n"
            "    async def run():\n"
            "        return task(key=first(), *second())\n"
            "Demo.run()\n"
        )["nodes"]
        self.assertEqual(
            [(node["kind"], node["label"], node.get("parent")) for node in nodes],
            [
                ("class", "Demo", None),
                ("decorator", "@staticmethod", 0),
                ("method", "run", 0),
                ("call", "task(key=first(), *second())", 2),
                ("call", "first()", 3),
                ("call", "second()", 3),
                ("call", "Demo.run()", None),
            ],
        )
        self.assertEqual(nodes[1]["range"]["start"], {"line": 1, "character": 4})
        self.assertNotIn("callee", nodes[-1])

    def test_chained_calls_keep_the_outer_range_first(self):
        nodes = self.analyze("factory()(3)")["nodes"]
        self.assertEqual([node["label"] for node in nodes], ["factory()(3)", "factory()"])
        self.assertEqual(nodes[1]["parent"], 0)
        self.assertNotIn("callee", nodes[0])

    def test_class_relationships_use_syntax_not_text_or_execution(self):
        nodes = self.analyze(
            "class Base: pass\nclass Child(Base):\n"
            "    def hello(self): return super().hello()\n"
            "one = Child(); 둘: Base = Child()\n"
            "class Mixed(Base, Child): pass\nclass Dynamic(get_base()): pass\n"
            "obj.Child(); a = b = Child(); obj.super().hello()\n"
            "raise AssertionError\n"
        )["nodes"]
        self.assertEqual(
            [n.get("base", "-") for n in nodes if n["kind"] == "class"],
            ["-", "Base", None, None],
        )
        self.assertEqual(
            [(n["label"], n["superMethod"]) for n in nodes if "superMethod" in n],
            [("super().hello()", "hello")],
        )
        self.assertEqual(
            [n.get("assignedTo") for n in nodes if n.get("callee") == "Child"],
            ["one", "둘", None],
        )

    def test_marks_only_the_scope_that_can_suspend(self):
        nodes = self.analyze(
            "def normal():\n"
            "    def nested(): yield from ()\n"
            "    return lambda: (yield 1)\n"
            "class A:\n"
            "    async def read(self): pass\n"
            "    def values(self):\n"
            "        for x in []: yield x\n"
        )["nodes"]
        self.assertEqual(
            [n["label"] for n in nodes if n.get("suspendable")],
            ["nested", "read", "values"],
        )

    def test_decorator_includes_at_and_parentheses_but_not_trailing_comment(self):
        nodes = self.analyze('a @ b\n@(\n    mark("한😀")\n)  # tag\ndef f(): pass')["nodes"]
        self.assertEqual([node["kind"] for node in nodes], ["decorator", "call", "function"])
        self.assertEqual(nodes[0]["range"]["start"], {"line": 1, "character": 0})
        self.assertEqual(nodes[0]["range"]["end"], {"line": 3, "character": 1})
        self.assertEqual(nodes[1]["parent"], 0)

    def test_decorators_link_to_their_own_definition_in_source_order(self):
        nodes = self.analyze(
            "@A\r\n@B\r\ndef f():\r\n"
            "    @(\r\n        inside\r\n    )\r\n    def g(): pass\r\n"
            "@factory(1)\r\nclass C:\r\n    @X\r\n    def m(self): pass\r\n"
            "raise AssertionError\r\n"
        )["nodes"]
        self.assertEqual(
            [n.get("decorator") for n in nodes if n["kind"] == "decorator"],
            [
                {"targetLine": 2, "expressionLine": 0, "name": "A"},
                {"targetLine": 2, "expressionLine": 1, "name": "B"},
                {"targetLine": 6, "expressionLine": 4, "name": "inside"},
                {"targetLine": 8, "expressionLine": 7},
                {"targetLine": 10, "expressionLine": 9, "name": "X"},
            ],
        )
        self.assertEqual(nodes[3]["range"]["start"], {"line": 3, "character": 4})

    def test_decorator_end_uses_the_last_physical_line_of_a_multiline_token(self):
        for extra in ("", "@(other)\n"):
            source = '@"""a\n한😀"""  # tag\n' + extra + "def f(): pass"
            decoration = self.analyze(source)["nodes"][0]
            self.assertEqual(decoration["range"]["end"], {"line": 1, "character": 6})

    def test_long_decorator_converts_only_its_outer_boundaries(self):
        decorator = '@힌트("' + "😀" * 40000 + '", ' + "f()," * 1800 + ")"
        nodes = self.analyze(decorator + "\ndef f(): pass")["nodes"]
        self.assertEqual(len(nodes), 1803)
        self.assertEqual(nodes[0]["range"]["end"]["character"], len(decorator) + 40000)
        self.assertEqual(nodes[1]["parent"], 0)

    def test_diagnoses_the_error_and_recovers_when_the_document_changes(self):
        source = 'x = 1\r\nprint("한😀"); double('
        problem = self.analyze(source)
        self.assertEqual(problem["status"], "syntaxError")
        self.assertEqual(problem["reason"], "brackets")
        self.assertEqual(problem["position"], {"line": 1, "character": 20})
        self.assertNotIn("nodes", problem)
        fixed = self.analyze(source + "3)")
        self.assertEqual(fixed["status"], "ready")
        self.assertEqual(fixed["nodes"][-1]["label"], "double(3)")

    def test_reports_syntax_categories_without_echoing_code_or_parser_messages(self):
        for source, reason in [
            ("private(]", "brackets"),
            ("  private = 42", "indentation"),
            ('private = "unfinished', "string"),
            ("def private()\n    pass", "colon"),
            ("private\x00", "character"),
            ("private = !", "syntax"),
        ]:
            with self.subTest(source=source):
                result = self.analyze(source)
                self.assertEqual(result["reason"], reason)
                self.assertEqual(set(result), {"status", "reason", "position"})
                self.assertNotIn("private", json.dumps(result))

    def test_errors_without_python_offsets_have_a_valid_position(self):
        result = self.analyze("x = 1\x00")
        self.assertEqual(result["status"], "syntaxError")
        self.assertEqual(result["position"], {"line": 0, "character": 5})

    def test_ranges_slice_utf16_text_even_with_crlf_and_astral_characters(self):
        for text, expected, start, end in [
            ('print("한😀", double(3))', "double(3)", (0, 13), (0, 22)),
            ('print("한😀", double(\r\n    "😀"\r\n))', 'double(\r\n    "😀"\r\n)', (0, 13), (2, 1)),
            ('double("가") + double("😀")', 'double("😀")', (0, 14), (0, 26)),
        ]:
            with self.subTest(text=text):
                span = self.analyze(text)["nodes"][-1]["range"]
                self.assertEqual(span["start"], {"line": start[0], "character": start[1]})
                self.assertEqual(span["end"], {"line": end[0], "character": end[1]})

                def byte_offset(point):
                    prefix = "".join(text.splitlines(keepends=True)[:point["line"]])
                    return len(prefix.encode("utf-16-le")) + point["character"] * 2

                raw = text.encode("utf-16-le")
                selection = raw[byte_offset(span["start"]):byte_offset(span["end"])]
                self.assertEqual(selection.decode("utf-16-le"), expected)
