import Link from "next/link";
import type { ReactNode } from "react";
import { Version } from "@/components/deployments/Version";
import { Callout } from "@/components/ui/feedback";
import { RelativeTime } from "@/components/ui/time";
import type { RolloutTraffic } from "@/contract/types";
import { servingAfter, waitedSince, whenFact, type DeploymentAction, type DeploymentFacts as Facts } from "@/lib/deployment-view-core";
import { shortRef } from "@/lib/format";
import type { Tone } from "@/lib/status-core";

const V = ({ value }: { value: string }) => <Version value={shortRef(value)} className="align-middle" />;

/** A cause is a sentence of its own: the full stop it may end with is dropped so the paragraph punctuates it once. */
const cause = (error?: string) => (error ? <span className="font-mono text-xs break-words text-danger-text">{error.replace(/[.\s]+$/, "")}</span> : null);

const CALLOUT_TONE: Record<Tone, "success" | "info" | "warning" | "danger" | "muted"> = { success: "success", info: "info", warning: "warning", danger: "danger", muted: "muted" };

/**
 * The deployment in one paragraph, as a callout in its tone. One that did not go out says why, at which step, and what still
 * serves; one that did says what serves since when; a pending one says what it waits for. While one runs, `traffic` (from
 * its roll out, when the agent records one) says where the visitors are, so the sentence follows the switch.
 */
export function DeploymentSummary({ facts, status, env, waiting, failedStep, traffic }: { facts: Facts; status: string; env: string; waiting?: string; failedStep?: string; traffic?: RolloutTraffic }) {
  const version = <V value={facts.version} />;
  const serving = facts.servingVersion ?? facts.previousVersion;
  const stillServing = serving ? (
    <>
      {" "}
      <V value={serving} /> still serves {env}.
    </>
  ) : null;
  const why = cause(facts.error);
  const at = failedStep ? <> at {failedStep}</> : null;
  let body: ReactNode;
  if (waiting) body = waiting;
  else if (status === "running")
    body =
      traffic?.to === "new" ? (
        <>{version} serves {env} and is watched before the deployment ends.{facts.previousVersion ? <> <V value={facts.previousVersion} /> is kept to go back to.</> : null}</>
      ) : traffic?.to === "split" ? (
        <>{version} gets {traffic.percent} % of the visitors of {env}, the rest still go to {facts.previousVersion ? <V value={facts.previousVersion} /> : "the previous version"}.</>
      ) : (
        <>
          Deploying {version} to {env}.{serving ? <> <V value={serving} /> keeps serving until it is healthy.</> : " Nothing serves yet."}
        </>
      );
  else if (status === "succeeded")
    body = (
      <>
        {version} serves {env}
        {facts.finishedAt && (
          <>
            {" "}
            since <RelativeTime at={facts.finishedAt} />
          </>
        )}
        .
      </>
    );
  else if (status === "failed" || status === "rollback_failed")
    body = (
      <>
        {version} did not go out{at}
        {why ? <>: {why}.</> : "."}
        {stillServing}
      </>
    );
  else if (status === "rolled_back")
    body = (
      <>
        {version} was rolled back{at}
        {why ? <>: {why}.</> : "."}
        {stillServing}
      </>
    );
  else if (status === "cancelled" || status === "blocked")
    body = (
      <>
        {version} {status === "cancelled" ? "was cancelled" : "was blocked"}
        {at}
        {why ? <>: {why}.</> : "."}
        {stillServing}
      </>
    );
  else body = `${facts.view.label}.`;
  return (
    <Callout tone={CALLOUT_TONE[facts.view.tone]} role="status">
      <span className="text-[14px] leading-6 text-fg">{body}</span>
    </Callout>
  );
}

