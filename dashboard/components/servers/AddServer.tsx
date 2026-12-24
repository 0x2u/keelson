"use client";

import { ChevronDownIcon, FileJsonIcon, KeyRoundIcon, LaptopIcon, PlugIcon, TerminalSquareIcon, TicketIcon } from "lucide-react";
import { Collapsible } from "radix-ui";
import { ConnectMachine } from "@/components/servers/ConnectMachine";
import { ConnectServer } from "@/components/servers/ConnectServer";
import { EnrolServer } from "@/components/servers/EnrolServer";
import { ImportServers } from "@/components/servers/ImportServers";
import { ManualInstall } from "@/components/servers/ManualInstall";
import { ServerForm } from "@/components/servers/ServerForm";
import { SshInstallWizard, type InstallPrefill } from "@/components/servers/SshInstallWizard";
import { UseThisMachine } from "@/components/servers/UseThisMachine";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ConnectRun } from "@/lib/connect-machine-core";

const WAYS = [
  { id: "ssh", label: "Install over SSH", icon: KeyRoundIcon, when: "When the server can be reached over SSH from this dashboard, and its agent should be reached at an address with mutual TLS." },
  { id: "enrol", label: "Enrol with a code", icon: TicketIcon, when: "When the agent runs on a server this dashboard can reach, and you want mutual TLS without typing certificates: the agent prints a one-time line to paste here." },
  { id: "machine", label: "A computer that connects", icon: LaptopIcon, when: "For a Mac or laptop that does not serve traffic: it can build images, and it is not a server to deploy to." },
  { id: "manual", label: "Run it yourself", icon: TerminalSquareIcon, when: "When this dashboard has no SSH access to the server: you run the installer there and paste what it prints." },
  { id: "existing", label: "Existing agent", icon: PlugIcon, when: "For an agent you already run: give its address and token. The dashboard checks that it answers before saving." },
  { id: "import", label: "Import a file", icon: FileJsonIcon, when: "To register several servers at once from a JSON file." },
] as const;

/**
 * Add a server: the machine that runs this dashboard in one click when the host can do it (`thisMachine`, with the run that was
 * already going when the page opened), then the one-command install for any other server. The ways that reach the agent from the dashboard (SSH, a code, an address)
 * or connect something that is not a server stay under Advanced. A prefill (from an import) or an enrolment string in the
 * link opens Advanced on the tab that takes it: the installer filled in, or the code field filled, never sent.
 */
export function AddServer({ prefill, enrol, thisMachine }: { prefill?: InstallPrefill; enrol?: string; thisMachine?: { resume: ConnectRun | null } }) {
  const prefilled = prefill !== undefined && Object.values(prefill).some((v) => v !== undefined);
  return (
    <div className="mx-auto grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-6">
      {thisMachine && <UseThisMachine resume={thisMachine.resume} />}
      <ConnectServer thisMachine={thisMachine !== undefined} />
      <Collapsible.Root defaultOpen={enrol !== undefined || prefilled} asChild>
        <section data-testid="add-server-advanced" className="grid grid-cols-[minmax(0,1fr)] gap-6">
          <Collapsible.Trigger asChild>
            <button type="button" className="group flex w-full items-center justify-between gap-4 rounded-xl bg-surface px-5 py-4 text-left shadow-card transition-colors outline-none hover:bg-raised/60 focus-visible:ring-2 focus-visible:ring-accent">
              <span>
                <span className="block text-[14px] font-semibold">Advanced</span>
                <span className="mt-0.5 block text-[13px] text-muted">Reach the agent from this dashboard (SSH, a code, an address), run it yourself, or connect a computer that builds.</span>
              </span>
              <ChevronDownIcon aria-hidden className="size-4 shrink-0 text-faint transition-transform group-data-[state=open]:rotate-180" />
            </button>
          </Collapsible.Trigger>
          <Collapsible.Content forceMount className="data-[state=closed]:hidden">
            <Tabs defaultValue={enrol ? "enrol" : "ssh"}>
              <TabsList aria-label="How to add the server">
                {WAYS.map((w) => (
                  <TabsTrigger key={w.id} value={w.id}>
                    <w.icon className="size-4 text-faint" aria-hidden />
                    {w.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {WAYS.map((w) => (
                <TabsContent key={w.id} value={w.id} className="grid gap-4">
                  <p className="text-[13px] text-muted">{w.when}</p>
                  {w.id === "ssh" && <SshInstallWizard prefill={prefill} />}
                  {w.id === "enrol" && <EnrolServer initial={enrol} />}
                  {w.id === "machine" && <ConnectMachine />}
                  {w.id === "manual" && <ManualInstall />}
                  {w.id === "existing" && <ServerForm />}
                  {w.id === "import" && <ImportServers />}
                </TabsContent>
              ))}
            </Tabs>
          </Collapsible.Content>
        </section>
      </Collapsible.Root>
    </div>
  );
}
