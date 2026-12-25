import { FingerprintIcon, ShieldCheckIcon, SmartphoneIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { SetupSteps } from "@/components/setup/SetupSteps";
import { Button } from "@/components/ui/button";
import { secondFactorEnrolled } from "@/lib/auth/store";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Add a second factor" };

const FACTORS = [
  { icon: <SmartphoneIcon />, title: "Authenticator app", text: "A 6-digit code from 1Password, Aegis or Google Authenticator at each sign-in." },
  { icon: <FingerprintIcon />, title: "Passkey", text: "Your device's fingerprint, face or PIN. Needs an https address." },
];

export default async function SecurePage() {
  const account = await requireSession({ allowSetupSession: true });
  if (secondFactorEnrolled(account.id)) redirect("/");
  return (
    <AuthShell
      wide
      lead={<SetupSteps current={3} />}
      title="Add a second factor"
      description="Recommended. This dashboard can deploy to and read the logs of every server you connect, and for now one password is all that protects it. An authenticator app or a passkey adds a second check at sign-in."
      footer={<p className="text-center">You can do it later in Settings, Security; the readiness checklist reminds you.</p>}
    >
      <div className="grid gap-5">
        <ul className="grid gap-3">
          {FACTORS.map((f) => (
            <li key={f.title} className="flex items-start gap-3 rounded-xl bg-surface p-4 shadow-card">
              <div className="min-w-0">
                <p className="text-sm font-medium text-fg">{f.title}</p>
                <p className="mt-0.5 text-[13px] leading-5 text-muted">{f.text}</p>
              </div>
            </li>
          ))}
        </ul>
        <div className="grid gap-2">
          <Button asChild variant="primary" size="lg" className="w-full">
            <Link href="/settings/security">
              <ShieldCheckIcon /> Set up a second factor
            </Link>
          </Button>
          <Button asChild variant="ghost" size="lg" className="w-full">
            <Link href="/">
              Skip for now
            </Link>
          </Button>
        </div>
      </div>
    </AuthShell>
  );
}
