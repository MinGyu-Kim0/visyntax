# Visyntax

**See how your code works.**

Visyntax는 프로그래밍을 처음 배우는 사람이 **자신이 작성한 코드**를 VS Code에서 읽으며 구조와 실행 순서를 함께 살펴볼 수 있도록 기획한 확장입니다.

An interactive VS Code extension that visualizes code structure, relationships, and execution flow to make programming easier to understand.

> **현재 구현 · M1** — 로컬 Python 파일의 현재 줄을 오른쪽 패널에서 읽고 편집기로 돌아갈 수 있습니다. 함수·호출 분석, 프로그램 실행과 기록 재생은 이후 단계에서 추가할 계획입니다.

## 현재 줄 확인하기

1. [개발용 확장](#개발용-확장-실행과-검증)을 실행하거나 [로컬 VSIX](#로컬-vsix-설치와-제거)를 설치한 뒤, VS Code에서 저장된 `.py` 파일을 엽니다.
2. F1을 누르고 `Visyntax: Open Visualization`을 실행합니다. 다시 실행하면 열려 있던 패널이 나타납니다.
3. 편집기에서 커서를 옮겨 **구조** 탭의 파일명, 행·열과 줄 내용을 확인합니다. 저장 전 변경도 반영됩니다.
4. **편집기에서 6행 선택**처럼 행 번호가 붙은 버튼을 누르면 해당 줄 전체가 선택됩니다. Tab으로 버튼에 접근하고 Enter로 선택할 수 있습니다. 탭 사이에서는 좌우 방향키를 사용합니다.

제한 모드에서도 이 기능을 쓸 수 있습니다. Python 인터프리터가 필요 없고 프로그램을 실행하지 않습니다. **실행 기록** 탭에는 현재 기록이 없다는 안내만 표시됩니다.

## 개발용 확장 실행과 검증

Ubuntu 24.04 x64에서 Node.js 24.23.0, pnpm 10.34.10, VS Code 1.100.0과 1.150.0으로 확인했습니다. Corepack을 사용하면 저장소에 고정한 pnpm 버전으로 다음 명령을 실행할 수 있습니다.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
```

빌드 후 VS Code에서 이 저장소를 열고 F5로 **Visyntax 확장 실행**을 시작합니다. 새 Extension Development Host 창에서 Python 파일을 여세요. 소스를 수정했다면 다시 빌드하고 개발 창을 다시 시작합니다.

### 브라우저와 실제 편집기 검사

```sh
corepack pnpm exec playwright install chromium --only-shell
corepack pnpm test:ui
corepack pnpm test:vscode
corepack pnpm run package
corepack pnpm test:vsix
```

편집기 검사는 처음 실행할 때 VS Code를 `.vscode-test/`에 내려받습니다. 그래픽 세션이 없는 Linux에서는 `xvfb-run -a corepack pnpm test:vscode`와 `xvfb-run -a corepack pnpm test:vsix`를 사용합니다. [테스트 계획](docs/TESTING.md)에서 검사별 범위와 버전 선택 방법을 확인할 수 있습니다.

### GitHub Actions 검사

[`CI` 워크플로](.github/workflows/ci.yml)는 `dev`와 `main`을 대상으로 한 PR과 두 브랜치에 대한 푸시에서 실행됩니다. 같은 PR이나 브랜치에 새 커밋이 올라오면 이전 실행을 취소합니다. 한 작업의 제한 시간은 15분입니다.

Ubuntu 24.04에서 Node.js 24.23.0과 [`package.json`](package.json)의 pnpm 버전을 사용합니다. 잠금 파일로 의존성을 설치하고 타입 검사, 단위 테스트, 빌드, Webview UI 검사, 개발용 확장 검사, VSIX 패키징과 설치·제거 검사를 차례로 실행합니다. 만든 VSIX는 게시하지 않습니다.

실패하면 PR의 **Checks** 또는 저장소의 **Actions**에서 **확장 빌드와 테스트**를 열어 실패한 단계의 명령과 출력을 확인하세요. 로컬에서는 [개발용 확장 실행과 검증](#개발용-확장-실행과-검증)부터 해당 단계까지 같은 순서로 실행하세요. 새 Ubuntu 환경에서 Chromium과 Xvfb 등 시스템 의존성까지 설치하려면 브라우저 설치 단계에서 `corepack pnpm exec playwright install --with-deps --only-shell chromium`을 사용하세요.

### 로컬 VSIX 설치와 제거

`corepack pnpm run package`는 두 번들을 다시 빌드하고 저장소 루트에 `visyntax.vsix`를 만듭니다. VS Code CLI가 있는 환경에서는 다음 명령을 사용합니다.

| 작업 | 명령 |
| --- | --- |
| 현재 프로필에 설치 | `code --install-extension ./visyntax.vsix` |
| 현재 프로필에서 제거 | `code --uninstall-extension MinGyu-Kim0.visyntax` |

자동 검사인 `test:vsix`는 별도 임시 프로필에서 설치부터 제거까지 수행합니다.

## Python MVP에서 살펴볼 실행 순서

```python
def double(n):
    return n * 2

def total(n):
    first = double(n)
    second = double(n + 1)
    return first + second

print(total(3))
```

이 코드는 `14`를 출력합니다. `double`의 정의는 하나인데 `total(3)`을 계산하는 동안 두 번 호출됩니다. 첫 호출이 끝나면 `total`로 돌아와 두 번째 호출을 시작합니다.

첫 버전에서 계획한 사용 흐름은 다음과 같습니다.

1. Python 파일 하나를 열고 오른쪽 패널의 **구조** 탭에서 `total` 안의 두 호출 위치를 찾습니다. 구조는 프로그램을 실행하지 않고 살펴볼 수 있습니다.
2. 코드에 커서를 놓으면 해당 상자가 강조됩니다. 상자를 선택하면 편집기에서 해당 정의나 호출 위치로 이동합니다.
3. 파일을 저장하고 **실행 및 기록**을 선택합니다. 실행 대상을 확인한 뒤 실제로 지나간 줄과 함수 호출을 기록합니다.
4. **실행 기록**에서 두 호출을 한 단계씩 비교합니다. 타임라인을 뒤로 옮겨도 프로그램을 다시 실행하지 않습니다.

같은 원칙으로 데코레이터가 함수를 감싸는 순서, 클래스와 인스턴스의 차이, 메서드가 부모 구현으로 넘어가는 순간을 보여 줄 계획입니다.

## 첫 버전의 범위

- 로컬 VS Code에서 Python 단일 파일로 시작합니다. 여러 파일을 가로지르는 추적과 다른 언어 지원은 후속 과제입니다.
- 기본 설계는 로컬 분석과 재생입니다. AI 서비스, API 키, 소스 업로드가 필요하지 않습니다.
- 실행은 신뢰한 작업 영역에서 사용자가 직접 확인한 경우에만 허용합니다. 실행한 Python 프로그램은 파일이나 네트워크에 접근할 수 있습니다. 편집 후에는 기존 기록을 **오래된 기록**으로 표시합니다.

## 문서 안내

| 알고 싶은 내용 | 문서 |
| --- | --- |
| 첫 버전의 사용 흐름, 예제 출력, 수용 기준 | [제품 요구사항](docs/PRD.md) |
| 오른쪽 패널의 상자, 호출 스택, 재생 조작 | [화면 설계](docs/DESIGN.md) |
| 정적 분석과 실행 기록의 경계, 데이터 모델, 보안 | [아키텍처](docs/ARCHITECTURE.md) |
| 수용 기준별 테스트 계획과 데코레이터 TDD 예제 | [테스트 계획](docs/TESTING.md) |
| 구현 순서와 단계별 검증 방법 | [로드맵](docs/ROADMAP.md) |
| 이슈·PR 양식과 다음 티켓을 선택하는 방법 | [이슈 기반 작업 절차](AGENTS.md#이슈-기반-작업-절차) |
| 한글 커밋 메시지와 PR 제목의 유형별 예시 | [커밋 메시지와 PR 제목](AGENTS.md#커밋-메시지와-pr-제목) |
| 새 작업 세션과 인수인계, TDD·SOLID·Clean Code 원칙 | [작업 지침](AGENTS.md) |

## 라이선스

[MIT](LICENSE)
