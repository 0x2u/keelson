import { handleGithubWebhook } from "@/lib/github-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GitHub's webhook (a push, a finished CI run, a pull request): public (no session), authenticated by the HMAC signature of its body. */
export async function POST(request: Request) {
  return handleGithubWebhook(request);
}
