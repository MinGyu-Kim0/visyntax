"""Host에서 받은 문서 하나를 구문 분석한다. 대상 모듈을 불러오지 않는다."""

import ast
import json
import sys


class Structure(ast.NodeVisitor):
    def __init__(self, source):
        self.source = source
        self.nodes = []
        self.parent = None

    def collect(self, node, kind, label):
        item = {
            "kind": kind,
            "label": label,
            "range": {
                "start": {"line": node.lineno - 1, "character": node.col_offset},
                "end": {"line": node.end_lineno - 1, "character": node.end_col_offset},
            },
        }
        if self.parent is not None:
            item["parent"] = self.parent
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            item["callee"] = node.func.id
        previous = self.parent
        self.parent = len(self.nodes)
        self.nodes.append(item)
        self.generic_visit(node)
        self.parent = previous

    def visit_FunctionDef(self, node):
        self.collect(node, "function", node.name)

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_Call(self, node):
        self.collect(node, "call", ast.get_source_segment(self.source, node))


def analyze(source):
    structure = Structure(source)
    structure.visit(ast.parse(source))
    return {"status": "ready", "nodes": structure.nodes}


if __name__ == "__main__":
    request = json.load(sys.stdin.buffer)
    json.dump(
        {
            "schemaVersion": 1,
            "requestId": request["requestId"],
            "result": analyze(request["source"]),
        },
        sys.stdout,
    )
