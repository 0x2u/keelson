// "Revoke all access" without a browser, for a suspected leak: signs every session out, revokes every API token and drops
// the pending sign-ins and unused enrolment codes. It changes the dashboard's database only; rotating the servers'
// credentials is done from the dashboard. Safe while the dashboard runs.
//   node scripts/revoke-access.ts [--yes]
//   docker compose exec dashboard node scripts/revoke-access.ts
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { DatabaseSync } from "node:sqlite";
import { revokeAccess, revokedLines } from "../lib/revoke-core.ts";

const file = path.resolve(process.env.KEELSON_DASHBOARD_DATA_DIR ?? "./data", "dashboard.db");
if (!existsSync(file)) {
  console.error(`There is no dashboard database at ${file}: set KEELSON_DASHBOARD_DATA_DIR to the dashboard's data directory.`);
  process.exit(1);
}

if (!process.argv.includes("--yes")) {
  if (!process.stdin.isTTY) {
    console.error("Run it in a terminal, or pass --yes.");
    process.exit(1);
  }
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await prompt.question("Every session is signed out and every API token stops working. Type revoke to do it: ");
  prompt.close();
  if (answer.trim() !== "revoke") {
    console.error("Nothing was changed.");
    process.exit(1);
  }
}

const db = new DatabaseSync(file);
// The dashboard may be writing at this very moment.
db.exec("PRAGMA busy_timeout = 5000");
for (const line of revokedLines(revokeAccess(db, { keepSessionId: null, origin: "from the command line" }))) console.log(line);
db.close();
