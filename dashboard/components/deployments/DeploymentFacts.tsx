import Link from "next/link";
import type { ReactNode } from "react";
import { INLINE_LINK } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { servingAfter, waitedSince, whenFact, type DeploymentFacts as Facts } from "@/lib/deployment-view-core";
import { shortRef } from "@/lib/format";

const V = ({ children }: { children: ReactNode }) => <span className="font-mono text-xs">{children}</span>;

/** A cause is a sentence of its own: the full stop it may end with is dropped so the paragraph punctuates it once. */
const cause = (error?: string) => (error ? <span className="font-mono text-xs break-words text-destructive-text">{error.replace(/[.\s]+$/, "")}</span> : null);

/**
 * The deployment in one paragraph. One that did not go out says why, at which step, and what still serves; one that did says
 * what serves since when. A pending one says what it waits for; one waiting for a decision has its own block above the steps.
 */
export function DeploymentSummary({ facts, status, env, waiting, failedStep }: { facts: Facts; status: string; env: string; waiting?: string; failedStep?: string }) {
  const version = <V>{shortRef(facts.version)}</V>;
  const serving = facts.servingVersion ?? facts.previousVersion;
  const stillServing = serving ? (
    <>
      {" "}
      <V>{shortRef(serving)}</V> still serves {env}.
    </>
  ) : null;
  const why = cause(facts.error);
  const at = failedStep ? <> at {failedStep}</> : null;
  let body: ReactNode;
  if (waiting) body = waiting;
  else if (status === "running")
    body = (
      <>
        Deploying {version} to {env}.{serving ? <> <V>{shortRef(serving)}</V> keeps serving until it is healthy.</> : " Nothing serves yet."}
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
  return <p className="max-w-prose text-sm leading-relaxed">{body}</p>;
}

/**
 * What a deployment waiting for a decision asks: who wants what, what changes and what would serve afterwards. Approve and
 * Reject are the header's actions.
 */
export function ApprovalBlock({ facts, env }: { facts: Facts; env: string }) {
  const requestedAt = facts.approval?.requestedAt ?? facts.createdAt;
  return (
    <section aria-label="Approval requested" className="space-y-1.5 border-l-2 border-warning pl-4 text-sm leading-relaxed">
      <p className="font-medium">Waiting for your decision</p>
      <p className="max-w-prose">
        {facts.actor ?? "Somebody"} asked <RelativeTime at={requestedAt} /> to deploy <V>{shortRef(facts.version)}</V> to {env}
        {facts.previousVersion ? (
          <>
            , replacing <V>{shortRef(facts.previousVersion)}</V>
          </>
        ) : null}
        .
      </p>
      <p className="max-w-prose text-muted-foreground">
        {facts.previousVersion ? <>{shortRef(facts.previousVersion)} keeps serving until you approve. </> : "Nothing serves until you approve. "}
        Approving starts it and switches traffic once it is healthy; rejecting cancels it and changes nothing.
      </p>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_1fr] gap-x-4 py-2 text-sm sm:grid-cols-[10rem_1fr]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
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
    <dl className="divide-y border-y">
      <Fact label="Trigger">{facts.trigger}</Fact>
      {facts.actor && <Fact label="By">{facts.actor}</Fact>}
      {facts.commit && (
        <Fact label="Commit">
          {repoHref ? (
            <Link href={repoHref} className={`${INLINE_LINK} font-mono text-xs`}>
              {facts.commit.short}
            </Link>
          ) : (
            <V>{facts.commit.short}</V>
          )}
          {facts.commit.branch && <span className="text-muted-foreground"> on {facts.commit.branch}</span>}
        </Fact>
      )}
      <Fact label="Version">
        <V>{shortRef(facts.version)}</V>
      </Fact>
      {facts.previousVersion && (
        <Fact label="Previous version">
          <V>{shortRef(facts.previousVersion)}</V>
        </Fact>
      )}
      {serving && (
        <Fact label="Serving after">
          <V>{shortRef(serving)}</V>
        </Fact>
      )}
      {waited && (
        <Fact label="Created">
          <RelativeTime at={waited} />
        </Fact>
      )}
      <Fact label={facts.startedAt ? "Started" : "Created"}>
        <RelativeTime at={when.at} />
        {when.took && <span className="text-muted-foreground tabular-nums"> · took {when.took}</span>}
      </Fact>
      {decision && (
        <Fact label="Approval">
          {decision}
          {facts.approval?.decidedBy ? ` by ${facts.approval.decidedBy}` : ""}
        </Fact>
      )}
      {facts.changeId && (
        <Fact label="Change">
          <span className="font-mono text-xs break-all">{facts.changeId}</span>
        </Fact>
      )}
    </dl>
  );
}
