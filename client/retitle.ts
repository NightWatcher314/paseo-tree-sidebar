// Whether Tree Sidebar's AI rename has a title plugin to answer it, and the shared press handler.
import { memo, useCallback, useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { usePaseo, useRpc } from "@getpaseo/plugin/client";
import { requestAndConfirmAiRetitle, retitleAvailability, type WorkspaceMetadataHandle } from "../shared/retitle-signal";
import { useOwnHost } from "./own-host";

const AVAILABILITY_REFRESH_MS = 30_000;

export interface RetitleAvailabilityStore {
  isAvailable(hostId: string | null | undefined): boolean;
  update(answer: { hostId: string | null; available: boolean } | undefined, ownHost: string | null): void;
}

/** Ref-backed reader updated by `RetitleBridge` so 30s polling never re-renders `NestedSidebar`. */
export function createRetitleAvailabilityStore(): RetitleAvailabilityStore {
  let currentAnswer: { hostId: string | null; available: boolean } | undefined;
  let currentOwnHost: string | null = null;
  return {
    isAvailable(hostId) {
      const answeredFor = currentAnswer?.hostId ?? currentOwnHost;
      if (hostId && answeredFor && hostId !== answeredFor) return true;
      return currentAnswer?.available ?? false;
    },
    update(answer, ownHost) {
      currentAnswer = answer;
      currentOwnHost = ownHost;
    },
  };
}

/** Headless bridge that runs the 30s retitle availability query isolated from the root sidebar. */
export const RetitleBridge = memo(function RetitleBridge({
  enabled,
  ownHost,
  store,
}: {
  enabled: boolean;
  ownHost: string | null;
  store: RetitleAvailabilityStore;
}) {
  const ask = useRpc(retitleAvailability);
  const query = useQuery({
    enabled,
    queryKey: ["tree-sidebar", "retitle", "availability"],
    queryFn: () => ask({}),
    staleTime: AVAILABILITY_REFRESH_MS,
    refetchInterval: AVAILABILITY_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: 1,
  });
  const answer = query.data;
  useEffect(() => {
    store.update(answer, ownHost);
  }, [store, answer, ownHost]);
  return null;
});

/**
 * Whether to offer AI rename for rows on `hostId`. Only this plugin's own daemon can say whether a
 * title plugin is enabled, so its rows follow that answer (hidden until it arrives); rows on other
 * hosts stay offered and rely on the press confirming the request was picked up.
 */
export function useRetitleAvailable(): (hostId: string | null | undefined) => boolean {
  const ask = useRpc(retitleAvailability);
  const ownHost = useOwnHost();
  const query = useQuery({
    queryKey: ["tree-sidebar", "retitle", "availability"],
    queryFn: () => ask({}),
    staleTime: AVAILABILITY_REFRESH_MS,
    refetchInterval: AVAILABILITY_REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: 1,
  });
  const answer = query.data;
  return useCallback(
    (hostId) => {
      const answeredFor = answer?.hostId ?? ownHost;
      if (hostId && answeredFor && hostId !== answeredFor) return true;
      return answer?.available ?? false;
    },
    [answer, ownHost],
  );
}

type Paseo = ReturnType<typeof usePaseo>;
type Toast = { show(message: string): void; error(message: string): void };
type Translate = (key: "aiRetitleRequested" | "aiRetitleFailed" | "aiRetitleUnanswered") => string;

/** Sends the request, then reports whether a title plugin took it instead of claiming success up front. */
export function runAiRetitle(
  paseo: Pick<Paseo, "workspaces">,
  reference: Parameters<Paseo["workspaces"]["ref"]>[0],
  agentId: string | null | undefined,
  toast: Toast,
  te: Translate,
): void {
  const handle = paseo.workspaces.ref(reference) as unknown as WorkspaceMetadataHandle;
  requestAndConfirmAiRetitle(handle, agentId)
    .then((outcome) => (outcome === "taken" ? toast.show(te("aiRetitleRequested")) : toast.error(te("aiRetitleUnanswered"))))
    .catch(() => toast.error(te("aiRetitleFailed")));
}
