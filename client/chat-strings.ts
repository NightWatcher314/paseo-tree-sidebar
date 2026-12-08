// Text for the General project. English is the fallback for unsupported languages and missing keys.
import { defineTranslations } from "@getpaseo/plugin/client";

const en = {
  title: "General",
  newChat: "New chat",
  empty: "Talk about anything, outside any project",
  openFailed: "Couldn't open the chat folder",
};

const zhCN = {
  title: "通用",
  newChat: "新对话",
  empty: "不属于任何项目，随便聊",
  openFailed: "无法打开对话文件夹",
};

const ko: typeof en = {
  title: "일반",
  newChat: "새 대화",
  empty: "프로젝트 밖에서 자유롭게 대화하십시오",
  openFailed: "대화 폴더를 열지 못했습니다",
};

export const chatText = defineTranslations({
  resources: {
    en,
    ko,
    "zh-CN": zhCN,
    // The base code too, in case the app reports Chinese without its region.
    zh: zhCN,
  },
});
