// Turns an AuditResult into two self-contained HTML pages: the one-page report
// and the rows behind it. Strings in, strings out. No network, no scripts.
import {
  AUDIT_CONFIG,
  type AuditDimensionKey,
  type AuditResult,
  type FileKey,
  type IssueId,
  type Visibility,
} from "./data-audit.ts";

const BOOKING_URL =
  "https://crm.solidcage.com/widget/bookings/filip-szalewicz-fractional-cto-calendar-vfs0lblxh";

export type ReportMeta = { company: string; synthetic: boolean };

export const FILE_LABELS: Record<FileKey, string> = {
  parts: "Part master",
  workOrders: "Work orders",
  scrap: "Scrap log",
  downtime: "Downtime log",
};

/** Plain-English copy per issue. `todo` is an instruction, not a suggestion. */
export const ISSUE_COPY: Record<IssueId, { title: string; why: string; todo: string }> = {
  "scrap-vague-reason": {
    title: "Scrap with no reason, or just “Other”",
    why: "You paid for the scrap and learned nothing from it.",
    todo: "Make reason a required pick-list at the press.",
  },
  "stop-vague-reason": {
    title: "Machine stops with no real reason",
    why: "You know the press was down. You don’t know what to fix.",
    todo: "Pick from a short list before restart.",
  },
  "reason-spelling": {
    title: "Same reason spelled different ways",
    why: "“Burr”, “burrs” and “BURRED” show up as three small problems, not one big one.",
    todo: "Map the spellings to one list.",
  },
  "part-format": {
    title: "Part numbers that don’t match the part master",
    why: "Scrap can’t be priced or tied to a customer until someone matches it by hand.",
    todo: "Match automatically, then lock the format.",
  },
  "machine-name": {
    title: "Machine names that don’t match",
    why: "One press looks like two, and both look half as bad.",
    todo: "Map to one machine list.",
  },
  "scrap-unknown-job": {
    title: "Scrap logged to a job that doesn’t exist",
    why: "Usually a typo. The cost lands on no job at all.",
    todo: "Check the number against open jobs at entry.",
  },
  "job-unknown-part": {
    title: "Jobs for parts not in the part master",
    why: "No cost and no material on file, so the job can’t be margin-checked.",
    todo: "Add the part or correct the job.",
  },
  "scrap-no-job": {
    title: "Scrap with no job number",
    why: "You can’t tell which run or die setup made it.",
    todo: "Scan the job traveler when logging scrap.",
  },
  "job-no-good-qty": {
    title: "Closed jobs with no good count",
    why: "No yield for the job, so no warning when yield slips.",
    todo: "Block closing a job without a count.",
  },
  "part-no-cost": {
    title: "Parts with no unit cost",
    why: "Their scrap shows up as free.",
    todo: "Fill in the missing costs once.",
  },
  "stop-no-end": {
    title: "Stops that were never closed out",
    why: "The lost time isn’t counted anywhere.",
    todo: "Prompt for the end time at restart.",
  },
  "job-bad-dates": {
    title: "Jobs that finish before they start",
    why: "Lead times and on-time numbers can’t be trusted.",
    todo: "Correct the dates and reject them at entry.",
  },
  "scrap-bad-qty": {
    title: "Scrap counts that aren’t numbers",
    why: "“12 pcs” and “~12” get dropped from totals.",
    todo: "Accept whole numbers only.",
  },
  "stop-bad-duration": {
    title: "Stops with impossible lengths",
    why: "Negative or day-long stops hide the real downtime total.",
    todo: "Review these stops with the shift lead.",
  },
  "part-duplicate": {
    title: "The same part set up twice",
    why: "Usage, cost and scrap history split across two records.",
    todo: "Merge the duplicates once.",
  },
  "job-duplicate": {
    title: "Jobs exported twice",
    why: "Production looks higher than it was.",
    todo: "Drop the repeats and fix the export.",
  },
  "scrap-duplicate": {
    title: "Scrap entries counted twice",
    why: "Scrap looks worse than it was.",
    todo: "Drop the repeats automatically.",
  },
};

// ---------------------------------------------------------------- formatting

const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
const int = (n: number) => Math.round(n).toLocaleString("en-US");
const pct = (n: number) => `${Math.round(n * 100)}%`;
const dollars = (n: number) => `$${int(Math.round(n / 100) * 100)}`;
const range = (lo: number, hi: number, f: (n: number) => string) =>
  f(lo) === f(hi) ? f(lo) : `${f(lo)} to ${f(hi)}`;
