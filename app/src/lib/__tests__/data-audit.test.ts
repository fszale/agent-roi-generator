import { describe, it, expect } from "vitest";
import {
  AUDIT_CONFIG,
  ISSUE_IDS,
  auditExports,
  canonicalReason,
  isVagueReason,
  jobKey,
  machineKey,
  parseCsv,
  partKey,
  stageForAudit,
  toCsv,
  type SupplierExports,
} from "../data-audit.ts";
import { ISSUE_COPY, renderEvidence, renderReport } from "../data-audit-report.ts";
import { generateSupplier } from "../synthetic-supplier.ts";

/** Two parts, two jobs, one scrap entry, one stop. Nothing wrong with any of it. */
function cleanExports(): SupplierExports {
  const job = {
    part_number: "BRK-1000",
    work_center: "PRESS-01",
    start_date: "2026-09-01",
    end_date: "2026-09-02",
    qty_ordered: "1000",
    qty_good: "990",
    status: "Closed",
  };
  return {
    parts: [
      { part_number: "BRK-1000", unit_cost: "2.00" },
      { part_number: "CLP-1007", unit_cost: "0.50" },
    ],
    workOrders: [
      { wo_number: "WO-1", ...job },
      { wo_number: "WO-2", ...job, part_number: "CLP-1007", work_center: "PRESS-02" },
    ],
    scrap: [
      { date: "2026-09-01", wo_number: "WO-1", part_number: "BRK-1000", qty_scrapped: "10", reason: "Burr" },
    ],
    downtime: [
      { start_time: "2026-09-01 08:00", end_time: "2026-09-01 09:00", work_center: "PRESS-01", reason: "Die change" },
    ],
  };
}

describe("audit against the planted answer key", () => {
  for (const seed of [1, 7, 48, 2026]) {
    it(`finds exactly what was planted, seed ${seed}`, () => {
      const { exports, answerKey } = generateSupplier(seed);
      const found = Object.fromEntries(auditExports(exports).issues.map((i) => [i.id, i.count]));
      expect(found).toEqual(answerKey);
    });
  }

  it("plants every kind of problem the audit knows", () => {
    const { answerKey } = generateSupplier();
    for (const id of ISSUE_IDS) expect(answerKey[id]).toBeGreaterThan(0);
  });

  it("is deterministic", () => {
    expect(generateSupplier(48)).toEqual(generateSupplier(48));
  });

  it("gives the same answer after a trip through CSV", () => {
    const { exports } = generateSupplier();
    const reread = Object.fromEntries(
      Object.entries(exports).map(([k, rows]) => [k, parseCsv(toCsv(rows))]),
    ) as SupplierExports;
    expect(auditExports(reread)).toEqual(auditExports(exports));
  });
});

describe("scores and visibility", () => {
  it("gives clean data 100 and promises no savings", () => {
    const r = auditExports(cleanExports());
    expect(r.score).toBe(100);
    expect(r.stage).toBe("Ready to use");
    expect(r.scrap.today).toBe(1);
    expect(r.downtime.today).toBe(1);
    expect(r.scrap.unexplainedCostPerMonth).toBe(0);
    expect(r.estimate.hoursBackHigh).toBe(0);
    expect(r.estimate.oneTimeHours).toBe(0);
    expect(r.estimate.paybackMonthsFast).toBe(null);
  });

  it("recovers a mistyped part number but not a missing reason", () => {
    const x = cleanExports();
    const base = x.scrap[0];
    x.scrap = [
      { ...base, part_number: "brk 1000" },
      { ...base, reason: "Other" },
    ];
    const r = auditExports(x);
    expect(r.scrap.today).toBe(0);
    expect(r.scrap.afterCleanup).toBe(0.5);
    expect(r.scrap.costPerMonth).toBe(40);
    expect(r.scrap.unexplainedCostPerMonth).toBe(40);
    expect(r.scrap.stillUnexplainedCostPerMonth).toBe(20);
  });

  it("counts a repeated scrap entry once", () => {
    const x = cleanExports();
    x.scrap = [x.scrap[0], { ...x.scrap[0] }];
    const r = auditExports(x);
    expect(r.scrap.costPerMonth).toBe(20);
    expect(r.scrap.doubleCountedPieces).toBe(10);
  });

  it("leaves impossible stops out of the downtime total", () => {
    const x = cleanExports();
    const base = x.downtime[0];
    x.downtime = [base, { ...base, end_time: "2026-09-01 07:00" }, { ...base, end_time: "" }];
    const r = auditExports(x);
    expect(r.downtime.knownHoursPerMonth).toBe(1);
    expect(r.downtime.stopsWithoutDuration).toBe(2);
  });

  it("scales dollars, not hours, with the labor rate", () => {
    const { exports } = generateSupplier();
    const base = auditExports(exports);
    const double = auditExports(exports, { laborRatePerHour: AUDIT_CONFIG.assumptions.laborRatePerHour * 2 });
    expect(double.estimate.hoursBackLow).toBe(base.estimate.hoursBackLow);
    expect(double.estimate.dollarsBackLow).toBe(base.estimate.dollarsBackLow * 2);
  });

  it("moves through the four stages", () => {
    expect([80, 60, 40, 39].map(stageForAudit)).toEqual([
      "Ready to use",
      "Usable with cleanup",
      "Clean up first",
      "Not ready yet",
    ]);
  });

  it("refuses an empty file or a missing column instead of scoring it 100", () => {
    expect(() => auditExports({ ...cleanExports(), scrap: [] })).toThrow("No rows in scrap");
    const x = cleanExports();
    x.downtime = [{ start_time: "2026-09-01 08:00" }];
    expect(() => auditExports(x)).toThrow("missing columns");
  });
});

describe("matching rules", () => {
  it("treats format differences as the same record", () => {
    expect(partKey(" brk 1042 ")).toBe(partKey("BRK-1042"));
    expect(jobKey("24117")).toBe(jobKey("WO-24117"));
    expect(machineKey("Press 3")).toBe(machineKey("PRESS-03"));
  });

  it("knows vague reasons and spelling variants", () => {
    expect(["", "N/A", "other", "See notes"].every(isVagueReason)).toBe(true);
    expect(isVagueReason("Burr")).toBe(false);
    expect(canonicalReason("burrs")).toBe("Burr");
    expect(canonicalReason("Coolant spill")).toBe("Coolant spill");
  });

  it("reads quoted commas, doubled quotes and CRLF", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([{ a: "x, y", b: 'say "hi"' }]);
  });
});

describe("report pages", () => {
  const result = auditExports(generateSupplier().exports);

  it("has copy for every issue", () => {
    expect(Object.keys(ISSUE_COPY).sort()).toEqual([...ISSUE_IDS].sort());
  });

  it("says the data is made up, shows the assumptions and works offline", () => {
    for (const html of [renderReport, renderEvidence].map((f) => f(result, { company: "X", synthetic: true }))) {
      expect(html).toContain("MADE-UP DATA");
      expect(html).not.toContain("<script");
      expect(html).not.toContain("src=");
      expect(html).not.toContain("NaN");
    }
    expect(renderReport(result, { company: "X", synthetic: true })).toContain("Assumptions");
  });

  it("escapes whatever is in the files", () => {
    const x = cleanExports();
    x.scrap[0].reason = "";
    x.scrap[0].entered_by = "<img onerror=1>";
    const r = auditExports(x);
    const html = renderEvidence(r, { company: "A & <b>", synthetic: false });
    expect(html).not.toContain("<img");
    expect(html).toContain("A &amp; &lt;b&gt;");
  });
});
