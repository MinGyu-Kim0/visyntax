import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { access, open, stat, type FileHandle } from "node:fs/promises";
import { maxSourceBytes } from "./analysis";

const bom = Buffer.from([0xef, 0xbb, 0xbf]);

function identity(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/");
}

export async function executableId(fileName: string) {
  try {
    const info = await stat(fileName, { bigint: true });
    if (!info.isFile()) return;
    await access(fileName, constants.X_OK);
    return identity(info);
  } catch {
    return undefined;
  }
}

export async function savedSourceId(fileName: string, source: string): Promise<string | undefined> {
  if (Buffer.byteLength(source) > maxSourceBytes) return;
  const expected = Buffer.from(source);
  if (expected.toString() !== source) return;
  try {
    const file = await open(fileName, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      return await compare(file, fileName, expected);
    } finally {
      await file.close();
    }
  } catch {
    // 저장본을 확인할 수 없으면 승인 단계에서 다시 열거나 저장하도록 안내한다.
    return undefined;
  }
}

async function compare(file: FileHandle, fileName: string, expected: Buffer) {
  const info = await file.stat({ bigint: true });
  if (!info.isFile()) return;
  const size = Number(info.size);
  if (size !== expected.length && size !== expected.length + bom.length) return;
  const bytes = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await file.read(bytes, offset, size - offset);
    if (!bytesRead) return;
    offset += bytesRead;
  }
  const matches =
    bytes.equals(expected) ||
    (bytes.subarray(0, bom.length).equals(bom) && bytes.subarray(bom.length).equals(expected));
  if (!matches) return;
  // 읽는 도중 같은 경로에 새 파일이 생긴 경우에도 이전 확인을 재사용하지 않는다.
  const id = identity(info);
  if (id !== identity(await stat(fileName, { bigint: true }))) return;
  return createHash("sha256").update(id).update(bytes).digest("hex");
}
