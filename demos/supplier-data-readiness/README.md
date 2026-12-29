# Supplier data-readiness demo

A plant exports its part master, work orders, scrap log and downtime log.
This checks them, scores them out of 100 and writes **one page a plant
manager can read in 2 minutes**: what's wrong, what to fix first, and
what the cleanup is worth.

**All data is made up.** Sample Stamping Co. does not exist. Don't put
real customer files in this repo.

## Run it

You need Node 22.18 or newer. Nothing to install, no internet needed.

```bash
node demos/supplier-data-readiness/run.mjs
```

Then open `demos/supplier-data-readiness/sample/report.html` in a browser.
It prints on one Letter page. The finished sample is already in that
folder, so you can also just open it.

| File in `sample/` | What it is |
| --- | --- |
| `report.html` | The one page |
| `rows-behind-the-score.html` | Example rows for every problem, for "show me" |
| `exports/*.csv` | The four messy files the audit read |

To use a plant's own labor rate or a different made-up plant, write to
another folder so the sample stays as it is:

```bash
node demos/supplier-data-readiness/run.mjs --rate 60 --seed 7 --out /tmp/demo
```

## What it looks like

![One-page report](screenshots/1-one-page-report.png)

![Rows behind the score](screenshots/2-rows-behind-the-score.png)

![What cleanup is worth, with the assumptions](screenshots/3-worth-and-assumptions.png)

## Assumptions

These are starting points, not research. Change them in
`app/src/lib/data-audit-config.json`.

| Assumption | Value |
| --- | --- |
| Loaded cost of an hour of staff time | $45 |
| Share of bad records someone chases today | 30% to 70% |
| Time to chase one | 1 to 15 minutes, by problem |
| How much of the targeted gap a fix closes | 80% |
| One-time work | 8 h setup, 3 h per matching rule, 6 h per entry-screen change, 5 min per record reviewed |

Unexplained scrap dollars are what the plant can't trace to a cause
today. They are not a savings promise.

How the score works: [`.agents/skills/data-audit/SKILL.md`](../../.agents/skills/data-audit/SKILL.md).
