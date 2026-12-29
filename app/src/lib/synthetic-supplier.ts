// Makes up 13 weeks of ERP/MES exports for a stamping plant that does not exist,
// then breaks them the way real exports break. Same seed, same files.
// Every planted problem is counted in `answerKey`, so tests can check that the
// audit finds exactly what was planted.
import type { IssueId, Row, SupplierExports } from "./data-audit.ts";

export const SYNTHETIC_COMPANY = "Sample Stamping Co.";
export type SyntheticSupplier = { exports: SupplierExports; answerKey: Record<IssueId, number> };

const DAY = 86_400_000;
const START = Date.UTC(2026, 7, 31); // Monday, Aug 31 2026
const DAYS = 91;

/** mulberry32: small, seedable, good enough for fake data. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const date = (t: number) => new Date(t).toISOString().slice(0, 10);
const stamp = (t: number) => new Date(t).toISOString().slice(0, 16).replace("T", " ");

const FAMILIES: [string, string, number, number][] = [
  ["BRK", "Mounting bracket", 1.4, 5.5],
  ["CLP", "Retainer clip", 0.35, 1.2],
  ["HNG", "Hinge plate", 2.8, 8.5],
  ["SHD", "Heat shield", 6.5, 15],
  ["RNF", "Reinforcement", 4, 11],
];
const MACHINES = [
  ...Array.from({ length: 8 }, (_, i) => `PRESS-${String(i + 1).padStart(2, "0")}`),
  "WELD-01",
  "WELD-02",
  "CNC-01",
];
// Repeats are weights: burrs are the biggest scrap cause, die changes the biggest stop.
const SCRAP_REASONS = [
  "Burr", "Burr", "Burr", "Burr", "Split or crack", "Split or crack",
  "Wrong dimension", "Wrong dimension", "Surface scratch", "Misfeed", "Setup piece",
];
const STOP_REASONS = [
  "Die change", "Die change", "Die change", "Waiting on material", "Waiting on material",
  "Misfeed", "Tool wear", "Sensor fault", "No operator", "Hydraulic leak",
];
const ODD_SPELLINGS: Record<string, string[]> = {
  "Burr": ["burrs", "BURR", "burred"],
  "Split or crack": ["split", "CRACK"],
  "Wrong dimension": ["OOS", "out of spec"],
  "Surface scratch": ["scratch", "SCRATCHED"],
  "Misfeed": ["mis-feed", "feed"],
  "Setup piece": ["setup", "SETUP PCS"],
  "Die change": ["die chg", "DC"],
  "Waiting on material": ["no matl", "NO MATERIAL"],
  "Tool wear": ["worn tool", "tool"],
  "Sensor fault": ["sensor", "SNSR"],
  "No operator": ["no op"],
  "Hydraulic leak": ["hyd leak", "hydraulic"],
};
const VAGUE = ["", "", "Other", "OTHER", "misc", "N/A", "see notes"];

export function generateSupplier(seed = 48): SyntheticSupplier {
  const rand = rng(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  /** A random `share` of rows, each picked at most once. */
  const sample = <T,>(rows: T[], share: number): T[] => {
    const pool = [...rows];
    const n = Math.round(rows.length * share);
    return Array.from({ length: n }, () => pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  };

  // ---- clean plant
  const parts: Row[] = [];
  for (let i = 0; i < 64; i++) {
    const [prefix, name, lo, hi] = FAMILIES[i % FAMILIES.length];
    parts.push({
      part_number: `${prefix}-${1000 + i * 7}`,
      description: `${name} ${pick(["LH", "RH", "FR", "RR"])}`,
      material: pick(["HSLA 50", "CRS 1008", "GALV 60G", "SS 409"]),
      unit_cost: (lo + rand() * (hi - lo)).toFixed(2),
    });
  }
  const cleanParts = parts.map((p) => p.part_number);

  const jobs: (Row & { part_number: string })[] = [];
  const jobPart = new Map<string, string>();
  for (let i = 0; i < 420; i++) {
    const start = START + Math.floor((i / 420) * (DAYS - 5)) * DAY;
    const ordered = int(8, 80) * 50;
    const wo = `WO-${24100 + i}`;
    const part = pick(cleanParts);
    jobPart.set(wo, part);
    jobs.push({
      wo_number: wo,
      part_number: part,
      work_center: MACHINES[i % MACHINES.length],
      start_date: date(start),
      end_date: date(start + int(1, 4) * DAY),
      qty_ordered: String(ordered),
      qty_good: String(Math.round(ordered * (0.94 + rand() * 0.055))),
      status: "Closed",
    });
  }

  const scrap: Row[] = [];
  for (let i = 0; i < 640; i++) {
    const job = pick(jobs);
    scrap.push({
      date: job.start_date,
      shift: pick(["1", "2"]),
      wo_number: job.wo_number,
      part_number: jobPart.get(job.wo_number) ?? "",
      qty_scrapped: String(int(2, 45)),
      reason: pick(SCRAP_REASONS),
      entered_by: `OP${int(10, 28)}`,
      entry_no: String(7001 + i),
    });
  }
  scrap.sort((p, q) => p.date.localeCompare(q.date));

  const downtime: Row[] = [];
  for (let i = 0; i < 380; i++) {
    const start = START + int(0, DAYS - 1) * DAY + int(6 * 60, 21 * 60) * 60_000;
    downtime.push({
      start_time: stamp(start),
      end_time: stamp(start + int(6, 150) * 60_000),
      work_center: pick(MACHINES),
      reason: pick(STOP_REASONS),
      entered_by: `OP${int(10, 28)}`,
    });
  }
  downtime.sort((p, q) => p.start_time.localeCompare(q.start_time));

  // ---- break it
  const key = {} as Record<IssueId, number>;
  const plant = (id: IssueId, rows: Row[], change: (r: Row) => void) => {
    rows.forEach(change);
    key[id] = (key[id] ?? 0) + rows.length;
  };
  /** Rows copied later must be clean, or their problem would be counted twice. */
  const touched = new Set<Row>();
  const take = (rows: Row[], share: number) => {
    const chosen = sample(rows.filter((r) => !touched.has(r)), share);
    chosen.forEach((r) => touched.add(r));
    return chosen;
  };
  const oddPart = (v: string) =>
    pick([v.toLowerCase(), v.replace("-", ""), v.replace("-", " "), `${v} `]);
  const vague = (r: Row) => void (r.reason = pick(VAGUE));
  const oddSpelling = (r: Row) => void (r.reason = pick(ODD_SPELLINGS[r.reason]));

  // Set copies aside while every row is still clean.
  const jobCopies = take(jobs, 0.03).map((r) => ({ ...r }));
  const scrapCopies = take(scrap, 0.04).map((r) => ({ ...r }));
  const partCopies = take(parts, 0.08).map((r) => ({
    ...r,
    part_number: r.part_number.replace("-", " "),
    description: r.description.toUpperCase(),
  }));

  plant("part-no-cost", take(parts, 0.09), (r) => void (r.unit_cost = ""));

  const cleanJobs = jobs.filter((r) => !touched.has(r));
  plant("part-format", take(cleanJobs, 0.12), (r) => void (r.part_number = oddPart(r.part_number)));
  plant("job-unknown-part", take(cleanJobs, 0.03), (r) => {
    r.part_number = `TMP-${int(100, 999)}`;
  });
  plant("job-no-good-qty", sample(cleanJobs, 0.07), (r) => void (r.qty_good = ""));
  plant("job-bad-dates", sample(cleanJobs, 0.04), (r) => {
    r.end_date = date(Date.parse(`${r.start_date}T00:00Z`) - int(1, 9) * DAY);
  });

  const cleanScrap = scrap.filter((r) => !touched.has(r));
  plant("part-format", sample(cleanScrap, 0.24), (r) => void (r.part_number = oddPart(r.part_number)));
  const jobProblems = sample(cleanScrap, 0.16);
  const noJob = Math.round(jobProblems.length * 0.7);
  plant("scrap-no-job", jobProblems.slice(0, noJob), (r) => void (r.wo_number = ""));
  plant("scrap-unknown-job", jobProblems.slice(noJob), (r) => void (r.wo_number = `WO-${int(42000, 42999)}`));
  plant("scrap-bad-qty", sample(cleanScrap, 0.05), (r) => {
    r.qty_scrapped = pick([`${r.qty_scrapped} pcs`, `~${r.qty_scrapped}`]);
  });
  const reasonProblems = sample(cleanScrap, 0.52);
  const vagueScrap = Math.round(reasonProblems.length * 0.55);
  plant("scrap-vague-reason", reasonProblems.slice(0, vagueScrap), vague);
  plant("reason-spelling", reasonProblems.slice(vagueScrap), oddSpelling);

  plant("machine-name", sample(downtime, 0.18), (r) => {
    const [area, n] = r.work_center.split("-");
    r.work_center = pick([`${area[0]}${area.slice(1).toLowerCase()} ${Number(n)}`, `${area}${n}`]);
  });
  const timeProblems = sample(downtime, 0.17);
  const noEnd = Math.round(timeProblems.length * 0.6);
  plant("stop-no-end", timeProblems.slice(0, noEnd), (r) => void (r.end_time = ""));
  plant("stop-bad-duration", timeProblems.slice(noEnd), (r) => {
    const start = Date.parse(`${r.start_time.replace(" ", "T")}Z`);
    r.end_time = stamp(start + pick([-35, -90, 26 * 60, 49 * 60]) * 60_000);
  });
  const stopReasons = sample(downtime, 0.5);
  const vagueStops = Math.round(stopReasons.length * 0.6);
  plant("stop-vague-reason", stopReasons.slice(0, vagueStops), vague);
  plant("reason-spelling", stopReasons.slice(vagueStops), oddSpelling);

  const insertAfterOriginal = (rows: Row[], copies: Row[], same: (a: Row, b: Row) => boolean) => {
    for (const c of copies) rows.splice(rows.findIndex((r) => same(r, c)) + 1, 0, c);
  };
  insertAfterOriginal(jobs, jobCopies, (r, c) => r.wo_number === c.wo_number);
  insertAfterOriginal(scrap, scrapCopies, (r, c) => r.entry_no === c.entry_no);
  parts.push(...partCopies);
  key["job-duplicate"] = jobCopies.length;
  key["scrap-duplicate"] = scrapCopies.length;
  key["part-duplicate"] = partCopies.length;

  return { exports: { parts, workOrders: jobs, scrap, downtime }, answerKey: key };
}
