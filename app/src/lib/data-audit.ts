// Supplier data audit. Pure and rule-based: no React, no network, no LLM.
// Every weight, threshold and assumption lives in data-audit-config.json.
import config from "./data-audit-config.json" with { type: "json" };

export type Row = Record<string, string>;
export type FileKey = "parts" | "workOrders" | "scrap" | "downtime";
export type SupplierExports = Record<FileKey, Row[]>;

export type AuditDimensionKey = "reasons" | "linked" | "complete" | "valid" | "unique";
export type FixKind = "rule" | "review" | "process";
export type IssueId = keyof typeof config.issues;

export type AuditAssumptions = typeof config.assumptions;
type IssueConfig = {
  dimension: AuditDimensionKey;
  file: FileKey;
  minutes: number;
  fix: FixKind;
  /** Master-data problem: it trips someone every month until it is fixed. */
  standing?: boolean;
};

export const AUDIT_CONFIG = config;
const ISSUES = config.issues as Record<IssueId, IssueConfig>;
export const ISSUE_IDS = Object.keys(ISSUES) as IssueId[];
export const FILE_KEYS: FileKey[] = ["parts", "workOrders", "scrap", "downtime"];

const REQUIRED_COLUMNS: Record<FileKey, string[]> = {
  parts: ["part_number", "unit_cost"],
  workOrders: ["wo_number", "part_number", "work_center", "start_date", "end_date", "qty_good", "status"],
  scrap: ["date", "wo_number", "part_number", "qty_scrapped", "reason"],
  downtime: ["start_time", "end_time", "work_center", "reason"],
};

export type IssueExample = { file: FileKey; field: string; row: Row };
export type IssueResult = {
  id: IssueId;
  dimension: AuditDimensionKey;
  fix: FixKind;
  count: number;
  checked: number;
  rate: number;
  /** Hours a month if somebody chased every one of these records. */
  hoursIfAllChased: number;
  examples: IssueExample[];
};

export type Visibility = {
  /** Share explained with the files exactly as exported. */
  today: number;
  /** Share explained once matching, spelling and double entries are cleaned up. */
  afterCleanup: number;
  /** Forecast for new entries once the missing fields are required. */
  afterRequiredFields: number;
};

export type AuditResult = {
  score: number;
  stage: "Ready to use" | "Usable with cleanup" | "Clean up first" | "Not ready yet";
  dimensions: Record<AuditDimensionKey, number>;
  issues: IssueResult[];
  /** First and last dated record, YYYY-MM-DD. Null when nothing is dated. */
  period: { from: string; to: string } | null;
  months: number;
  rowCounts: Record<FileKey, number>;
  scrap: Visibility & {
    costPerMonth: number;
    unexplainedCostPerMonth: number;
    stillUnexplainedCostPerMonth: number;
    unpricedPieces: number;
    doubleCountedPieces: number;
    topCause: { reason: string; costPerMonth: number } | null;
  };
  downtime: Visibility & { knownHoursPerMonth: number; stopsWithoutDuration: number };
  estimate: {
    hoursBackLow: number;
    hoursBackHigh: number;
    dollarsBackLow: number;
    dollarsBackHigh: number;
    oneTimeHours: number;
    paybackMonthsFast: number | null;
    paybackMonthsSlow: number | null;
  };
  assumptions: AuditAssumptions;
};

// ---------------------------------------------------------------- CSV

/** RFC 4180 style parser: quoted cells, doubled quotes, CRLF. */
export function parseCsv(text: string): Row[] {
  const table: string[][] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  const endRow = () => {
    cells.push(cell);
    cell = "";
    if (cells.length > 1 || cells[0] !== "") table.push(cells);
    cells = [];
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      cells.push(cell);
      cell = "";
    } else if (ch === "\n") endRow();
    else if (ch !== "\r") cell += ch;
  }
  if (cell !== "" || cells.length > 0) endRow();
  const [header, ...body] = table;
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ""])));
}

export function toCsv(rows: Row[]): string {
  if (rows.length === 0) return "";
  const header = Object.keys(rows[0]);
  const quote = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [header, ...rows.map((r) => header.map((h) => r[h] ?? ""))]
    .map((r) => r.map(quote).join(","))
    .join("\n")
    .concat("\n");
}

// ---------------------------------------------------------------- normalizers

const blank = (v: string | undefined) => !v || v.trim() === "";
/** "brk 1042" and "BRK-1042" are the same part. */
export const partKey = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** "24117" and "WO-24117" are the same job. */
export const jobKey = (v: string) => v.replace(/\D/g, "");
/** "Press 3" and "PRESS-03" are the same machine. */
export const machineKey = (v: string) =>
  v.toUpperCase().replace(/[^A-Z]/g, "") + String(Number(v.replace(/\D/g, "") || "0"));

