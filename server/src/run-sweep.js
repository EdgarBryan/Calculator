// Run the cleanup by hand. From server/:
//   node --env-file=.env src/run-sweep.js            dry run: lists what it would delete
//   node --env-file=.env src/run-sweep.js --delete   really deletes
// Prints results only. Never prints a token or secret.

import "dotenv/config";
import { runSweep, summarize } from "./sweep.js";

const dryRun = !process.argv.includes("--delete");

try {
  const report = await runSweep({ dryRun });
  console.log(summarize(report));
  for (const v of report.kept) console.log(`  keep    ${v.title}  (${v.reason})`);
  for (const v of report.planned) console.log(`  ${dryRun ? "remove " : "removed"} ${v.title}  (${v.reason})`);
  for (const v of report.failed) console.log(`  FAILED  ${v.title}: ${v.error}`);
  if (report.failed.length) process.exitCode = 1;
} catch (err) {
  console.error(`FAILED, nothing deleted: ${err.message}`);
  process.exitCode = 1;
}
