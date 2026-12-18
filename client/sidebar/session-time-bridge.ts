import { memo, useLayoutEffect } from "react";
import { useAgents, useTranslation } from "@getpaseo/plugin/client";
import { activityMinute, sessionTimes, type SessionTime } from "../../shared/session-time";
import type { AgentStatusEntry } from "../../shared/session-status";
import type { MutableKeyedStore } from "../keyed-store";
import { extText } from "./ext-strings";
import { visibleAgent } from "./use-tree-data";

/** Mounted only when timestamps are visible. Activity updates never invalidate the sort index. */
export const SessionTimeBridge = memo(function SessionTimeBridge({ owners, status, store }: {
  owners: ReadonlyMap<string, string>;
  status: ReadonlyMap<string, AgentStatusEntry>;
  store: MutableKeyedStore<SessionTime>;
}) {
  const { t } = useTranslation(extText);
  const yesterday = t("sessionTimeYesterday");
  const groups = useAgents({
    where: visibleAgent,
    groupBy: (a) => String(activityMinute(a.lastActivityAt, a.createdAt, status.get(a.ref.key)?.historySortMs)),
  });

  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      const now = new Date();
      store.setMap(sessionTimes(groups, owners, now, yesterday));
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    return () => clearTimeout(timer);
  }, [groups, owners, yesterday, store]);
  useLayoutEffect(() => () => store.setMap(new Map()), [store]);
  return null;
});