const reasonToken = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "");
const VAGUE = new Set(config.vagueReasons);
const REASONS = new Map<string, string>();
for (const [name, aliases] of Object.entries(config.reasonAliases)) {
  for (const a of aliases) REASONS.set(a, name);
}
export const isVagueReason = (v: string) => VAGUE.has(reasonToken(v));
/** Known spelling variants collapse to one label. Anything else is kept as written. */
export const canonicalReason = (v: string) => REASONS.get(reasonToken(v)) ?? v.trim();

const strictQty = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v) : null);
const looseQty = (v: string) => {
  const m = v.match(/\d+/);
  return m ? Number(m[0]) : null;
};
const parseCost = (v: string) => (/^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);
const parseTime = (v: string): number | null => {
  const t = Date.parse(v.trim().length === 10 ? `${v.trim()}T00:00Z` : `${v.trim().replace(" ", "T")}Z`);
  return Number.isNaN(t) ? null : t;
};

// ---------------------------------------------------------------- audit

type Finding = { checked: number; hits: IssueExample[] };

function splitRepeats(rows: Row[], key: (r: Row) => string): { first: Row[]; repeats: Row[] } {
  const seen = new Set<string>();
  const first: Row[] = [];
  const repeats: Row[] = [];
  for (const r of rows) {
    const k = key(r);
    if (seen.has(k)) repeats.push(r);
    else {
      seen.add(k);
      first.push(r);
    }
  }
  return { first, repeats };
}

function stopHours(r: Row): number | null {
  const start = parseTime(r.start_time);
  const end = parseTime(r.end_time);
  return start === null || end === null ? null : (end - start) / 3_600_000;
}
const plausibleStop = (r: Row) => {
  const h = stopHours(r);
  return h !== null && h > 0 && h <= config.limits.maxStopHours;
};

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const ratio = (a: number, b: number) => (b === 0 ? 0 : a / b);

export function stageForAudit(score: number): AuditResult["stage"] {
  const t = config.stageThresholds;
  if (score >= t.ready) return "Ready to use";
  if (score >= t.usable) return "Usable with cleanup";
  if (score >= t.cleanup) return "Clean up first";
  return "Not ready yet";
}

/** First and last dated record, and the months between them. Never below one month. */
function coverage(x: SupplierExports): { period: AuditResult["period"]; months: number } {
  const times = [
    ...x.scrap.map((r) => parseTime(r.date)),
    ...x.downtime.map((r) => parseTime(r.start_time)),
    ...x.workOrders.map((r) => parseTime(r.start_date)),
  ].filter((t): t is number => t !== null);
  if (times.length === 0) return { period: null, months: 1 };
  const first = times.reduce((a, b) => Math.min(a, b));
  const last = times.reduce((a, b) => Math.max(a, b));
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);
  return {
    period: { from: day(first), to: day(last) },
    months: Math.max(1, ((last - first) / 86_400_000 + 1) / config.limits.daysPerMonth),
  };
}

