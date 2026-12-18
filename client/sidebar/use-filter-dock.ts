import { useCallback, useRef } from "react";
import { defineSettings } from "@getpaseo/plugin";
import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { extText } from "./ext-strings";

// Pinning a large panel on a monitor should not eat the phone's drawer.
const filterDock = defineSettings({
  id: "filter-dock",
  scope: "device",
  version: 1,
  schema: z.object({ pinned: z.boolean().default(false) }),
});

export function useFilterDock() {
  const state = useSettings(filterDock);
  const toast = useToast();
  const { t } = useTranslation(extText);
  const latest = useRef({ state, toast, t });
  latest.current = { state, toast, t };
  const toggle = useCallback(async () => {
    const { state, toast, t } = latest.current;
    if (state.status !== "ready" || state.saving) return;
    if (!await state.save({ pinned: !state.values.pinned }, state.revision).catch(() => false)) {
      toast.error(t("saveFailed"));
    }
  }, []);
  return { pinned: state.status === "ready" && state.values.pinned, toggle };
}
