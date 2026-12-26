import Link from "next/link";
import type { ReactNode } from "react";
import { OptionList } from "@/components/new-project/OptionList";
import { Card } from "@/components/ui/card";
import { RowLink } from "@/components/ui/table";
import { wizardHref, type Option } from "@/lib/new-project-wizard-core";
import { templateHref } from "@/lib/templates-core";
import { TEMPLATES } from "@/lib/templates-data";

/** One way in, as a large card that is a link: an icon, what it is, what it needs, and where it leads. */
function Door({ href, title, description, cta, children }: { href: string; title: string; description: string; cta: string; children?: ReactNode }) {
  return (
    <li className="flex">
      <Card interactive className="group flex flex-1 flex-col gap-4 p-6">
        <div className="grid gap-1.5">
          <h2 className="text-base font-semibold">
            <RowLink href={href}>{title}</RowLink>
          </h2>
          <p className="text-[13px] leading-5 text-muted">{description}</p>
        </div>
        {children && <div className="relative z-10 grid gap-3 text-[13px] leading-5 text-muted">{children}</div>}
        <span aria-hidden className="mt-auto inline-flex items-center gap-1.5 pt-2 text-[13px] font-medium text-accent-text">
          {cta}
        </span>
      </Card>
    </li>
  );
}

/**
 * The four ways to a project: a template (a well-known app that needs only a name and a domain), a repository (Keelson reads it
 * and proposes the file), a public image behind a domain, and a project file that already exists. All end in the same place,
 * the file, which is shown and edited before anything is written.
 */
export function NewProjectDoors({ githubConnected, server, providers }: { githubConnected: boolean; server?: string; providers: Option[] }) {
  const query = server ? { server } : {};
  return (
    <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-4" data-testid="doors">
      <Door
        href={templateHref(query)}
        title="Start from a template"
        description={`A well-known app in two clicks: ${TEMPLATES.map((t) => t.name).join(", ")}. Each runs from one pinned image with its data in a volume.`}
        cta="Choose a template"
      />
      <Door
        href={wizardHref({ door: "repository", ...query })}
        title="From a repository"
        description="Keelson reads the repository, tells what it is and proposes the project file: a Dockerfile, a Next.js or Vite app, an API in Node.js, Python or Go, a Laravel, Symfony or PHP site, a Discord or Telegram bot, a browser extension, a static site or a compose file."
        cta="Choose a repository"
      >
        {!githubConnected && (
          <p>
            GitHub is not connected: public repositories can be read, private ones need a connection in{" "}
            <Link href="/settings/connections" className="font-medium text-fg underline underline-offset-4">
              Settings
            </Link>
            .
          </p>
        )}
        <OptionList label="Where the code can come from" options={providers} />
      </Door>
      <Door
        href={wizardHref({ door: "image", ...query })}
        title="From an image"
        description="Run a public image, such as traefik/whoami:v1.10.3, behind a domain. No repository and no GitHub needed: name the image, its port and the domain."
        cta="Use an image"
      />
      <Door
        href={wizardHref({ door: "import", ...query })}
        title="Import a project file"
        description="Paste a Keelson project file you already have. It is checked line by line as you paste it, and created as it is."
        cta="Import a file"
      />
    </ul>
  );
}
