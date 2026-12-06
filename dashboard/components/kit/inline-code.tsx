import { Fragment } from "react";

/**
 * Text that names commands and settings between backticks, as the agent writes them (`ufw enable`): the quoted parts in the
 * monospace face, without the backticks. An unmatched backtick stays as it is.
 */
export function WithCode({ text }: { text: string }) {
  const parts = text.split("`");
  if (parts.length < 3) return <>{text}</>;
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 && i < parts.length - 1 ? (
          <code key={i} className="rounded-sm bg-raised px-1 py-px font-mono text-[0.92em] text-fg">
            {p}
          </code>
        ) : (
          <Fragment key={i}>{i % 2 === 1 ? `\`${p}` : p}</Fragment>
        ),
      )}
    </>
  );
}
