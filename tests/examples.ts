// docs/PRD.md의 예제와 행 번호를 맞춘다.
export const doubleExample = `def double(n):
    return n * 2

def total(n):
    first = double(n)
    second = double(n + 1)
    return first + second

print(total(3))
`;

export const decoratorExample = `def A(fn):
    print("A 적용")

    def outer(n):
        print("A 진입")
        result = fn(n)
        print("A 복귀")
        return result

    return outer

def B(fn):
    print("B 적용")

    def inner(n):
        print("B 진입")
        value = fn(n)
        print("B 복귀")
        return value

    return inner

@A
@B
def double(n):
    print("원본")
    return n * 2

print(double(3))
`;

export const classExample = `class Greeter:
    def hello(self):
        return "안녕"

class LoudGreeter(Greeter):
    def hello(self):
        return super().hello() + "!"

first = LoudGreeter()
second = LoudGreeter()
print(first.hello(), second.hello())
`;

export function scriptExample(language: "javascript" | "typescript") {
  const parameter = language === "typescript" ? "n: number" : "n";
  return `function double(${parameter}) {
  return n * 2;
}

const total = (${parameter}) => {
  const first = double(n);
  const second = double(n + 1);
  return first + second;
};

console.log(total(3));
`;
}
