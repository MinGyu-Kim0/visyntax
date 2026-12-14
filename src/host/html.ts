import { randomBytes } from "node:crypto";

interface Assets {
  cspSource: string;
  script: string;
  style: string;
}

export function webviewHtml(assets: Assets) {
  const nonce = randomBytes(18).toString("base64");
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${assets.cspSource}; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none';">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Visyntax</title>
  <link rel="stylesheet" href="${assets.style}">
  <script nonce="${nonce}" defer src="${assets.script}"></script>
</head>
<body><div id="root"></div></body>
</html>`;
}
