import Link from "next/link";
import type { ReactNode } from "react";
import { OptionList } from "@/components/new-project/OptionList";
import { Button } from "@/components/ui/button";
import { INLINE_LINK } from "@/components/layout";
import { wizardHref, type Option } from "@/lib/new-project-wizard-core";
import { cn } from "@/lib/utils";

/** One way in: what it is, a line on what it needs, and the one action that starts it. */
function Door({ title, description, children, action }: { title: string; description: string; children?: ReactNode; action: ReactNode }) {
  return (
    <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-8">
      <div className="min-w-0 space-y-1.5">
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="text-sm text-muted-foreground">{description}</p>
        {children && <div className="space-y-2 text-sm text-muted-foreground">{children}</div>}
      </div>
      <div className="shrink-0">{action}</div>
    </li>
  );
}

/**
 * The three ways to a project: a repository (Keelson reads it and proposes the file), a public image behind a domain, and a
 * project file that already exists. All end in the same place, the file, which is shown and edited before anything is written.
 */
export function NewProjectDoors({ githubConnected, server, providers }: { githubConnected: boolean; server?: string; providers: Option[] }) {
  const query = server ? { server } : {};
  return (
    <ul className="max-w-3xl divide-y rounded-lg border" data-testid="doors">
      <Door
        title="From a repository"
        description="Keelson reads the repository, tells what it is and proposes the project file: a Dockerfile, a Next.js or Vite app, an API, a Discord or Telegram bot, a browser extension, a static site or a compose file."
        action={
          <Button asChild>
            <Link href={wizardHref({ door: "repository", ...query })}>Choose a repository</Link>
          </Button>
        }
      >
        {!githubConnected && (
          <p>
            GitHub is not connected: public repositories read, private ones need a connection in{" "}
            <Link href="/settings/connections" className={cn(INLINE_LINK, "text-foreground")}>
              Settings
            </Link>
            .
          </p>
        )}
        <OptionList label="Where the code can come from" options={providers} />
      </Door>
      <Door
        title="From an image"
        description="Run a public image, such as traefik/whoami:v1.10.3, behind a domain. No repository and no GitHub needed: name the image, its port and the domain."
        action={
          <Button asChild variant="outline">
            <Link href={wizardHref({ door: "image", ...query })}>Use an image</Link>
          </Button>
        }
      />
      <Door
        title="Import a project file"
        description="Paste a keelson project file you already have. It is checked line by line as you paste it, and created as it is."
        action={
          <Button asChild variant="outline">
            <Link href={wizardHref({ door: "import", ...query })}>Import a file</Link>
          </Button>
        }
      />
    </ul>
  );
}