/** What a deployment waiting for a decision asks: who wants what, what changes, what serves until then. Approve and Reject are the header's actions. */
export function ApprovalBlock({ facts, env, approve }: { facts: Facts; env: string; approve?: DeploymentAction }) {
  const { needed, votes, selfApproval } = facts.approval ?? { needed: 1, votes: [], selfApproval: true };
  const people = needed > 1 || !selfApproval;
  const mine = approve?.enabled === true;
  const requestedAt = facts.approval?.requestedAt ?? facts.createdAt;
  return (
    <section aria-label="Approval requested" className="relative overflow-hidden rounded-xl bg-warning-soft p-4 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--warning)_35%,transparent)]">
      <div className="flex items-start gap-3.5">
        <div className="min-w-0 space-y-1.5 text-[13px] leading-6">
          <p className="text-[15px] font-semibold text-fg">{mine ? "Waiting for your decision" : "Waiting for an approval"}</p>
          <p className="text-fg">
            {facts.actor ?? "Somebody"} asked <RelativeTime at={requestedAt} /> to deploy <V value={facts.version} /> to {env}
            {facts.previousVersion ? (
              <>
                , replacing <V value={facts.previousVersion} />
              </>
            ) : null}
            .
          </p>
          {people && (
            <p className="text-fg">
              {needed > 1 ? `${votes.length} of ${needed} approvals so far` : "It takes the approval of somebody else"}
              {votes.length > 0 && `: ${votes.map((v) => v.by).join(", ")}`}.{approve && !approve.enabled && approve.note ? ` ${approve.note}` : ""}
            </p>
          )}
          <p className="text-muted">
            {facts.previousVersion ? <>{shortRef(facts.previousVersion)} keeps serving until then. </> : "Nothing serves until then. "}
            {needed > 1 ? "The last approval" : "Approving"} starts it and switches traffic once it is healthy; rejecting cancels it and changes nothing.
          </p>
        </div>
      </div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
      <dt className="shrink-0 text-[13px] text-muted">{label}</dt>
      <dd className="min-w-0 text-right text-[13px] break-words text-fg">{children}</dd>
    </div>
  );
}

/** Who started the deployment, from what, which version it replaces, when it ran. A fact with nothing to say is not a row. */
export function DeploymentFacts({ facts, repoHref }: { facts: Facts; repoHref?: string }) {
  const when = whenFact(facts);
  const waited = waitedSince(facts);
  const serving = servingAfter(facts);
  const decision = facts.approval?.decision;
  return (
    <dl className="divide-y">
      <Row label="Trigger">{facts.trigger}</Row>
      {facts.actor && <Row label="By">{facts.actor}</Row>}
      {facts.commit && (
        <Row label="Commit">
          {repoHref ? (
            <Link href={repoHref} className="font-mono text-xs text-accent-text hover:underline">
              {facts.commit.short}
            </Link>
          ) : (
            <span className="font-mono text-xs">{facts.commit.short}</span>
          )}
          {facts.commit.branch && <span className="text-muted"> on {facts.commit.branch}</span>}
        </Row>
      )}
      <Row label="Version">
        <V value={facts.version} />
      </Row>
      {facts.previousVersion && (
        <Row label="Previous version">
          <V value={facts.previousVersion} />
        </Row>
      )}
      {serving && (
        <Row label="Serving after">
          <V value={serving} />
        </Row>
      )}
      {waited && (
        <Row label="Created">
          <RelativeTime at={waited} />
        </Row>
      )}
      <Row label={facts.startedAt ? "Started" : "Created"}>
        <RelativeTime at={when.at} />
        {when.took && <span className="text-muted tabular"> · took {when.took}</span>}
      </Row>
      {decision && (
        <Row label="Approval">
          {decision}
          {decision === "approved" && facts.approval && facts.approval.votes.length > 1 ? ` by ${facts.approval.votes.map((v) => v.by).join(", ")}` : facts.approval?.decidedBy ? ` by ${facts.approval.decidedBy}` : ""}
        </Row>
      )}
      {facts.changeId && (
        <Row label="Change">
          <span className="font-mono text-xs break-all">{facts.changeId}</span>
        </Row>
      )}
    </dl>
  );
}
