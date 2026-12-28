export async function register() {
  // The node:sqlite database and the key file exist only in the Node.js runtime.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { announceFirstRun } = await import("@/lib/auth/first-run");
  announceFirstRun();
  // The builds handed to another server (build.on) are carried on from where they were when the process last stopped.
  const { startHandoffWorker } = await import("@/lib/handoff");
  startHandoffWorker();
  // Rotations of a server's credentials that a stop left unfinished.
  const { startRotationWorker } = await import("@/lib/rotation");
  startRotationWorker();
  // A server that stops answering is told about by another one.
  const { startServerWatch } = await import("@/lib/server-watch");
  startServerWatch();
  // The sites, visited from outside their server.
  const { startSiteWatch } = await import("@/lib/site-watch");
  startSiteWatch();
  // Each pull request shows whether its preview is up.
  const { startPreviewStatusWorker } = await import("@/lib/preview-status");
  startPreviewStatusWorker();
  // The copies of this dashboard's own data that a server keeps.
  const { startAutoBackup } = await import("@/lib/auto-backup");
  startAutoBackup();
  const { deploymentWarnings } = await import("@/lib/deployment-warnings-core");
  for (const line of deploymentWarnings(process.env)) console.warn(`Keelson: ${line}`);
}
