"""Host에서 받은 문서 하나를 구문 분석한다. 대상 모듈을 불러오지 않는다."""

import ast
import io
import json
import sys
import tokenize
from typing import NamedTuple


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


class DecoratorSpan(NamedTuple):
    lineno: int
    col_offset: int
    end_lineno: int
    end_col_offset: int


def decorator_spans(text):
    # AST의 데코레이터 표현식에는 @와 바깥 괄호가 없다. 논리 행의 실제 토큰을 사용한다.
    first = True
    start = None
    for token in tokenize.generate_tokens(io.StringIO(text).readline):
        if token.type in (tokenize.INDENT, tokenize.DEDENT, tokenize.NL, tokenize.COMMENT):
            continue
        if token.type == tokenize.NEWLINE:
            if start:
                yield DecoratorSpan(*start, *end)
            first, start = True, None
            continue
        if first and token.string == "@":
            start = token.start
        if start:
            end = (token.end[0], len(token.line[:token.end[1]].encode()))
        first = False


def source_order(item):
    node = item[0]
    return node.lineno, node.col_offset, -node.end_lineno, -node.end_col_offset


def syntax_nodes(tree, text):
    source = Source(text)
    items = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            items.append((node, "function", node.name))
        elif isinstance(node, ast.ClassDef):
            items.append((node, "class", node.name))
        elif isinstance(node, ast.Call):
            items.append((node, "call", source.segment(node)))
    if any(getattr(node, "decorator_list", None) for node, _, _ in items):
        items.extend((span, "decorator", source.segment(span)) for span in decorator_spans(text))

    # AST 필드 순서와 원문 순서가 다를 수 있다. 시작이 같으면 바깥 호출부터 배치한다.
    items.sort(key=source_order)
    nodes = []
    parents = []
    for node, kind, label in items:
        end = (node.end_lineno, node.end_col_offset)
        while parents and parents[-1][0] < end:
            parents.pop()
        entry = {"kind": kind, "label": label, "range": source.span(node)}
        if parents:
            parent = parents[-1][1]
            entry["parent"] = parent
            if kind == "function" and nodes[parent]["kind"] == "class":
                entry["kind"] = "method"
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            entry["callee"] = node.func.id
        parents.append((end, len(nodes)))
        nodes.append(entry)
    return nodes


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

    return {"status": "ready", "nodes": syntax_nodes(tree, text)}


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
