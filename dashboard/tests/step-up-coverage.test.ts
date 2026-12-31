import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The regression guard of the step-up policy (lib/step-up-core.ts): a server action that changes something must either ask
 * for the unlock or be on the reviewed list below, with the reason it does not need it. A new action that does neither fails
 * here, so "forgot to ask for the unlock" cannot reach a release unnoticed (the review of 0.1.0-rc1 found seven such).
 *
 * "Asks" is looked for in the action's own source: a call to `stepUpError(...)`, or `change(...)` given a `check:` (the
 * configuration wrapper of lib/config-change.ts). The check is textual on purpose: it is cheap, and an action that hides the
 * call behind a helper is put on the list, with the helper named in its reason.
 */

const APP_DIR = path.resolve(__dirname, "../app");

interface Action {
  key: string;
  file: string;
  name: string;
  source: string;
}

/** Every exported function of every "use server" file under app/, with its source text. */
function actions(): Action[] {
  const files = readdirSync(APP_DIR, { recursive: true, encoding: "utf8" })
    .filter((f) => /(^|\/)[^/]*actions\.ts$/.test(f) && !/ 2\.ts$/.test(f))
    .sort();
  const found: Action[] = [];
  for (const file of files) {
    const text = readFileSync(path.join(APP_DIR, file), "utf8");
    if (!/^\s*["']use server["']/.test(text)) continue;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    for (const node of sf.statements) {
      const exported = ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      if (!exported) continue;
      if (ts.isFunctionDeclaration(node) && node.name) found.push({ key: `${file}:${node.name.text}`, file, name: node.name.text, source: node.getText(sf) });
      else if (ts.isVariableStatement(node)) {
        for (const d of node.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) {
            found.push({ key: `${file}:${d.name.text}`, file, name: d.name.text, source: d.getText(sf) });
          }
        }
      }
    }
  }
  return found;
}

