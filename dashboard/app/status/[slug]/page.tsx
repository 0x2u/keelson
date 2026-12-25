import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { AutoRefresh } from "@/components/status/AutoRefresh";
import { StatusPageView } from "@/components/status/StatusPageView";
import { isSlug } from "@/lib/status-page-core";
import { loadPublicStatus } from "@/lib/status-pages";

// Public: anyone with the address reads it, without a session (see `isPublic` in proxy.ts). It shows what `publicStatus`
// returns and nothing else: no server, no project, no error.

type Props = { params: Promise<{ slug: string }> };

const statusOf = cache((slug: string) => (isSlug(slug) ? loadPublicStatus(slug) : Promise.resolve(undefined)));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const status = await statusOf((await params).slug);
  return status ? { title: { absolute: `${status.title} status` }, description: status.overall.label } : {};
}

export default async function PublicStatusPage({ params }: Props) {
  const status = await statusOf((await params).slug);
  if (!status) notFound();
  return (
    <>
      <StatusPageView status={status} />
      <AutoRefresh />
    </>
  );
}
