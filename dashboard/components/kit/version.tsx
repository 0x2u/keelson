import { CopyButton } from "@/components/ui/code";
import { Tooltip } from "@/components/ui/overlay";
import { middleTruncate, splitRef, versionText } from "@/lib/image-ref-core";
import { cn } from "@/lib/utils";

/** A version as a chip that is never cut: a tag, a short digest or a commit. `serving` marks what serves now. */
export function VersionChip({ tag, digest, serving, className }: { tag?: string; digest?: string; serving?: boolean; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 rounded-md px-1.5 font-mono text-[11.5px] leading-none",
        serving ? "bg-success-soft text-success-text" : "bg-raised text-fg shadow-[inset_0_0_0_1px_var(--line)]",
        className,
      )}
    >
      {serving && <span aria-hidden className="size-1.5 rounded-full bg-success" />}
      {(tag && versionText(tag)) ?? (digest ? `@${digest}` : "latest")}
      {tag !== undefined && digest !== undefined && <span className="text-faint">@{digest}</span>}
      {serving && <span className="sr-only"> (serving)</span>}
    </span>
  );
}

/** The version an image reference names, as a chip (the whole reference on hover). */
export function VersionTag({ image, serving, className }: { image: string; serving?: boolean; className?: string }) {
  const { tag, digest } = splitRef(image);
  return (
    <Tooltip content={<span className="font-mono break-all">{image}</span>}>
      <span tabIndex={0} className={cn("inline-flex max-w-full rounded-md align-middle outline-none focus-visible:ring-2 focus-visible:ring-accent", className)}>
        <VersionChip tag={tag} digest={digest} serving={serving} />
      </span>
    </Tooltip>
  );
}

/**
 * An image reference you can read: the repository cut in the middle when long, the tag (or short digest) in a chip that is
 * never cut, the whole reference on hover and behind copy.
 */
export function ImageRef({ value, copy = true, serving, className }: { value: string; copy?: boolean; serving?: boolean; className?: string }) {
  const { repository, tag, digest } = splitRef(value);
  return (
    <span className={cn("inline-flex max-w-full min-w-0 items-center gap-1.5 align-middle", className)}>
      <Tooltip content={<span className="font-mono break-all">{value}</span>}>
        <span tabIndex={0} className="inline-flex min-w-0 items-center gap-1.5 rounded-md font-mono text-xs text-muted outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <span className="min-w-0 truncate" aria-label={repository}>
            {middleTruncate(repository)}
          </span>
          <VersionChip tag={tag} digest={digest} serving={serving} />
        </span>
      </Tooltip>
      {copy && <CopyButton value={value} label="Copy image reference" />}
    </span>
  );
}
