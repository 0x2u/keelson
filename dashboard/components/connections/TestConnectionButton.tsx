"use client";

import { FlaskConicalIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { testConnectionAction } from "@/app/connections-actions";
import { toastActionError } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";

/** Tests a connection with the secrets the dashboard holds. A type with no test says so; it is not an error. */
export function TestConnectionButton({ type, name, size = "xs" }: { type: string; name: string; size?: "xs" | "sm" }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  async function test() {
    setPending(true);
    try {
      const r = await testConnectionAction({ type, name });
      if (!r.ok) toastActionError(`Could not test ${type}/${name}`, r.error);
      else if (r.value.ok) toast.success(`${type}/${name} works`, { description: r.value.detail });
      else if (r.value.reason === "unsupported") toast.info(r.value.detail);
      else toast.error(`${type}/${name} failed its test`, { description: r.value.detail });
      router.refresh();
    } catch {
      toast.error("The request failed before the dashboard answered.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Button type="button" variant="ghost" size={size} loading={pending} onClick={() => void test()}>
      <FlaskConicalIcon aria-hidden />
      {pending ? "Testing…" : "Test"}
    </Button>
  );
}
