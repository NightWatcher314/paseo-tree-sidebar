// Client bridge for project-level 48h activity timestamps: mounted only when frecency sorting
// is active, so other sort modes pay zero RPC, subscription, or timer overhead.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import {
  EMPTY_PROJECT_ACTIVITY,
  getProjectActivity,
  watchProjectActivity,
  type ProjectActivitySnapshot,
} from "../shared/project-activity";

export const PROJECT_ACTIVITY_KEY = ["tree-sidebar", "projectActivity", 1] as const;

const SUBSCRIPTION_INPUT = {} as const;
const DECAY_TICK_MS = 5 * 60 * 1000;

export interface ProjectActivityState {
  readonly events: Readonly<Record<string, readonly number[]>>;
  readonly now: number;
}

export const EMPTY_PROJECT_ACTIVITY_STATE: ProjectActivityState = {
  events: EMPTY_PROJECT_ACTIVITY.events,
  now: 0,
};

export function ProjectActivityBridge({
  onChange,
}: {
  onChange(state: ProjectActivityState): void;
}) {
  const get = useRpc(getProjectActivity);
  const queryClient = useQueryClient();
  const [now, setNow] = useState(() => Date.now());

  const query = useQuery({
    queryKey: PROJECT_ACTIVITY_KEY,
    queryFn: (): Promise<ProjectActivitySnapshot> => get({}),
    staleTime: 60_000,
    retry: 2,
  });

  useSubscription(watchProjectActivity, SUBSCRIPTION_INPUT, (snapshot) => {
    queryClient.setQueryData<ProjectActivitySnapshot>(PROJECT_ACTIVITY_KEY, snapshot);
    setNow(Date.now());
  });

  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => {
      setNow(Date.now());
    }, DECAY_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const events = query.data?.events ?? EMPTY_PROJECT_ACTIVITY.events;
  useEffect(() => {
    onChange({ events, now });
  }, [events, now, onChange]);

  return null;
}