export function auditExports(
  x: SupplierExports,
  overrides: Partial<AuditAssumptions> = {},
): AuditResult {
  // An empty or half-exported file would otherwise score 100 for having no bad rows.
  for (const file of FILE_KEYS) {
    if (x[file].length === 0) throw new Error(`No rows in ${file}. Export it again.`);
    const missing = REQUIRED_COLUMNS[file].filter((c) => !(c in x[file][0]));
    if (missing.length > 0) throw new Error(`${file} is missing columns: ${missing.join(", ")}`);
  }
  const a: AuditAssumptions = { ...config.assumptions, ...overrides };
  const { period, months } = coverage(x);

  const parts = splitRepeats(x.parts, (r) => partKey(r.part_number));
  const jobs = splitRepeats(x.workOrders, (r) => jobKey(r.wo_number));
  const scrap = splitRepeats(x.scrap, (r) => JSON.stringify(r));

  const partByKey = new Map(parts.first.map((r) => [partKey(r.part_number), r]));
  const jobByKey = new Map(jobs.first.map((r) => [jobKey(r.wo_number), r]));
  const machines = new Map(
    jobs.first
      .filter((r) => !blank(r.work_center))
      .map((r) => [machineKey(r.work_center), r.work_center]),
  );

  const partIsKnown = (v: string) => partByKey.has(partKey(v));
  const partIsExact = (v: string) => partByKey.get(partKey(v))?.part_number === v;
  const jobIsExact = (v: string) => jobByKey.get(jobKey(v))?.wo_number === v;
  const machineIsExact = (v: string) => machines.get(machineKey(v)) === v;

  const find = (file: FileKey, field: string, rows: Row[], bad: (r: Row) => boolean): Finding => ({
    checked: rows.length,
    hits: rows.filter(bad).map((row) => ({ file, field, row })),
  });
  const both = (p: Finding, q: Finding): Finding => ({
    checked: p.checked + q.checked,
    hits: [...p.hits, ...q.hits],
  });
  const repeated = (file: FileKey, field: string, all: Row[], repeats: Row[]): Finding => ({
    checked: all.length,
    hits: repeats.map((row) => ({ file, field, row })),
  });
  const wrongFormat = (r: Row) => partIsKnown(r.part_number) && !partIsExact(r.part_number);
  const spelledOddly = (r: Row) => !isVagueReason(r.reason) && canonicalReason(r.reason) !== r.reason;

  const findings: Record<IssueId, Finding> = {
    "scrap-vague-reason": find("scrap", "reason", scrap.first, (r) => isVagueReason(r.reason)),
    "stop-vague-reason": find("downtime", "reason", x.downtime, (r) => isVagueReason(r.reason)),
    "reason-spelling": both(
      find("scrap", "reason", scrap.first, spelledOddly),
      find("downtime", "reason", x.downtime, spelledOddly),
    ),
    "part-format": both(
      find("scrap", "part_number", scrap.first, wrongFormat),
      find("workOrders", "part_number", jobs.first, wrongFormat),
    ),
    "machine-name": find(
      "downtime",
      "work_center",
      x.downtime,
      (r) => !blank(r.work_center) && !machineIsExact(r.work_center),
    ),
    "scrap-unknown-job": find(
      "scrap",
      "wo_number",
      scrap.first,
      (r) => !blank(r.wo_number) && !jobByKey.has(jobKey(r.wo_number)),
    ),
    "job-unknown-part": find("workOrders", "part_number", jobs.first, (r) => !partIsKnown(r.part_number)),
    "scrap-no-job": find("scrap", "wo_number", scrap.first, (r) => blank(r.wo_number)),
    "job-no-good-qty": find(
      "workOrders",
      "qty_good",
      jobs.first.filter((r) => r.status === "Closed"),
      (r) => blank(r.qty_good),
    ),
    "part-no-cost": find("parts", "unit_cost", parts.first, (r) => parseCost(r.unit_cost) === null),
    "stop-no-end": find("downtime", "end_time", x.downtime, (r) => blank(r.end_time)),
    "job-bad-dates": find("workOrders", "end_date", jobs.first, (r) => {
      const s = parseTime(r.start_date);
      const e = parseTime(r.end_date);
      return s !== null && e !== null && e < s;
    }),
    "scrap-bad-qty": find("scrap", "qty_scrapped", scrap.first, (r) => strictQty(r.qty_scrapped) === null),
    "stop-bad-duration": find(
      "downtime",
      "end_time",
      x.downtime.filter((r) => !blank(r.end_time)),
      (r) => !plausibleStop(r),
    ),
    "part-duplicate": repeated("parts", "part_number", x.parts, parts.repeats),
    "job-duplicate": repeated("workOrders", "wo_number", x.workOrders, jobs.repeats),
    "scrap-duplicate": repeated("scrap", "wo_number", x.scrap, scrap.repeats),
  };

  const issues: IssueResult[] = ISSUE_IDS.map((id) => {
    const { dimension, fix, minutes, standing } = ISSUES[id];
    const { checked, hits } = findings[id];
    const perMonth = standing ? hits.length : hits.length / months;
    return {
      id,
      dimension,
      fix,
      count: hits.length,
      checked,
      rate: ratio(hits.length, checked),
      hoursIfAllChased: (perMonth * minutes) / 60,
      examples: hits.slice(0, 3),
    };
  }).sort((p, q) => q.hoursIfAllChased - p.hoursIfAllChased);

  // Each check starts at 100 and hits 0 once its error rate reaches `zeroAt`.
  const dimensionKeys = Object.keys(config.dimensions) as AuditDimensionKey[];
  const raw = Object.fromEntries(
    dimensionKeys.map((key) => {
      const checks = issues.filter((i) => i.dimension === key);
      const zeroAt = config.dimensions[key].zeroAt;
      return [key, ratio(sum(checks.map((i) => 100 * clamp01(1 - i.rate / zeroAt))), checks.length)];
    }),
  ) as Record<AuditDimensionKey, number>;
  const score = Math.round(
    sum(dimensionKeys.map((k) => raw[k] * config.dimensions[k].weight)) /
      sum(dimensionKeys.map((k) => config.dimensions[k].weight)),
  );
  const dimensions = Object.fromEntries(
    dimensionKeys.map((k) => [k, Math.round(raw[k])]),
  ) as Record<AuditDimensionKey, number>;

  // Scrap is "explained" when we know the part, the job and a real reason.
  let pieces = 0;
  let explainedToday = 0;
  let explainedAfter = 0;
  let cost = 0;
  let costToday = 0;
  let costAfter = 0;
  let unpricedPieces = 0;
  const costByReason = new Map<string, number>();
  for (const r of scrap.first) {
    const qty = looseQty(r.qty_scrapped);
    if (qty === null) continue;
    pieces += qty;
    const unit = parseCost(partByKey.get(partKey(r.part_number))?.unit_cost ?? "");
    if (unit === null) unpricedPieces += qty;
    const dollars = qty * (unit ?? 0);
    cost += dollars;
    const hasReason = !isVagueReason(r.reason);
    if (hasReason && partIsKnown(r.part_number) && jobByKey.has(jobKey(r.wo_number))) {
      explainedAfter += qty;
      costAfter += dollars;
      const reason = canonicalReason(r.reason);
      costByReason.set(reason, (costByReason.get(reason) ?? 0) + dollars);
      if (partIsExact(r.part_number) && jobIsExact(r.wo_number) && strictQty(r.qty_scrapped) !== null) {
        explainedToday += qty;
        costToday += dollars;
      }
    }
  }
  const top = [...costByReason].sort((p, q) => q[1] - p[1])[0];

  // A stop is "explained" when we know the machine, how long, and a real reason.
  const stopOk = x.downtime.filter((r) => plausibleStop(r) && !isVagueReason(r.reason));
  const stopsToday = stopOk.filter((r) => machineIsExact(r.work_center)).length;
  const stopsAfter = stopOk.filter((r) => machines.has(machineKey(r.work_center))).length;

  const forecast = (after: number) => after + (1 - after) * a.fixHoldsShare;
  const scrapAfter = ratio(explainedAfter, pieces);
  const downtimeAfter = ratio(stopsAfter, x.downtime.length);

  const found = issues.filter((i) => i.count > 0);
  const chasable = sum(found.map((i) => i.hoursIfAllChased)) * a.fixHoldsShare;
  const hoursBackLow = chasable * a.chasedShareLow;
  const hoursBackHigh = chasable * a.chasedShareHigh;
  const oneTimeHours =
    found.length === 0
      ? 0
      : a.projectSetupHours +
        sum(
          found.map((i) => {
            if (i.fix === "rule") return a.hoursPerRuleFix;
            if (i.fix === "process") return a.hoursPerProcessFix;
            return (i.count * a.minutesPerReviewedRecord) / 60;
          }),
        );

  return {
    score,
    stage: stageForAudit(score),
    dimensions,
    issues,
    period,
    months,
    rowCounts: {
      parts: x.parts.length,
      workOrders: x.workOrders.length,
      scrap: x.scrap.length,
      downtime: x.downtime.length,
    },
    scrap: {
      today: ratio(explainedToday, pieces),
      afterCleanup: scrapAfter,
      afterRequiredFields: forecast(scrapAfter),
      costPerMonth: cost / months,
      unexplainedCostPerMonth: (cost - costToday) / months,
      stillUnexplainedCostPerMonth: (cost - costAfter) / months,
      unpricedPieces,
      doubleCountedPieces: sum(scrap.repeats.map((r) => looseQty(r.qty_scrapped) ?? 0)),
      topCause: top ? { reason: top[0], costPerMonth: top[1] / months } : null,
    },
    downtime: {
      today: ratio(stopsToday, x.downtime.length),
      afterCleanup: downtimeAfter,
      afterRequiredFields: forecast(downtimeAfter),
      knownHoursPerMonth: sum(x.downtime.filter(plausibleStop).map((r) => stopHours(r) ?? 0)) / months,
      stopsWithoutDuration: x.downtime.filter((r) => !plausibleStop(r)).length,
    },
    estimate: {
      hoursBackLow,
      hoursBackHigh,
      dollarsBackLow: hoursBackLow * a.laborRatePerHour,
      dollarsBackHigh: hoursBackHigh * a.laborRatePerHour,
      oneTimeHours,
      paybackMonthsFast: hoursBackHigh > 0 ? oneTimeHours / hoursBackHigh : null,
      paybackMonthsSlow: hoursBackLow > 0 ? oneTimeHours / hoursBackLow : null,
    },
    assumptions: a,
  };
}
