"""Host에서 받은 문서 하나를 구문 분석한다. 대상 모듈을 불러오지 않는다."""

import ast
import io
import json
import sys
import tokenize
from typing import NamedTuple


MAX_NODES = 2000
LABEL_LIMIT = 120


def utf16_length(text):
    return len(text.encode("utf-16-le")) // 2


class Source:
    def __init__(self, text, nodes):
        # splitlines()는 Python의 줄바꿈이 아닌 문자열 속 U+2028도 줄로 센다.
        self.lines = text.encode().split(b"\n")
        offsets = {}
        for node in nodes:
            offsets.setdefault(node.lineno, set()).add(node.col_offset)
            offsets.setdefault(node.end_lineno, set()).add(node.end_col_offset)
        # 같은 줄에 호출이 많아도 각 바이트 구간을 한 번만 변환한다.
        self.columns = {}
        for line, boundaries in offsets.items():
            previous = column = 0
            for offset in sorted(boundaries):
                segment = self.lines[line - 1][previous:offset]
                column += len(segment) if segment.isascii() else utf16_length(segment.decode())
                self.columns[line, offset] = column
                previous = offset

    def position(self, line, byte_offset):
        return {"line": line - 1, "character": self.columns[line, byte_offset]}

    def span(self, node):
        return {
            "start": self.position(node.lineno, node.col_offset),
            "end": self.position(node.end_lineno, node.end_col_offset),
        }

    def preview(self, node):
        # 패널에는 첫 줄만 보내고 편집기 선택 범위는 원문 전체를 유지한다.
        line = self.lines[node.lineno - 1]
        end = node.end_col_offset if node.lineno == node.end_lineno else len(line)
        prefix = line[node.col_offset:min(end, node.col_offset + LABEL_LIMIT * 4)]
        label = prefix.decode(errors="ignore")
        return label if node.lineno == node.end_lineno else label.rstrip() + "…"


class DecoratorSpan(NamedTuple):
    lineno: int
    col_offset: int
    end_lineno: int
    end_col_offset: int


def decorator_spans(text, expressions):
    lines = text.encode().split(b"\n")
    spans = []
    for expr in expressions:
        prefix = lines[expr.lineno - 1][:expr.col_offset]
        if prefix.strip() != b"@":
            # 바깥 괄호나 줄바꿈으로 표현식 위치에서 @를 찾을 수 없을 때만 토큰을 읽는다.
            return token_decorator_spans(text)
        spans.append(DecoratorSpan(
            expr.lineno, prefix.index(b"@"), expr.end_lineno, expr.end_col_offset,
        ))
    return spans


def token_decorator_spans(text):
    lines = text.split("\n")

    def byte_position(position):
        line, column = position
        return line, len(lines[line - 1][:column].encode())

    first = True
    start = None
    for token in tokenize.generate_tokens(io.StringIO(text).readline):
        if token.type in (tokenize.INDENT, tokenize.DEDENT, tokenize.NL, tokenize.COMMENT):
            continue
        if token.type == tokenize.NEWLINE:
            if start:
                yield DecoratorSpan(*byte_position(start), *byte_position(end))
            first, start = True, None
            continue
        if first and token.string == "@":
            start = token.start
        if start:
            end = token.end
        first = False


def source_order(item):
    node = item[0]
    return node.lineno, node.col_offset, -node.end_lineno, -node.end_col_offset


def simple_name(node):
    return node.id if isinstance(node, ast.Name) and len(node.id) <= LABEL_LIMIT else None


def decorator_links(text, decorations):
    # ast.walk는 너비 우선이지만 괄호가 있는 @의 토큰은 소스 순서로 나온다.
    decorations.sort(key=source_order)
    spans = list(decorator_spans(text, (expr for expr, _ in decorations)))
    if len(spans) != len(decorations):
        raise ValueError("데코레이터의 범위를 확인할 수 없습니다.")
    links = {}
    for span, (expr, target) in zip(spans, decorations):
        link = {"targetLine": target.lineno - 1, "expressionLine": expr.lineno - 1}
        name = simple_name(expr)
        if name:
            link["name"] = name
        links[span] = link
    return links


def call_facts(node, assignments):
    name = simple_name(node.func)
    if name:
        facts = {"callee": name}
        if node in assignments:
            facts["assignedTo"] = assignments[node]
        return facts
    if isinstance(node.func, ast.Attribute) and len(node.func.attr) <= LABEL_LIMIT:
        owner = node.func.value
        if (isinstance(owner, ast.Call) and simple_name(owner.func) == "super"
                and not owner.args and not owner.keywords):
            return {"superMethod": node.func.attr}
    return {}


