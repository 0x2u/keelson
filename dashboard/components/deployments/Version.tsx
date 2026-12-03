import { VersionChip, VersionTag } from "@/components/kit/version";
import { cn } from "@/lib/utils";

/** One version: an image reference shows its tag (the whole reference on hover), a plain identifier shows as it is. */
function One({ value, serving, className }: { value: string; serving?: boolean; className?: string }) {
  return /[/:@]/.test(value) ? <VersionTag image={value} serving={serving} className={className} /> : <VersionChip tag={value} serving={serving} className={className} />;
}

/**
 * Any version a deployment or an environment names, as a chip that is never cut. Several services serving different
 * versions ("web ghcr.io/acme/web:2, worker ghcr.io/acme/worker:1", lib/projects-core `servingVersion`) are a chip each,
 * named by their service.
 */
export function Version({ value, serving, className }: { value: string; serving?: boolean; className?: string }) {
  if (!value.includes(", ")) return <One value={value} serving={serving} className={className} />;
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1", className)}>
      {value.split(", ").map((part) => {
        const space = part.indexOf(" ");
        const name = space > 0 ? part.slice(0, space) : "";
        return (
          <span key={part} className="inline-flex items-center gap-1 text-xs text-muted">
            {name}
            <One value={space > 0 ? part.slice(space + 1) : part} serving={serving} />
          </span>
        );
      })}
    </span>
  );
}
