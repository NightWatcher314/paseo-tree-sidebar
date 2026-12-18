import { defineTranslations } from "@getpaseo/plugin/client";

const en = {
  needsInput: "Needs input",
  waiting: "Waiting",
  pin: "Pin filters",
  unpin: "Unpin filters",
  countHint: "Workspaces matching this status and the other filter groups",
};

const zhCN: typeof en = {
  needsInput: "待输入",
  waiting: "等回报",
  pin: "固定筛选",
  unpin: "取消固定筛选",
  countHint: "符合该状态及其他分类条件的工作区数",
};

const ko: typeof en = {
  needsInput: "입력 대기",
  waiting: "결과 대기",
  pin: "필터 고정",
  unpin: "필터 고정 해제",
  countHint: "이 상태와 다른 필터 조건에 맞는 작업 공간 수",
};

export const filterGridText = defineTranslations({ resources: { en, ko, "zh-CN": zhCN, zh: zhCN } });
