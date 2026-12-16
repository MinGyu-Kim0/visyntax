import { delimiter, isAbsolute, join } from "node:path";
import { executableId } from "./savedSource";

export async function nodeExecutable(configured: unknown, path = process.env.PATH ?? "") {
  if (configured !== "") {
    if (typeof configured !== "string" || !isAbsolute(configured)) return;
    return (await executableId(configured)) ? configured : undefined;
  }
  // 패키지 실행기가 PATH 앞에 붙인 프로젝트 로컬 명령은 자동으로 선택하지 않는다.
  const name = process.platform === "win32" ? "node.exe" : "node";
  for (const directory of path.split(delimiter)) {
    if (!isAbsolute(directory) || /[/\\]node_modules[/\\]\.bin[/\\]?$/i.test(directory)) continue;
    const fileName = join(directory, name);
    if (await executableId(fileName)) return fileName;
  }
  return undefined;
}
