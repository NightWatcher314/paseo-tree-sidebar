import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { projectHostIdSchema } from "./project-rpc";

export const undoWorkspaceArchive = defineRpc({
  name: "workspace.archive.undo",
  input: z.object({
    hostId: projectHostIdSchema,
    workspaceId: z.string().min(1).max(4096).regex(/\S/),
  }),
  output: z.object({ done: z.boolean() }),
});
