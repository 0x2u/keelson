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
  const { deploymentWarnings } = await import("@/lib/deployment-warnings-core");
  for (const line of deploymentWarnings(process.env)) console.warn(`Keelson: ${line}`);
}
