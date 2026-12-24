"use server";

import { revalidatePath } from "next/cache";
import { audit } from "@/lib/auth/store";
import { GithubError, githubAccount, githubBranches } from "@/lib/github";
import { GithubAppError, appHookUrl, githubAppSlug, installationToken, installationTokens, invalidateInstalledRepos, setAppHookUrl } from "@/lib/github-app";
import { isAppId, isAppSlug, parsePrivateKey } from "@/lib/github-app-core";
import { connectBase } from "@/lib/github-connect";
import { staleHook } from "@/lib/github-connect-core";
import { parseRepo } from "@/lib/github-core";
import {
  githubAppSummary,
  githubConnection,
  regenerateWebhookSecret,
  removeGithubApp,
  removeGithubToken,
  removeWebhookSecret,
  saveGithubApp,
  saveGithubToken,
  webhookSecretSince,
} from "@/lib/integrations";
import { clientInfo, requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

// The GitHub credentials as connections of the dashboard's scope (`github/<name>`, lib/integrations.ts): a personal token, a
// GitHub App entered by hand (the manifest flow is in github-connect-actions.ts) and the webhook secret. Which repository a
// project deploys from is its file's `source`, edited with the configuration, not here.

export interface GithubState {
  error?: string;
  ok?: boolean;
  /** Something that succeeded only in part, to be shown next to the success. */
  notice?: string;
}

/** The longest private key accepted: a 4096-bit RSA key in PEM is about 3.3 KB. */
const PRIVATE_KEY_MAX = 16 * 1024;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function describe(err: unknown): string {
  return err instanceof GithubError || err instanceof GithubAppError ? err.message : "Something went wrong. Try again.";
}

async function record(event: string, detail?: string): Promise<void> {
  audit(event, detail, (await clientInfo()).ip);
}

/** Connects (or replaces) the GitHub token after GitHub has accepted it. The token itself is never logged. */
export async function connectGithubAction(_prev: GithubState, form: FormData): Promise<GithubState> {
  await requireSession();
  const token = text(form, "token");
  if (token === "") return { error: "Paste a token." };
  if (token.length > 255 || /\s/.test(token)) return { error: "That does not look like a GitHub token." };
  let account: string;
  try {
    account = await githubAccount(token);
  } catch (err) {
    return { error: describe(err) };
  }
  saveGithubToken(token, account);
  await record("github_connected", account);
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function disconnectGithubAction(): Promise<void> {
  await requireSession();
  if (removeGithubToken()) await record("github_disconnected");
  revalidatePath("/", "layout");
}

/**
 * The branches of a repository, for the pickers of a source: read with the connected token, or with the GitHub App's
 * installation token when only the App is set up. An error comes back as a message, never thrown: the form then lets the
 * branch be typed.
 */
export async function repoBranchesAction(repo: string): Promise<{ branches: string[]; error?: string }> {
  await requireSession();
  const name = parseRepo(repo);
  if (!name) return { branches: [], error: "That is not a repository name." };
  try {
    const token = githubConnection()?.token ?? (await installationToken(name));
    return { branches: await githubBranches(token, name) };
  } catch (err) {
    return { branches: [], error: describe(err) };
  }
}

/**
 * Saves a GitHub App entered by hand: its ID and private key, and its slug (its name in github.com/apps/<name>), or the one
 * GitHub reports when the form has none. The key is write-only: it is never returned, shown or logged.
 */
export async function saveGithubAppAction(_prev: GithubState, form: FormData): Promise<GithubState> {
  await requireSession();
  const locked = await stepUpError(stepUp.githubApp(), "saving the GitHub App");
  if (locked) return { error: locked };
  const appId = text(form, "appId");
  const privateKey = text(form, "privateKey");
  let slug = text(form, "slug");
  if (!isAppId(appId)) return { error: "The App ID is the number at the top of the App's settings page on GitHub." };
  if (privateKey === "") return { error: "Paste the private key (the whole .pem file)." };
  if (privateKey.length > PRIVATE_KEY_MAX) return { error: "That does not look like a private key." };
  if (slug !== "" && !isAppSlug(slug)) return { error: "The App's name in its GitHub address (github.com/apps/<name>) uses letters, digits and dashes." };
  try {
    parsePrivateKey(privateKey);
    const known = await githubAppSlug(appId, privateKey);
    if (slug === "") slug = known;
  } catch (err) {
    return { error: err instanceof Error && !(err instanceof GithubAppError) ? err.message : describe(err) };
  }
  saveGithubApp({ appId, slug: slug === "" ? null : slug, privateKey });
  installationTokens.clear();
  invalidateInstalledRepos();
  await record("github_app_saved", `App ${appId}`);
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Removes the App's credentials, with the webhook secret that came with it. */
export async function removeGithubAppAction(): Promise<void> {
  await requireSession();
  const had = githubAppSummary();
  removeGithubApp();
  installationTokens.clear();
  invalidateInstalledRepos();
  if (had) await record("github_app_removed", `App ${had.appId}`);
  revalidatePath("/", "layout");
}

/** Makes GitHub send the App's deliveries to the address this dashboard is served at now (KEELSON_PUBLIC_URL, never one from the request). */
export async function moveGithubHookAction(): Promise<GithubState> {
  await requireSession();
  const base = connectBase();
  if (!base.ok) return { error: base.error };
  try {
    const stale = staleHook(await appHookUrl(), base.origin);
    if (stale) {
      await setAppHookUrl(stale.expected);
      await record("github_app_hook_moved", `from ${stale.held} to ${stale.expected}`);
    }
  } catch (err) {
    return { error: describe(err) };
  }
  revalidatePath("/settings/integrations");
  return { ok: true };
}

export interface WebhookSecretState {
  error?: string;
  /** The new secret: returned once, to be copied into GitHub. It is not stored anywhere readable. */
  secret?: string;
}

/** Creates the webhook secret of a repository's webhook set up by hand, or replaces it (the old one stops working at once). */
export async function generateWebhookSecretAction(): Promise<WebhookSecretState> {
  await requireSession();
  const locked = await stepUpError(stepUp.webhookSecret(), "generating the webhook secret");
  if (locked) return { error: locked };
  const replaced = webhookSecretSince() !== null;
  const secret = regenerateWebhookSecret();
  await record(replaced ? "webhook_secret_regenerated" : "webhook_secret_created");
  revalidatePath("/", "layout");
  return { secret };
}

export async function removeWebhookSecretAction(): Promise<void> {
  await requireSession();
  if (removeWebhookSecret()) await record("webhook_secret_removed");
  revalidatePath("/", "layout");
}
