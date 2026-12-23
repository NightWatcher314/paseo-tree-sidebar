import { shortCount } from "../../shared/sidebar-logic.ts";
import { leadingActivity } from "../../shared/workspace-activity.ts";
import { capsuleCounts, capsuleSummaryForNode } from "../../shared/session-status.ts";
import { loadClient } from "./client-sandbox.ts";

// Exercise the same layout, marks and counters in both row and settings tests.
const marks = {
  CountedMark: "CountedMark",
  StatusMark: "StatusMark",
  StatusGlyph: "StatusGlyph",
  StatusRing: "StatusRing",
  WorktreeBadge: "WorktreeBadge",
  WorktreeBranchText: "WorktreeBranchText",
  WorktreeMark: "WorktreeMark",
};

export const rowPresentation = loadClient("client/tree/row.tsx", [], {
  modules: {
    "../../shared/session-status": { capsuleCounts, capsuleSummaryForNode },
    "../../shared/workspace-activity": { leadingActivity },
    "../marks": marks,
    "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
    "@getpaseo/plugin/client/ui": { Icon: "Icon" },
    "./fold-chevron": { FoldChevron: "FoldChevron" },
  },
});

export const sessionContent = loadClient("client/tree/session-content.tsx", [], {
  modules: {
    "./row": rowPresentation,
    "../look": { TITLE_LINE: 20 },
    "../../shared/sidebar-logic": { shortCount },
    "../marks": marks,
    "@getpaseo/plugin/client/ui": { Icon: "Icon" },
  },
});
