import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { projectHostIdSchema } from "./project-rpc";

/** null means the host could not confirm safety. An empty list means no active browser. */
export const liveWorkspaces = defineRpc({
  name: "workspace.browser_activity",
  input: z.object({ hostId: projectHostIdSchema, verify: z.array(z.string().min(1).max(4096)).max(10000).optional() }),
  output: z.object({ workspaceIds: z.array(z.string()).nullable() }),
});
