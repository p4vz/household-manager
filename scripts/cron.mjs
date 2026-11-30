// Railway cron service entry point. Schedule it hourly ("0 * * * *") with
//   start command: node scripts/cron.mjs simplefin-sync monthly-advisor card-catalog family-hub backup notifications
// It needs APP_URL and CRON_SECRET. The app decides whether each job is due
// this hour: SimpleFIN only at 7 AM / 7 PM, the advisor on the 1st at 8 AM,
// the card catalog refresh at 6 AM, the Drive backup at 3 AM, phone
// notifications between 8 AM and 9 PM.
//
// Every job is called even if an earlier one fails, and a failure is logged
// with the job's name. The script exits 1 if any job failed, which Railway
// reports as a crashed deployment.
import http from "node:http";
import https from "node:https";

/** Longest a single job may take. Node's built-in fetch gives up after 5 minutes. */
const JOB_TIMEOUT_MS = 14 * 60_000;

const jobs = process.argv.slice(2);
if (jobs.length === 0 || !jobs.every((j) => /^[a-z0-9-]+$/.test(j))) {
  console.error("usage: node scripts/cron.mjs <job> [job...]");
  process.exit(2);
}
const { APP_URL, CRON_SECRET } = process.env;
if (!APP_URL || !CRON_SECRET) {
  console.error("APP_URL and CRON_SECRET are required");
  process.exit(2);
}

/** POSTs to the job's endpoint and resolves with its status and body. */
function callJob(job) {
  const url = new URL(`/api/cron/${job}`, APP_URL);
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(url, { method: "POST", headers: { authorization: `Bearer ${CRON_SECRET}`, "content-length": 0 } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      res.on("error", reject);
    });
    req.setTimeout(JOB_TIMEOUT_MS, () => req.destroy(new Error(`no response within ${JOB_TIMEOUT_MS / 60_000} minutes`)));
    req.on("error", reject);
    req.end();
  });
}

let failed = false;
for (const job of jobs) {
  const started = Date.now();
  try {
    const { status, body } = await callJob(job);
    const ok = status >= 200 && status < 300;
    console.log(job, status, `${Math.round((Date.now() - started) / 1000)}s`, body.slice(0, 2000));
    failed ||= !ok;
  } catch (err) {
    console.error(job, "failed:", err instanceof Error ? err.message : String(err));
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
