// Makes the synthetic exports, reads them back from disk, audits them and
// writes the one-page report. No npm install, no network. Node 22.18 or newer.
//
//   node demos/supplier-data-readiness/run.mjs [--rate 45] [--seed 48] [--out <folder>]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18) || (major === 23 && minor < 6)) {
  console.error(`Needs Node 22.18 or newer. This is ${process.versions.node}.`);
  process.exit(1);
}

const { FILE_KEYS, auditExports, parseCsv, toCsv } = await import("../../app/src/lib/data-audit.ts");
const { renderEvidence, renderReport } = await import("../../app/src/lib/data-audit-report.ts");
const { SYNTHETIC_COMPANY, generateSupplier } = await import("../../app/src/lib/synthetic-supplier.ts");

const FILE_NAMES = {
  parts: "erp_part_master.csv",
  workOrders: "erp_work_orders.csv",
  scrap: "mes_scrap_log.csv",
  downtime: "mes_downtime_log.csv",
};

const { values } = parseArgs({
  options: { rate: { type: "string" }, seed: { type: "string" }, out: { type: "string" } },
});
const number = (name, fallback) => {
  if (values[name] === undefined) return fallback;
  const n = Number(values[name]);
  if (values[name].trim() === "" || !Number.isFinite(n) || n < 0) {
    console.error(`--${name} needs a number, got "${values[name]}".`);
    process.exit(1);
  }
  return n;
};
const rate = number("rate", undefined);
const seed = number("seed", undefined);
const here = dirname(fileURLToPath(import.meta.url));
const out = values.out ? resolve(values.out) : join(here, "sample");

mkdirSync(join(out, "exports"), { recursive: true });
const made = generateSupplier(seed).exports;
for (const key of FILE_KEYS) writeFileSync(join(out, "exports", FILE_NAMES[key]), toCsv(made[key]));

const exports = Object.fromEntries(
  FILE_KEYS.map((key) => [key, parseCsv(readFileSync(join(out, "exports", FILE_NAMES[key]), "utf8"))]),
);
const result = auditExports(exports, rate === undefined ? {} : { laborRatePerHour: rate });
const meta = { company: SYNTHETIC_COMPANY, synthetic: true };
writeFileSync(join(out, "report.html"), renderReport(result, meta));
writeFileSync(join(out, "rows-behind-the-score.html"), renderEvidence(result, meta));

console.log(`${SYNTHETIC_COMPANY} (made-up data): ${result.score}/100, ${result.stage}`);
console.log(`Open ${pathToFileURL(join(out, "report.html")).href}`);