const asksForUnlock = (source: string): boolean => /\bstepUpError\(/.test(source) || /\bchange\([\s\S]*\bcheck:/.test(source);

/** Do not need a session: they are how one starts. */
const PUBLIC: Record<string, string> = {
  "welcome/actions.ts:setPasswordAction": "sets the password of the account a one-time link is for: the link is the check, and it is spent with the password",
  "actions.ts:login": "the sign-in form: the password (and the throttle) are the check",
  "actions.ts:verifySecondFactor": "the second step of the sign-in: the pending-login cookie and the code are the check",
  "actions.ts:logout": "ends the caller's own session, whoever holds it",
  "setup/actions.ts:completeSetupAction": "first run only: the one-time setup token is the check, and it is spent with the password",
  "setup/actions.ts:finishRecoveryAction": "the setup step of the session that just set the password: it reads the session itself and only closes the recovery step",
};

/**
 * Reviewed: need a session (checked below) but not the unlock. Each says why; add to this list only after asking whether a
 * stolen session could use the action to make a server run something else, reach somewhere else, or hold a secret it should not.
 */
const NO_UNLOCK: Record<string, string> = {
  // day-to-day work: the policy file says deploying, rolling back and running what is configured never need it
  "deployment-actions.ts:deployAction": "deploys a tag, digest or branch of what the project's file declares: day-to-day work (step-up-core.ts header); a production gate is the agent's approval",
  "deployment-actions.ts:deployLatestAction": "deploys the head of the branch the project's file names, exactly what a deploy of that commit does: day-to-day work, the same as deployAction",
  "deployment-actions.ts:rollbackAction": "goes back to a version that already ran: day-to-day work",
  "deployment-actions.ts:promoteAction": "deploys the digest serving in one environment to another: a deployment, day-to-day work",
  "deployment-actions.ts:cancelAction": "stops a deployment that is running: only takes work away",
  "deployment-actions.ts:cancelHandoffAction": "stops a build that was handed to another server before anything reached the server that serves: only takes work away",
  "deployment-actions.ts:retryAction": "runs a failed deployment again, as declared: day-to-day work",
  "deployment-actions.ts:approveAction": "answers the agent's own gate on a deployment of what the file declares: the approval is the guard, the operator is signed in",
  "deployment-actions.ts:rejectAction": "refuses a deployment waiting for approval: only takes work away",
  "preview-actions.ts:putPreviewAction": "creates a preview from a template of the project's file, or deploys into one: what runs is what the file says, a deployment",
  "preview-actions.ts:deletePreviewAction": "takes a preview down: only removes something",
  "postgres-actions.ts:updateDatabaseServerAction": "restarts a managed database server on the latest release of the version it runs, from the same official image and on the same data: a restart, day-to-day work",
  "service-actions.ts:serviceAction": "starts, stops or restarts a service's container: it moves what the file declares between running and stopped",
  "system-actions.ts:cleanUpDiskAction": "removes only build cache and images the agent built that no container uses and no rollback needs, after a confirmation that lists them: what a next build makes again",
  "status-page-actions.ts:deleteStatusPageAction": "takes a public page off: less is shown to fewer people, and nothing on a server changes",
  "auto-backup-actions.ts:backUpDashboardAction": "makes one more copy of the dashboard's database at the server that was chosen with an unlock, encrypted to its key",
  "server-backup-actions.ts:backUpServerAction": "makes one more copy of the server's configuration and secrets, encrypted to the keys its file names, at its configured destinations, and changes nothing else",
  "server-backup-actions.ts:readServerBackupAction": "a dry run: opens a backup with the key the operator pastes and says what it holds; no value of a secret is answered and nothing is written (restoreServerAction, unlock, does it)",
  "server-backup-actions.ts:startRecoveryDrillAction": "restores the backups into throwaway places with the key the operator pastes, compares and drops them; what runs is not touched and no value is answered",
  "server-backup-actions.ts:recoveryDrillAction": "a read: how the drill goes",
  "project-config-actions.ts:projectConfigVersionAction": "reads a stored version of the project's file (the restore that puts it back asks for the unlock)",
  "job-actions.ts:runJobAction": "runs a job as configured; what it does is what its project's file says, and that file's edits are guarded",
  "database-actions.ts:backupDatabaseAction": "makes one more copy of the database at its configured destinations and changes nothing else",
  // asks for the password again instead
  "api-token-actions.ts:createApiTokenAction": "asks for the password again (confirmPassword); a token can deploy, which is day-to-day work",
  "auth-actions.ts:confirmTotpAction": "finishes the setup that startTotpSetupAction began behind the unlock; proves possession of the new secret",
  "auth-actions.ts:disableTotpAction": "asks for the password again (confirmPassword)",
  "auth-actions.ts:regenerateRecoveryCodesAction": "asks for the password again (confirmPassword)",
  "auth-actions.ts:changePasswordAction": "asks for the current password again (confirmPassword)",
  "sso-actions.ts:saveSsoAction": "asks for the password again (confirmPassword)",
  "sso-actions.ts:removeSsoAction": "asks for the password again (confirmPassword)",
  "account-actions.ts:createAccountAction": "asks for the password again (confirmPassword)",
  "account-actions.ts:updateAccountAction": "asks for the password again (confirmPassword)",
  "account-actions.ts:disableAccountAction": "only takes access away",
  "account-actions.ts:enableAccountAction": "asks for the password again (confirmPassword)",
  "account-actions.ts:deleteAccountAction": "only takes access away",
  "account-actions.ts:issueLinkAction": "asks for the password again (confirmPassword)",
  "account-actions.ts:clearFactorsAction": "asks for the password again (confirmPassword)",
  "auth-actions.ts:deletePasskeyAction": "asks for the password again (confirmPassword)",
  "cloudflare-actions.ts:connectCloudflareAction": "asks for the password again (confirmPassword)",
  "cloudflare-actions.ts:disconnectCloudflareAction": "asks for the password again (confirmPassword)",
  "step-up-actions.ts:unlockAction": "is the unlock: the password and the code are checked inside, and failures are throttled",
  // only read, check or plan; nothing is written or reached that the page does not already show
  "auth-actions.ts:pendingTotpSetupAction": "shows the secret of a setup that startTotpSetupAction (unlock) began",
  "step-up-actions.ts:unlockStatusAction": "reads until when this session is unlocked",
  "server-config-actions.ts:validateServerConfigAction": "a dry run: nothing is written",
  "project-config-actions.ts:validateProjectConfigAction": "a dry run: nothing is written",
  "server-config-actions.ts:serverConfigVersionAction": "reads a stored version of the server's file",
  "github-actions.ts:repoBranchesAction": "lists the branches of a repository the GitHub token or App can read",
  "github-connect-actions.ts:refreshInstallationsAction": "asks GitHub again which repositories the App is installed on",
  "new-project-actions.ts:inspectRepoAction": "reads a repository through the GitHub connection; nothing is applied from here",
  "database-actions.ts:verifyKeyAction": "checks a backup key the operator pastes against a backup: no change",
  "database-actions.ts:restoreTestAction": "restores a backup into a scratch database to prove it works: the live data is untouched",
  "database-actions.ts:restoreTestStatusAction": "reads the result of a restore test",
  "relay-actions.ts:connectProgressAction": "reads whether a machine has connected since a time: no code, no secret",
  "relay-actions.ts:relayUpdateProgressAction": "reads which version a server's agent runs and when it last connected, to tell whether an update happened: no code, no secret, starts nothing",
  "connect-machine-actions.ts:connectMachineProgressAction": "reads what the host says about the installation of the agent on this machine, and whether a server connected since a time (connectThisMachineAction, unlock, begins it): no code, no secret, starts nothing",
  "relay-actions.ts:connectAddressAction": "reads whether the dashboard's own address is loopback, to warn before a code is made: no secret, nothing started",
  "commit-actions.ts:recentCommitsAction": "reads the latest commits of the branch a project deploys from, for the deploy dialog: it changes nothing and spends one request of the GitHub quota",
  "dashboard-address-actions.ts:addressProgressAction": "reads the host's status of an address change to follow it (changeAddressAction, unlock, begins it): starts and changes nothing",
  "server-restart-actions.ts:restartProgressAction": "reads where the restart of a server stands, to follow it (planRestartAction, unlock, plans it): starts and changes nothing",
  "server-restart-actions.ts:cancelRestartAction": "calls off a restart that has not begun: the server keeps running as it does, and whoever sees one they did not plan must be able to stop it at once",
  "agent-update-actions.ts:agentUpdateProgressAction": "reads the updater's status and the version a server's agent runs, to follow an update (startAgentUpdateAction, unlock, begins it): starts and changes nothing",
  "proxy-actions.ts:serverHasNoProxyAction": "reads whether a server's agent has a proxy, for the route editor's pointer to the Proxy tab (enableProxyAction, unlock, starts it): starts and changes nothing",
  "server-install-actions.ts:hostFingerprintAction": "reads a public SSH host key; the install that trusts it (installOverSshAction) is guarded",
  "release-actions.ts:checkReleaseAction": "asks GitHub which release is the latest (once a minute at most): a read of a public page, sends and changes nothing",
  "server-uninstall-actions.ts:previewUninstallAction": "a dry run: asks what an uninstall would remove; uninstallAgentAction (unlock) does it",
  // only takes access or work away, or touches the dashboard's own bookkeeping
  "api-token-actions.ts:revokeApiTokenAction": "revokes a token: only takes access away",
  "auth-actions.ts:revokeSessionAction": "ends a session: only takes access away",
  "auth-actions.ts:revokeOtherSessionsAction": "ends the other sessions: only takes access away",
  "github-actions.ts:disconnectGithubAction": "removes the GitHub token: only takes access away",
  "github-actions.ts:removeGithubAppAction": "removes the App, with the webhook secret that came with it: deliveries stop being believed; only takes access away",
  "github-actions.ts:removeWebhookSecretAction": "removes the secret: deliveries signed with it are refused; only takes access away",
  // dashboard-side settings that start nothing by themselves
  "monitoring-actions.ts:saveMonitoringAction": "arranges the charts this account looks at: the dashboard's own bookkeeping",
  "inbox-actions.ts:markAllReadAction": "moves this operator's read cursor in the dashboard's database: nothing on a server or in its configuration changes",
  "inbox-actions.ts:markReadAction": "marks one notification read: the dashboard's own bookkeeping",
  "inbox-actions.ts:dismissAction": "puts a setup suggestion away: the dashboard's own bookkeeping",
  "attention-actions.ts:putAsideAction": "hides an item of Needs attention in the dashboard, audited; the agents' alerts and the pages of the thing itself still say it",
  "attention-actions.ts:putBackAction": "shows an item that was put aside again: the dashboard's own bookkeeping",
  "github-actions.ts:moveGithubHookAction": "points the App's webhook at this dashboard's own configured address (KEELSON_PUBLIC_URL), never one from the request; deliveries are still believed by their signature only",
  "github-actions.ts:connectGithubAction": "the personal token only reads repositories, commits and CI runs; deliveries are believed by the webhook secret and the App",
  "connections-actions.ts:testConnectionAction": "a test message on the chat, address or recipients the connection already holds: nothing is written",
  "connections-actions.ts:startTelegramAction": "asks api.telegram.org who a pasted token is and holds it in memory: nothing is stored (connectTelegramAction asks for the unlock)",
  "connections-actions.ts:telegramChatsAction": "reads who wrote to the bot of a token the same operator pasted: nothing is stored",
  "notifications-actions.ts:setThresholdsAction": "the events and thresholds that raise an alert, not where alerts go: the step-up policy says the events that alert never need it (the channels are guarded in setChannelsAction)",
  "notifications-actions.ts:testNotificationsAction": "writes a test message on channels that are already configured: nothing about what runs or where alerts go changes",
};

const all = actions();

describe("every server action either asks for the unlock or is reviewed", () => {
  it("finds the actions (the scan itself works)", () => {
    expect(all.length).toBeGreaterThan(60);
    expect(all.map((a) => a.key)).toContain("server-config-actions.ts:saveServerConfigAction");
    expect(all.map((a) => a.key)).toContain("new-project-actions.ts:createProjectAction");
  });

  it("asks for the unlock, or is on the reviewed list with a reason", () => {
    const unreviewed = all.filter((a) => !asksForUnlock(a.source) && !(a.key in NO_UNLOCK) && !(a.key in PUBLIC)).map((a) => a.key);
    expect(unreviewed, "ask for the unlock (lib/step-up.ts stepUpError, with a policy function of lib/step-up-core.ts), or add it to NO_UNLOCK with the reason").toEqual([]);
  });

  it("keeps the list honest: no entry for an action that is gone or that asks for the unlock now", () => {
    const byKey = new Map(all.map((a) => [a.key, a]));
    for (const key of [...Object.keys(NO_UNLOCK), ...Object.keys(PUBLIC)]) {
      const action = byKey.get(key);
      expect(action, `${key} is on a list but is not an exported action`).toBeDefined();
      if (key in NO_UNLOCK) expect(asksForUnlock(action!.source), `${key} asks for the unlock: take it off NO_UNLOCK`).toBe(false);
    }
    for (const [key, reason] of [...Object.entries(NO_UNLOCK), ...Object.entries(PUBLIC)]) expect(reason.length, key).toBeGreaterThan(15);
  });

  it("starts from a session: everything not public checks one before doing anything", () => {
    // `change` (lib/config-change.ts) and `prepare` (new-project-actions.ts), `target` (account-actions.ts) check it themselves, first thing.
    const withoutSession = all.filter((a) => !(a.key in PUBLIC) && !/\b(requireSession|currentSession|agentOf|change|prepare|target)\(/.test(a.source)).map((a) => a.key);
    expect(withoutSession).toEqual([]);
  });
});
