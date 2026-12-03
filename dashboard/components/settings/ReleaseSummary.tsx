import { ArrowUpCircleIcon, ExternalLinkIcon } from "lucide-react";
import { CheckNowButton } from "@/components/settings/CheckNowButton";
import { UpdateButton } from "@/components/settings/UpdateButton";
import { StatusBadge } from "@/components/ui/badge";
import { Code, CodeBlock } from "@/components/ui/code";
import { TextLink } from "@/components/ui/page";
import { RelativeTime } from "@/components/ui/time";
import { dashboardVersion } from "@/lib/agent-binaries";
import { releaseCheck } from "@/lib/release-check";
import { updateCommand, type ReleaseCheck } from "@/lib/release-check-core";
import type { StatusView } from "@/lib/status-core";
import { updaterAvailable } from "@/lib/updater";
import { offersOneClick } from "@/lib/updater-core";

const STATUS: Record<ReleaseCheck["status"], StatusView | null> = {
  newer: { tone: "info", label: "Update available" },
  current: { tone: "success", label: "Up to date" },
  ahead: { tone: "muted", label: "Newer or custom build" },
  unknown: null,
};

/** What the dashboard asks and what it sends, said where the operator decides about it. */
function Privacy({ enabled }: { enabled: boolean }) {
  return (
    <p className="text-xs leading-5 text-faint" data-testid="release-privacy">
      {enabled ? (
        <>
          Once a day, and when you press Check now, this dashboard asks <Code>api.github.com</Code> for the latest release. The request carries no data about your servers or projects, only your address and this version. To stop it, set{" "}
          <Code>KEELSON_UPDATE_CHECK=off</Code> in <Code>dashboard.env</Code> beside <Code>compose.yaml</Code> and run <Code>docker compose up -d</Code> there.
        </>
      ) : (
        <>
          This dashboard makes no request to find newer releases. To turn the check on, remove <Code>KEELSON_UPDATE_CHECK=off</Code> from <Code>dashboard.env</Code> beside <Code>compose.yaml</Code> and run <Code>docker compose up -d</Code> there. It then asks{" "}
          <Code>api.github.com</Code> once a day, with no data about your servers.
        </>
      )}
    </p>
  );
}

/** The three steps of an update, in order, with the command that does the second. */
export function UpdateSteps({ tag }: { tag: string }) {
  return (
    <ol className="grid gap-4 text-[13px] text-muted" data-testid="update-steps">
      {[
        <>
          Back up the dashboard: download a copy in <TextLink href="/settings/backup">Settings, Backup</TextLink>.
        </>,
        <>
          <span>Update the dashboard: run this on the machine that hosts it, once. It keeps your data, master key, settings and domain, and sets up the one-click update: after it, updates are one click here.</span>
          <CodeBlock value={updateCommand(tag)} label="the update command" className="mt-2" wrap />
        </>,
        <>Update the agent of each server from its Update page, once the dashboard runs the new version.</>,
      ].map((body, i) => (
        <li key={i} className="flex gap-3">
          <span aria-hidden className="tabular flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[11px] font-semibold text-accent-text">
            {i + 1}
          </span>
          <div className="min-w-0 flex-1">{body}</div>
        </li>
      ))}
    </ol>
  );
}

/**
 * The latest release and how this dashboard stands against it. Pure: `ReleaseStatus` supplies the check. `oneClick`: the host
 * runs the updater, so the update is a button; otherwise the steps give the command to run on the host.
 */
export function ReleaseSummary({ check, oneClick = false }: { check: ReleaseCheck; oneClick?: boolean }) {
  if (!check.enabled) {
    return (
      <div className="grid gap-2" data-testid="release">
        <div className="flex items-center gap-2 text-[13px]">
          <span className="text-muted">Update check</span>
          <StatusBadge view={{ tone: "muted", label: "Off" }} />
        </div>
        <Privacy enabled={false} />
      </div>
    );
  }
  const { latest } = check;
  const status = latest ? STATUS[check.status] : null;
  return (
    <div className="grid gap-4" data-testid="release">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px]">
          <span className="text-muted">Latest release</span>
          {latest ? (
            <a href={latest.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-mono font-medium text-accent-text hover:underline">
              {latest.tag}
              <ExternalLinkIcon aria-hidden className="size-3" />
            </a>
          ) : (
            <span className="text-faint">{check.failed ? "unknown" : "none published yet"}</span>
          )}
          {status && <StatusBadge view={status} />}
          {check.checkedAt !== null && !check.failed && (
            <span className="text-xs text-faint">
              Checked <RelativeTime at={check.checkedAt} />
            </span>
          )}
        </div>
        <CheckNowButton />
      </div>
      {check.failed && (
        <p className="text-[13px] font-medium text-danger-text" role="status" data-testid="release-failed">
          Could not check: GitHub did not answer. The dashboard tries again in an hour{latest ? ", the release above is from an earlier check" : ""}.
        </p>
      )}
      {check.status === "newer" && latest && (
        <div className="rounded-xl bg-info-soft p-4 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--info)_25%,transparent)]">
          <p className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-fg">
            <ArrowUpCircleIcon aria-hidden className="size-4 text-info-text" />
            Update available: {latest.tag}
          </p>
          {oneClick ? (
            <div className="grid gap-3 text-[13px] text-muted" data-testid="update-one-click">
              <p>The database is copied first, the dashboard restarts for about a minute, and it returns by itself to this version if the new one is not healthy.</p>
              <div>
                <UpdateButton tag={latest.tag} />
              </div>
              <p>Then update the agent of each server from its Update page.</p>
            </div>
          ) : (
            <UpdateSteps tag={latest.tag} />
          )}
        </div>
      )}
      <Privacy enabled />
    </div>
  );
}

/** The release part of About: awaits the check (cached for a day, so this is slow only after a restart). */
export async function ReleaseStatus() {
  const check = await releaseCheck();
  const oneClick = check.enabled && check.status === "newer" && offersOneClick({ running: dashboardVersion(), latest: check.latest?.tag ?? null, updater: updaterAvailable() });
  return <ReleaseSummary check={check} oneClick={oneClick} />;
}
