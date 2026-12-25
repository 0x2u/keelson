import type { Metadata } from "next";
import { AddServer } from "@/components/servers/AddServer";
import { PageHeader } from "@/components/ui/page";
import { resumeConnectRun } from "@/lib/connect-machine-core";
import { connectAvailable, connectState } from "@/lib/connect-machine";
import { enrolParam } from "@/lib/enroll-core";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Add server" };

type Param = string | string[] | undefined;
const one = (v: Param) => (typeof v === "string" ? v : undefined);

export const dynamic = "force-dynamic"; // what the host says about this machine is read from a file, per request

export default async function NewServerPage({ searchParams }: { searchParams: Promise<Record<string, Param>> }) {
  await requireSession();
  const q = await searchParams;
  // An import hands over the address of a server that has no agent yet; the installer opens with it filled in.
  const prefill = { name: one(q.name), host: one(q.host), port: one(q.port), user: one(q.user) };
  const enrol = enrolParam(q.enrol);
  // The machine that runs the dashboard in one click, when the host's updater can install the agent here.
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const thisMachine = connectAvailable() ? { resume: resumeConnectRun(connectState(now), now) } : undefined;
  return (
    <>
      <PageHeader
        className="mx-auto max-w-3xl"
        crumbs={[{ label: "Servers", href: "/servers" }, { label: "Add server" }]}
        title="Add a server"
        description={
          thisMachine
            ? "Use the machine that runs this dashboard in one click, or run one command on another server: its agent installs itself and connects out to this dashboard, with nothing to open on the server."
            : "Run one command on the server: its agent installs itself and connects out to this dashboard, with nothing to open on the server."
        }
      />
      <AddServer key={`${enrol ?? ""}/${prefill.name}/${prefill.host}/${prefill.port}/${prefill.user}`} prefill={prefill} enrol={enrol} thisMachine={thisMachine} />
    </>
  );
}
