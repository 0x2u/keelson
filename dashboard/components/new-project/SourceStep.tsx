"use client";

import { LoaderCircleIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { inspectRepoAction, type Inspection } from "@/app/new-project-actions";
import { SegmentedControl, TextField } from "@/components/forms/fields";
import { OptionList } from "@/components/new-project/OptionList";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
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
  return (
    <div className="grid max-w-2xl gap-4">
      <SegmentedControl label="Where the code is" value={where} onChange={(v) => setWhere(v as "github" | "checkout")} options={[{ value: "github", label: "A GitHub repository" }, { value: "checkout", label: "A checkout on the server" }]} />
      {where === "github" ? (
        <>
          <TextField
            id="repo"
            label="Repository"
            required
            value={repo}
            onChange={setRepo}
            list="known-repos"
            placeholder="owner/name"
            mono
            help={repos.length > 0 ? "Pick one of the repositories the connection can read, or type any public one." : "Write owner/name or paste the repository's address."}
          />
          <datalist id="known-repos">
            {repos.map((r) => (
              <option key={r.fullName} value={r.fullName}>
                {r.private ? "private" : ""}
              </option>
            ))}
          </datalist>
          <TextField id="repo-branch" label="Branch" optional value={branch} onChange={setBranch} placeholder={picked?.defaultBranch || "the default branch"} mono />
          <OptionList label="Source providers" options={providers} />
          {error && <Notice title="Could not read the repository">{error}</Notice>}
          <div>
            <Button onClick={analyse} disabled={pending || repo.trim() === ""}>
              {pending ? <LoaderCircleIcon className="animate-spin" /> : <SearchIcon />}
              {pending ? "Reading…" : "Read the repository"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <TextField id="checkout" label="Directory on the server" required value={dir} onChange={setDir} placeholder="/srv/my-project" mono error={dirIssue} help="The agent builds from this directory. It cannot be read from here: you tell what it is on the next step." />
          <div>
            <Button onClick={() => onCheckout(dir)} disabled={dir === "" || dirIssue !== undefined}>
              Continue
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
