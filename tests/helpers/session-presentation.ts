import { shortCount } from "../../shared/sidebar-logic.ts";
import { capsuleCounts } from "../../shared/session-status.ts";
import { loadClient } from "./client-sandbox.ts";

// Exercise the same layout, marks and counters in both row and settings tests.
const marks = {
  StatusMark: "StatusMark",
  StatusRing: "StatusRing",
  WorktreeBadge: "WorktreeBadge",
  WorktreeBranchText: "WorktreeBranchText",
  WorktreeMark: "WorktreeMark",
};

export const rowPresentation = loadClient("client/tree/row.tsx", [], {
  modules: {
    "../../shared/session-status": { capsuleCounts },
    "../marks": marks,
    "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
    "@getpaseo/plugin/client/ui": { Icon: "Icon" },
  },
});

export const sessionContent = loadClient("client/tree/session-content.tsx", [], {
  modules: {
    "./row": rowPresentation,
    "../../shared/sidebar-logic": { shortCount },
    "../marks": marks,
    "@getpaseo/plugin/client/ui": { Icon: "Icon" },
  },
});
