// Locale quality beyond key parity: no value is empty, and nothing is left in English where it
// should be translated. Key and placeholder parity are covered in i18n-parity.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { sidebarText } from "../client/sidebar-strings.ts";
import { chatText } from "../client/chat-strings.ts";
import { extText } from "../client/sidebar/ext-strings.ts";

import { workspaceTabText } from "../client/sidebar/workspace-tab-strings.ts";
import { contextMenuText } from "../client/sidebar/context-menu-strings.ts";
import { filterGridText } from "../client/sidebar/filter-grid-strings.ts";
import { orderText } from "../client/sidebar/order-strings.ts";
import { viewOptionsText } from "../client/sidebar/view-options-strings.ts";

type Nested = { readonly [key: string]: string | Nested };
const flat = (o: Nested, prefix = ""): Record<string, string> =>
  Object.fromEntries(Object.entries(o).flatMap(([k, v]) =>
    typeof v === "string" ? [[prefix + k, v]] : Object.entries(flat(v, `${prefix}${k}.`))));

const tables: Record<string, Record<string, Nested>> = {
  sidebar: sidebarText.resources as unknown as Record<string, Nested>,
  chat: chatText.resources as unknown as Record<string, Nested>,
  ext: extText.resources as unknown as Record<string, Nested>,
  workspaceTabText: workspaceTabText.resources as unknown as Record<string, Nested>,
  contextMenuText: contextMenuText.resources as unknown as Record<string, Nested>,
  filterGridText: filterGridText.resources as unknown as Record<string, Nested>,
  viewOptionsText: viewOptionsText.resources as unknown as Record<string, Nested>,
  orderText: orderText.resources as unknown as Record<string, Nested>,
};

test("no table has an empty or whitespace-only value", () => {
  const problems: string[] = [];
  for (const [name, table] of Object.entries(tables)) {
    for (const [lang, entry] of Object.entries(table)) {
      for (const [key, text] of Object.entries(flat(entry))) if (!text.trim()) problems.push(`${name}/${lang}.${key}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("Korean messages use formal sentence endings", () => {
  const manifest: { translations: { ko: { description: string } } } =
    JSON.parse(readFileSync(new URL("../paseo-plugin.json", import.meta.url), "utf8"));
  const informalEnding = /[어아해세까에예]요(?=[.!?…。！？\r\n]|$)/u;
  const messages = Object.entries(tables).flatMap(([name, table]) =>
    Object.entries(flat(table.ko)).map(([key, text]) => [name + ".ko." + key, text]));
  messages.push(["manifest.translations.ko.description", manifest.translations.ko.description]);
  const problems = messages.filter(([, text]) => informalEnding.test(text.trim())).map(([key, text]) => key + " = " + text);
  assert.deepEqual(problems, []);
});

// Values that stay English in every language: product names, CLI tokens, code-like placeholders.
const TECHNICAL = /^(?:MCP|URL|Git|npm|Paseo|Tree Sidebar|Claude|Codex|Antigravity|main|latest|npx|my-[\w-]+|@scope\/package|plugins\/[\w-]+|\/[\w/-]+|https?:\/\/\S+|\[[\w|]+\]|-y\n@[\w/-]+)$/;

// Words that are genuinely the same in that language (cognates), per language.
const SAME_IN: Record<string, readonly string[]> = {
  zh: ["Cron {{expr}}"],
  "zh-CN": ["Cron {{expr}}"],
  ko: ["Cron {{expr}}"],
};
const sameIn = (lang: string) => SAME_IN[lang] ?? SAME_IN[{ zh: "zh-CN" }[lang] ?? ""] ?? [];

test("nothing obviously translatable is left in English", () => {
  const problems: string[] = [];
  for (const [name, table] of Object.entries(tables)) {
    const en = flat(table.en);
    for (const [lang, entry] of Object.entries(table)) {
      if (lang === "en") continue;
      for (const [key, text] of Object.entries(flat(entry))) {
        if (text !== en[key] || TECHNICAL.test(text) || sameIn(lang).includes(text)) continue;
        if (name === "ext" && key === "previewHost" && text === "LAPTOP") continue;
        // Purely symbolic text (only placeholders, numbers or punctuation) needs no translation.
        if (!/\p{L}/u.test(text.replace(/\{\{[^}]*\}\}/g, ""))) continue;
        problems.push(`${name}/${lang}.${key} = ${JSON.stringify(text)}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("allowlist entries no longer needed are reported, not failed", (t) => {
  // Diagnostic only: a stale entry is harmless, and which entries are needed depends on which
  // in-flight string tables are present in the tree.
  const stale: string[] = [];
  for (const [lang, values] of Object.entries(SAME_IN)) {
    for (const value of values) {
      const used = Object.values(tables).some((table) => {
        const en = flat(table.en);
        return Object.entries(flat(table[lang] ?? {})).some(([k, v]) => v === value && en[k] === value);
      });
      if (!used) stale.push(`${lang}: ${value}`);
    }
  }
  if (stale.length) t.diagnostic(`allowlist entries not currently needed: ${stale.join(", ")}`);
});