const month = (iso: string) =>
  new Date(`${iso}T00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

const STAGE_LINE: Record<AuditResult["stage"], string> = {
  "Ready to use": "This data can support a first AI project now.",
  "Usable with cleanup": "Good enough to start with. Not good enough to trust yet.",
  "Clean up first": "Fix the basics before spending money on AI.",
  "Not ready yet": "An AI tool on top of this data would guess. Fix the entry screens first.",
};

const STYLE = `
@page { size: letter; margin: 0 }
* { box-sizing: border-box; margin: 0 }
body { font: 13px/1.4 Inter, system-ui, "Segoe UI", sans-serif; color: #0E1320; background: #F4F1EC;
  -webkit-print-color-adjust: exact; print-color-adjust: exact }
.page { width: 816px; margin: 0 auto; background: #F4F1EC }
header { background: #0E1320; color: #F4F1EC; padding: 20px 40px; display: flex; justify-content: space-between; align-items: center; gap: 24px }
h1 { font-size: 21px; line-height: 1.2 }
header p { color: #C9C6BF; margin-top: 3px }
.pill { font: 600 11px/1 "JetBrains Mono", ui-monospace, monospace; color: #0E1320; background: #F4F1EC; border-radius: 99px; padding: 8px 13px; white-space: nowrap }
main { padding: 18px 40px 14px }
h2 { font: 600 11px/1.3 "JetBrains Mono", ui-monospace, monospace; letter-spacing: .06em; text-transform: uppercase; color: #B4460F; margin: 0 0 7px }
section { margin-bottom: 15px }
.card { background: #fff; border: 1px solid #E2DFD8; border-radius: 10px; padding: 14px 16px }
.muted { color: #575D69 }
.mono { font-family: "JetBrains Mono", ui-monospace, monospace; font-variant-numeric: tabular-nums }
footer { background: #0E1320; color: #F4F1EC; padding: 13px 40px; display: flex; justify-content: space-between; align-items: center; gap: 20px }
footer a { color: #FF9A62; font-weight: 600 }
table { border-collapse: collapse; width: 100% }
th { text-align: left; font-weight: 600; font-size: 11px; color: #575D69; padding: 0 10px 5px 0 }
td { border-top: 1px solid #E2DFD8; padding: 6px 10px 6px 0; vertical-align: top }
`;

const page = (title: string, style: string, body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${STYLE}${style}</style>
</head>
<body><div class="page">
${body}
</div></body>
</html>
`;

const header = (title: string, r: AuditResult, meta: ReportMeta) => `<header>
<div><h1>${esc(title)}</h1><p>${esc(meta.company)}${
  r.period ? ` · ${month(r.period.from)} to ${month(r.period.to)}` : ""
} · ${int(Object.values(r.rowCounts).reduce((a, b) => a + b, 0))} records</p></div>
${meta.synthetic ? '<span class="pill">MADE-UP DATA, NOT A REAL PLANT</span>' : ""}
</header>`;

// ---------------------------------------------------------------- one-page report

function visibilityMeter(title: string, v: Visibility, note: string): string {
  const w = (n: number) => `${(n * 100).toFixed(1)}%`;
  return `<div class="card">
<h3>${title}</h3>
<div class="meter" role="img" aria-label="${pct(v.today)} today, ${pct(v.afterCleanup)} after cleanup, about ${pct(
    v.afterRequiredFields,
  )} on new entries">
<i class="next" style="width:${w(v.afterRequiredFields)}"></i><i class="after" style="width:${w(v.afterCleanup)}"></i><i class="today" style="width:${w(v.today)}"></i></div>
<dl><div><dt><b class="key today"></b>Today</dt><dd>${pct(v.today)}</dd></div>
<div><dt><b class="key after"></b>After cleanup</dt><dd>${pct(v.afterCleanup)}</dd></div>
<div><dt><b class="key next"></b>New entries, fields required</dt><dd>~${pct(v.afterRequiredFields)}</dd></div></dl>
<p class="muted">${note}</p>
</div>`;
}

export function renderReport(r: AuditResult, meta: ReportMeta): string {
  const a = r.assumptions;
  const e = r.estimate;
  const top = r.issues.filter((i) => i.count > 0).slice(0, 5);
  const payback =
    e.paybackMonthsFast === null || e.paybackMonthsSlow === null
      ? "Nothing to pay back."
      : `Pays back in ${range(e.paybackMonthsFast, e.paybackMonthsSlow, int)} months on hours alone.`;
  const cause = r.scrap.topCause;
  const dims = Object.entries(AUDIT_CONFIG.dimensions) as [AuditDimensionKey, { label: string }][];

  const body = `${header("Factory data check", r, meta)}
<main>
<section class="top">
<div class="score"><div class="mono big">${r.score}</div><div class="mono">out of 100</div></div>
<div><h3 class="stage">${r.stage}</h3>
<p class="lead">${STAGE_LINE[r.stage]} You can explain <b>${pct(r.scrap.today)}</b> of your scrap and <b>${pct(
    r.downtime.today,
  )}</b> of your machine stops. For the rest, the part, job, machine, time or reason is missing or doesn’t match.</p></div>
</section>

<section><h2>What you can see, and what cleanup adds</h2>
<div class="two">
${visibilityMeter(
  "Scrap you can explain",
  r.scrap,
  `Explained means we know the part, the job and a real reason.${
    cause
      ? ` Biggest known cause once cleaned: <b>${esc(cause.reason.toLowerCase())}, ${dollars(cause.costPerMonth)} a month</b>.`
      : ""
  }`,
)}
${visibilityMeter(
  "Machine stops you can explain",
  r.downtime,
  `Explained means we know the machine, how long, and a real reason. <b>${int(
    r.downtime.stopsWithoutDuration,
  )} stops</b> have no usable length, so logged downtime is too low.`,
)}
</div></section>

<section><h2>Top 5 problems, by the time they cost</h2>
<table class="issues"><thead><tr><th>Problem</th><th class="num">How many</th><th>Do this</th></tr></thead><tbody>
${top
  .map(
    (i) => `<tr><td><b>${ISSUE_COPY[i.id].title}</b></td>
<td class="num"><b class="mono">${int(i.count)}</b> <span class="muted">(${pct(i.rate)})</span></td><td>${ISSUE_COPY[i.id].todo}</td></tr>`,
  )
  .join("\n")}
</tbody></table></section>

<section><h2>What cleanup is worth</h2>
<div class="three">
<div class="card"><div class="stat">${range(e.hoursBackLow, e.hoursBackHigh, int)} hours</div>
<p>back every month from not chasing bad records. That’s ${range(e.dollarsBackLow, e.dollarsBackHigh, dollars)} of time.</p></div>
<div class="card"><div class="stat">${dollars(r.scrap.unexplainedCostPerMonth)}</div>
<p>of scrap a month has no usable cause today, out of ${dollars(r.scrap.costPerMonth)}. Cleanup cuts that to ${dollars(
    r.scrap.stillUnexplainedCostPerMonth,
  )}.</p></div>
<div class="card"><div class="stat">About ${int(e.oneTimeHours)} hours</div>
<p>of one-time work, spread across your team. ${payback}</p></div>
</div>
<p class="callout"><b>The hours are the small prize.</b> The bigger one is knowing where scrap money goes. That’s visibility, not savings.</p>
</section>

<section class="two last">
<div><h2>Score by area</h2>
${dims
  .map(
    ([k, d]) => `<div class="bar"><span>${d.label}</span><span class="track"><i style="width:${r.dimensions[k]}%"></i></span><span class="mono">${r.dimensions[k]}</span></div>`,
  )
  .join("\n")}
</div>
<div><h2>Assumptions. Change them to yours</h2>
<ul>
<li>An hour of staff time costs <b>$${a.laborRatePerHour}</b>, wages plus benefits.</li>
<li>Someone chases <b>${pct(a.chasedShareLow)} to ${pct(a.chasedShareHigh)}</b> of bad records today.</li>
<li>Chasing one takes <b>1 to 15 minutes</b>, by problem.</li>
<li>Each fix closes <b>${pct(a.fixHoldsShare)}</b> of the gap it targets.</li>
<li>Outside help isn’t in the one-time hours.</li>
<li>${r.scrap.unpricedPieces > 0 ? `${int(r.scrap.unpricedPieces)} scrapped pieces have no cost and count as $0.` : "Scrap is priced at unit cost."}</li>
</ul></div>
</section>
</main>
<footer><span>Rule-based check. No AI guessed any of these numbers.</span><a href="${BOOKING_URL}">Book a session with Filip · solidcage.com</a></footer>`;

  return page(`Factory data check: ${meta.company}`, REPORT_STYLE, body);
}

const REPORT_STYLE = `
.page { min-height: 1056px; display: flex; flex-direction: column }
main { flex: 1 }
h3 { font-size: 14px; line-height: 1.3 }
.top { display: flex; gap: 20px; align-items: center }
.score { background: #fff; border: 1px solid #E2DFD8; border-radius: 10px; padding: 9px 20px 10px; text-align: center; font-size: 11px; color: #575D69; white-space: nowrap }
.big { font-size: 50px; font-weight: 700; line-height: 1.05; color: #0E1320 }
.stage { font-size: 20px }
.lead { font-size: 14.5px; margin-top: 3px }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 14px }
.three { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px }
.meter { position: relative; height: 14px; margin: 9px 0 8px; background: #EFEDE8; border-radius: 4px; overflow: hidden }
.meter i { position: absolute; inset: 0 auto 0 0; border-right: 2px solid #fff }
.today { background: #255E94 } .after { background: #7FB0DC } .next { background: #CFE1F1 }
dl { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 7px }
dt { font-size: 11px; color: #575D69 } dd { margin: 0; font-weight: 700; font-size: 17px }
.key { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 5px }
.num { text-align: right; white-space: nowrap; padding-right: 22px }
.issues td:first-child { width: 47% }
.stat { font-size: 20px; font-weight: 700; line-height: 1.2; margin-bottom: 3px }
.callout { margin-top: 9px }
.last { margin-bottom: 0; gap: 28px }
.bar { display: grid; grid-template-columns: 188px 1fr 26px; gap: 8px; align-items: center; margin-bottom: 5px; font-size: 12px }
.bar .mono { text-align: right; font-weight: 600 }
.track { height: 9px; background: #E2DFD8; border-radius: 4px; overflow: hidden }
.track i { display: block; height: 100%; background: #255E94; border-radius: 0 4px 4px 0 }
ul { padding-left: 15px; font-size: 12px } li { margin-bottom: 2px }
`;

// ---------------------------------------------------------------- rows behind the report

export function renderEvidence(r: AuditResult, meta: ReportMeta): string {
  const blocks = r.issues
    .filter((i) => i.count > 0)
    .map((i) => {
      const byFile = new Map<FileKey, typeof i.examples>();
      for (const ex of i.examples) byFile.set(ex.file, [...(byFile.get(ex.file) ?? []), ex]);
      const tables = [...byFile].map(([file, exs]) => {
        const fields = Object.keys(exs[0].row);
        return `<p class="file">${FILE_LABELS[file]}</p><div class="scroll"><table><thead><tr>${fields
          .map((f) => `<th>${esc(f)}</th>`)
          .join("")}</tr></thead><tbody>${exs
          .map(
            (ex) =>
              `<tr>${fields
                .map((f) => {
                  const v = ex.row[f] === "" ? "(blank)" : ex.row[f].replace(/ $/, "␣");
                  return f === ex.field ? `<td><mark>${esc(v)}</mark></td>` : `<td>${esc(v)}</td>`;
                })
                .join("")}</tr>`,
          )
          .join("")}</tbody></table></div>`;
      });
      return `<section class="card"><h3>${ISSUE_COPY[i.id].title}</h3>
<p class="muted">${int(i.count)} of ${int(i.checked)} records checked. ${ISSUE_COPY[i.id].why}</p>${tables.join("")}</section>`;
    });
  return page(
    `The rows behind the score: ${meta.company}`,
    `h3 { font-size: 15px } .file { font-weight: 600; font-size: 11px; margin: 9px 0 4px }
.scroll { overflow-x: auto } table { font: 11.5px/1.35 "JetBrains Mono", ui-monospace, monospace }
td { white-space: nowrap; padding: 5px 12px 5px 0 } th { padding-right: 12px }
mark { background: #FBD9C5; color: #0E1320; padding: 1px 5px; border-radius: 3px; font-weight: 600 }
section { break-inside: avoid }`,
    `${header("The rows behind the score", r, meta)}
<main><p style="margin-bottom:14px">Up to three examples of every problem found. The highlighted cell is the one to fix.</p>
${blocks.join("\n")}</main>`,
  );
}
