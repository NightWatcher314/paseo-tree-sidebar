import { defineTranslations } from "@getpaseo/plugin/client";

const en = {
  focus: "Switch to tab",
  close: "Close tab",
  closeNamed: "Close tab {{title}}",
  modified: "{{title}} · Unsaved changes",
  panels: "Open panels ({{n}})",
  previous: "Previous tabs ({{page}}/{{pages}})",
  next: "Next tabs ({{page}}/{{pages}})",
};

const zhCN: typeof en = {
  focus: "切换到标签",
  close: "关闭标签",
  closeNamed: "关闭标签 {{title}}",
  modified: "{{title}} · 有未保存的更改",
  panels: "打开的面板（{{n}}）",
  previous: "上一页标签（{{page}}/{{pages}}）",
  next: "下一页标签（{{page}}/{{pages}}）",
};

const ko: typeof en = {
  focus: "탭으로 전환",
  close: "탭 닫기",
  closeNamed: "{{title}} 탭 닫기",
  modified: "{{title}} · 저장하지 않은 변경 사항",
  panels: "열린 패널 ({{n}}개)",
  previous: "이전 탭 ({{page}}/{{pages}})",
  next: "다음 탭 ({{page}}/{{pages}})",
};

export const workspaceTabText = defineTranslations({ resources: { en, ko, "zh-CN": zhCN, zh: zhCN } });