def can_suspend(function):
    if isinstance(function, ast.AsyncFunctionDef):
        return True
    pending = list(function.body)
    while pending:
        node = pending.pop()
        if isinstance(node, (ast.Yield, ast.YieldFrom)):
            return True
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            # 중첩 정의의 본문은 별도 프레임이다. 기본 인자와 @ 표현식은 바깥에서 평가한다.
            pending.extend(getattr(node, "decorator_list", ()))
            if isinstance(node, ast.ClassDef):
                pending.extend(node.bases)
                pending.extend(node.keywords)
            else:
                pending.append(node.args)
        else:
            pending.extend(ast.iter_child_nodes(node))
    return False


def structure(tree, text):
    items = []
    assignments = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            items.append((node, "function", node.name))
        elif isinstance(node, ast.ClassDef):
            items.append((node, "class", node.name))
        elif isinstance(node, ast.Call):
            items.append((node, "call", None))
        elif isinstance(node, (ast.Assign, ast.AnnAssign)) and isinstance(node.value, ast.Call):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            if len(targets) == 1 and simple_name(targets[0]):
                assignments[node.value] = targets[0].id
        if len(items) > MAX_NODES:
            return {"status": "tooLarge"}
    decorations = [
        (expr, node) for node, _, _ in items for expr in getattr(node, "decorator_list", ())
    ]
    if len(items) + len(decorations) > MAX_NODES:
        return {"status": "tooLarge"}
    links = decorator_links(text, decorations) if decorations else {}
    items.extend((span, "decorator", None) for span in links)

    # AST 필드 순서와 원문 순서가 다를 수 있다. 시작이 같으면 바깥 호출부터 배치한다.
    items.sort(key=source_order)
    source = Source(text, (node for node, _, _ in items))
    nodes = []
    parents = []
    for node, kind, label in items:
        if label is None:
            label = source.preview(node)
        if len(label) > LABEL_LIMIT:
            label = label[:LABEL_LIMIT - 1] + "…"
        end = (node.end_lineno, node.end_col_offset)
        while parents and parents[-1][0] < end:
            parents.pop()
        entry = {"kind": kind, "label": label, "range": source.span(node)}
        if kind == "decorator":
            entry["decorator"] = links[node]
        if kind == "function" and can_suspend(node):
            entry["suspendable"] = True
        if parents:
            parent = parents[-1][1]
            entry["parent"] = parent
            if kind == "function" and nodes[parent]["kind"] == "class":
                entry["kind"] = "method"
        if isinstance(node, ast.Call):
            entry.update(call_facts(node, assignments))
        elif isinstance(node, ast.ClassDef) and node.bases:
            entry["base"] = simple_name(node.bases[0]) if len(node.bases) == 1 else None
        parents.append((end, len(nodes)))
        nodes.append(entry)
    return {"status": "ready", "nodes": nodes}


def reason_for(error):
    # CPython의 진단에는 소스나 식별자가 들어갈 수 있다. 분류만 전달한다.
    if isinstance(error, IndentationError):
        return "indentation"
    message = error.msg
    if "never closed" in message or message.startswith(("unmatched", "closing parenthesis")):
        return "brackets"
    if "unterminated" in message and "string" in message:
        return "string"
    if message == "expected ':'":
        return "colon"
    if message.startswith(("invalid character", "invalid non-printable character")):
        return "character"
    return "syntax"


def syntax_error(line, prefix, reason):
    return {
        "status": "syntaxError",
        "position": {"line": line, "character": utf16_length(prefix)},
        "reason": reason,
    }


def analyze(source):
    text = source.replace("\r\n", "\n").replace("\r", "\n")
    if "\x00" in text:
        before = text.partition("\x00")[0]
        return syntax_error(before.count("\n"), before.rpartition("\n")[2], "character")
    try:
        tree = ast.parse(text)
    except SyntaxError as error:
        # SyntaxError.offset은 AST의 바이트 열과 달리 1부터 센 문자 위치다.
        lines = text.split("\n")
        line = min(max(0, (error.lineno or 1) - 1), len(lines) - 1)
        offset = max(0, (error.offset or 1) - 1)
        return syntax_error(line, lines[line][:offset], reason_for(error))

    return structure(tree, text)


if __name__ == "__main__":
    request = json.load(sys.stdin.buffer)
    json.dump(
        {
            "schemaVersion": 1,
            "requestId": request["requestId"],
            **({"interpreter": sys.executable} if sys.implementation.name == "cpython" else {}),
            "result": analyze(request["source"]),
        },
        sys.stdout,
    )
