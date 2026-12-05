import { toast } from "sonner";
import type { ConfigOutcome } from "@/contract/types";

/**
 * Says that a project's file was saved, and, apart and until it is read, each copy of the file on another server
 * (`build.on`) that could not follow the save: a build there would use the old file.
 */
export function toastSaved(outcome: Pick<ConfigOutcome, "issues">, title: string, description: string | null = "A new version of the project's file is in Configuration.") {
  toast.success(title, description ? { description } : undefined);
  for (const i of outcome.issues) if (i.code === "copy_not_followed") toast.warning(i.message, { duration: Infinity });
}
