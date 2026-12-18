import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath, URL } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../client/", import.meta.url));
const resources = new Set([
  join("sidebar", "workspace-tab-strings.ts"),
  join("sidebar", "context-menu-strings.ts"),
  "sidebar-strings.ts", "chat-strings.ts", join("sidebar", "ext-strings.ts"),
  join("sidebar", "filter-grid-strings.ts"), join("sidebar", "view-options-strings.ts"), join("sidebar", "order-strings.ts"),
]);

async function files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map((entry) => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]))).flat();
}

test("client Korean literals are confined to translations", async () => {
  const violations: string[] = [];
  for (const file of await files(root)) {
    const path = relative(root, file);
    if (!/\.tsx?$/.test(path) || resources.has(path)) continue;
    const tree = ts.createSourceFile(file, await readFile(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    function visit(node: ts.Node) {
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node) || ts.isRegularExpressionLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && /[가-힣]/.test(node.text)) {
        violations.push(`${path}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}: ${node.text}`);
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  assert.deepEqual(violations, []);
});
