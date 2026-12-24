import { Tile, TILE_GRID } from "@/components/home/Tile";
import { RelativeTime } from "@/components/ui/time";
import { mainCell, type HomeRow } from "@/lib/home-core";

/** Every project with its state: what is wrong, or when it last changed. */
export function ProjectTiles({ rows }: { rows: readonly HomeRow[] }) {
  return (
    <ul className={TILE_GRID} aria-label="Projects">
      {rows.map((r) => {
        const cell = mainCell(r);
        const silent = cell?.kind === "silent";
        const status = cell === undefined ? ({ tone: "muted", label: "Nothing deployed" } as const) : cell.kind === "silent" ? ({ tone: "muted", label: `${cell.server} does not answer` } as const) : cell.view;
        const cause = cell?.kind === "answered" ? cell.cause : null;
        return (
          <li key={r.name} className="min-w-0">
            <Tile
              name={r.name}
              href={r.href}
              status={status}
              line={
                cause ? (
                  <span title={cause}>{cause}</span>
                ) : (
                  <>
                    {status.label}
                    {!silent && cell?.kind === "answered" && cell.at && (
                      <span className="text-faint">
                        {" · changed "}
                        <RelativeTime at={cell.at} />
                      </span>
                    )}
                  </>
                )
              }
            />
          </li>
        );
      })}
    </ul>
  );
}
