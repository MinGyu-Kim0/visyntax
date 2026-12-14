"""Host에서 받은 문서 하나를 구문 분석한다. 대상 모듈을 불러오지 않는다."""

import ast
import json
import sys


def utf16_length(text):
    return len(text.encode("utf-16-le")) // 2


class Source:
    def __init__(self, text):
        # splitlines()는 Python의 줄바꿈이 아닌 문자열 속 U+2028도 줄로 센다.
        self.lines = text.encode().split(b"\n")

    def position(self, line, byte_offset):
        prefix = self.lines[line - 1][:byte_offset]
        column = byte_offset if prefix.isascii() else utf16_length(prefix.decode())
        return {"line": line - 1, "character": column}

    def span(self, node):
        return {
            "start": self.position(node.lineno, node.col_offset),
            "end": self.position(node.end_lineno, node.end_col_offset),
        }

    def segment(self, node):
        lines = self.lines[node.lineno - 1:node.end_lineno]
        lines[-1] = lines[-1][:node.end_col_offset]
        lines[0] = lines[0][node.col_offset:]
        return b"\n".join(lines).decode()


class Structure(ast.NodeVisitor):
    def __init__(self, source):
        self.source = Source(source)
        self.nodes = []
        self.parent = None

    def collect(self, node, kind, label):
        item = {"kind": kind, "label": label, "range": self.source.span(node)}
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
        self.collect(node, "call", self.source.segment(node))


def syntax_error(line, prefix):
    return {"status": "syntaxError", "position": {"line": line, "character": utf16_length(prefix)}}


def analyze(source):
    text = source.replace("\r\n", "\n").replace("\r", "\n")
    if "\x00" in text:
        before = text.partition("\x00")[0]
        return syntax_error(before.count("\n"), before.rpartition("\n")[2])
    try:
        tree = ast.parse(text)
    except SyntaxError as error:
        # SyntaxError.offset은 AST의 바이트 열과 달리 1부터 센 문자 위치다.
        lines = text.split("\n")
        line = min(max(0, (error.lineno or 1) - 1), len(lines) - 1)
        offset = max(0, (error.offset or 1) - 1)
        return syntax_error(line, lines[line][:offset])

    structure = Structure(text)
    structure.visit(tree)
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
