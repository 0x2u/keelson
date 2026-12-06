"use client";

import { GitBranchIcon, HardDriveIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { inspectRepoAction, type Inspection } from "@/app/new-project-actions";
import { OptionList } from "@/components/new-project/OptionList";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { ChoiceCards, TextField } from "@/components/ui/form";
import type { Option, PickableRepo } from "@/lib/new-project-wizard-core";

export type Found = Extract<Inspection, { ok: true }>;

/** Where the code is: a GitHub repository, read now to propose the file, or a checkout kept on the server, which cannot be read from here. */
export function SourceStep({
  repos,
  providers,
  initialRepo,
  onFound,
  onCheckout,
}: {
  repos: PickableRepo[];
  providers: Option[];
  initialRepo?: string;
  onFound: (found: Found) => void;
  onCheckout: (dir: string) => void;
}) {
  const [where, setWhere] = useState<"github" | "checkout">("github");
  const [repo, setRepo] = useState(initialRepo ?? "");
  const [branch, setBranch] = useState("");
  const [dir, setDir] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked = repos.find((r) => r.fullName.toLowerCase() === repo.trim().toLowerCase());

  async function analyse() {
    setPending(true);
    setError(null);
    try {
      const r = await inspectRepoAction(repo, branch.trim() === "" ? undefined : branch.trim());
      if (r.ok) onFound(r);
      else setError(r.error);
    } catch {
      setError("The repository could not be read. Try again.");
    } finally {
      setPending(false);
    }
  }

  const dirIssue = dir !== "" && !/^\/[^\0]*$/.test(dir) ? "An absolute path, starting with /." : undefined;
  const canRead = !pending && repo.trim() !== "";
  const canContinue = dir !== "" && dirIssue === undefined;
  return (
    <div className="grid gap-6">
      <ChoiceCards
        label="Where the code is"
        value={where}
        onChange={setWhere}
        options={[
          { value: "github", icon: <GitBranchIcon />, title: "A GitHub repository", description: "Read now: Keelson tells what it is and proposes the services. A public repository needs no GitHub connection." },
          { value: "checkout", icon: <HardDriveIcon />, title: "A checkout on the server", description: "A directory the agent builds from. It cannot be read from here: you say what it is." },
        ]}
      />
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (where === "github" && canRead) void analyse();
          if (where === "checkout" && canContinue) onCheckout(dir);
        }}
      >
        <Card>
          {where === "github" ? (
            <>
              <CardHeader title="The repository" titleAs="h3" description="Keelson reads its files once, now; nothing is written before you create the project. A public repository is read without GitHub." />
              <CardBody className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <TextField
                  id="repo"
                  label="Repository"
                  value={repo}
                  onChange={(e) => setRepo(e.target.value)}
                  list="known-repos"
                  placeholder="owner/name"
                  autoComplete="off"
                  autoFocus
                  mono
                  hint={repos.length > 0 ? "Pick one of the repositories the connection can read, or type any public one: owner/name, or paste its address." : "Write owner/name or paste the repository's address, with a branch, tag or commit if you want one."}
                />
                <datalist id="known-repos">
                  {repos.map((r) => (
                    <option key={r.fullName} value={r.fullName}>
                      {r.private ? "private" : ""}
                    </option>
                  ))}
                </datalist>
                <TextField id="repo-branch" label="Branch, tag or commit" optional value={branch} onChange={(e) => setBranch(e.target.value)} placeholder={picked?.defaultBranch || "the default branch"} autoComplete="off" mono />
                {providers.length > 0 && <OptionList label="Source providers" options={providers} className="sm:col-span-2" />}
                {error && (
                  <Callout tone="danger" title="Could not read the repository" className="sm:col-span-2">
                    {error}
                  </Callout>
                )}
              </CardBody>
              <CardFooter>
                <Button type="submit" variant="primary" loading={pending} disabled={!canRead}>
                  <SearchIcon />
                  {pending ? "Reading…" : "Read the repository"}
                </Button>
              </CardFooter>
            </>
          ) : (
            <>
              <CardHeader title="The checkout" titleAs="h3" description="The agent builds from this directory on the server." />
              <CardBody>
                <TextField
                  id="checkout"
                  label="Directory on the server"
                  value={dir}
                  onChange={(e) => setDir(e.target.value)}
                  placeholder="/srv/my-project"
                  autoComplete="off"
                  autoFocus
                  mono
                  error={dirIssue}
                  hint="It cannot be read from here: you tell what it is on the next step."
                />
              </CardBody>
              <CardFooter>
                <Button type="submit" variant="primary" disabled={!canContinue}>
                  Continue
                </Button>
              </CardFooter>
            </>
          )}
        </Card>
      </form>
    </div>
  );
}
