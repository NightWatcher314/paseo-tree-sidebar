import { defineTranslations } from "@getpaseo/plugin/client";

const en = {
  filtered: "All projects are shown here. Your filters will stay in place.",
  manualProjects: "Finishing will switch projects to manual order.",
  manualRows: "Finishing will switch workspaces and chats to manual order.",
  projects: "All projects",
  pinnedProjects: "Pinned projects",
  hostPinned: "{{host}} · Pinned",
  project: "Select a project",
  level: "Select a level",
  roots: "Workspaces",
  inactive: "Inactive",
  chats: "Chats in {{name}}",
  children: "Subchats of {{name}}",
  empty: "No items to reorder here.",
  failed: "Couldn’t save the order. Please try again.",
  modeFailed: "Order saved. Select Manual to apply it.",
  previous: "Previous page",
  next: "Next page",
};

const zhCN: typeof en = {
  filtered: "此处列出全部项目，退出后保留筛选。",
  manualProjects: "完成后，项目将按手动顺序排列。",
  manualRows: "完成后，工作区与对话将按手动顺序排列。",
  projects: "所有项目",
  pinnedProjects: "已置顶项目",
  hostPinned: "{{host}} · 已置顶",
  project: "选择要调整的项目",
  level: "调整层级",
  roots: "工作区",
  inactive: "不活跃",
  chats: "{{name}} 内的对话",
  children: "{{name}} 的子对话",
  empty: "此处暂无可调整顺序的条目。",
  failed: "无法保存顺序，请重试。",
  modeFailed: "顺序已保存，请切换到「手动」以应用新顺序。",
  previous: "上一页",
  next: "下一页",
};

const ko: typeof en = {
  filtered: "여기에는 모든 프로젝트가 표시됩니다. 나가면 기존 필터가 유지됩니다.",
  manualProjects: "완료하면 프로젝트가 수동 순서로 정렬됩니다.",
  manualRows: "완료하면 작업 공간과 대화가 수동 순서로 정렬됩니다.",
  projects: "모든 프로젝트",
  pinnedProjects: "고정된 프로젝트",
  hostPinned: "{{host}} · 고정됨",
  project: "프로젝트 선택",
  level: "정렬할 단계 선택",
  roots: "작업 공간",
  inactive: "비활성",
  chats: "{{name}}의 대화",
  children: "{{name}}의 하위 대화",
  empty: "순서를 조정할 항목이 없습니다.",
  failed: "순서를 저장하지 못했습니다. 다시 시도하십시오.",
  modeFailed: "순서가 저장되었습니다. 수동 정렬을 선택하여 적용하십시오.",
  previous: "이전 페이지",
  next: "다음 페이지",
};

export const orderText = defineTranslations({ resources: { en, ko, "zh-CN": zhCN, zh: zhCN } });
