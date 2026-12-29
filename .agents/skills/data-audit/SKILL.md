---
name: data-audit
description: How the supplier data audit scores ERP/MES exports and estimates what cleanup is worth. Read this before changing app/src/lib/data-audit.ts, data-audit-config.json or the report copy.
---

# Skill: Supplier Data Audit

The audit answers one question for a plant manager: **can you trust
your scrap and downtime data enough to act on it, and what does fixing
it buy you?** It is rule-based. Same files, same answer.

Every number lives in `app/src/lib/data-audit-config.json`. Change the
JSON first.

## The score

17 checks in 5 areas. A check starts at 100 and falls in a straight
line to 0 as its error rate reaches `zeroAt`. An area is the average of
its checks. The score is the weighted average of the areas.

| Area                         | Weight | Score hits 0 when this share is bad |
| ---------------------------- | ------ | ----------------------------------- |
| Reasons you can act on       | 2.5    | 50% |
| Records match across files   | 2.5    | 40% |
| Nothing key left blank       | 2.0    | 30% |
| Numbers and dates make sense | 1.5    | 15% |
| No double entries            | 1.5    | 15% |

Stages: 80+ "Ready to use", 60+ "Usable with cleanup", 40+ "Clean up
first", below that "Not ready yet". Do not lower them to flatter anyone.

## Visibility

- **Scrap is explained** when we know the part, the job and a real
  reason. Measured in pieces. Repeated entries are dropped first.
- **A stop is explained** when we know the machine, a believable length
  and a real reason. Measured in stops, because a stop with no end time
  has no minutes to count.

Three figures, and they are not the same kind of claim:

1. **Today:** counted from the files as exported.
2. **After cleanup:** counted again after matching formats, reading
   loose counts and folding spellings. A blank reason stays blank.
   History can't be invented.
3. **New entries, fields required:** a forecast. It assumes the fix
   closes 80% of what is left.

## Worth

- `hours back = records per month × minutes each × share chased today × 80%`
- The range comes from the share chased (30% to 70%). It is the least
  certain input, so it drives the low and high ends.
- `one-time hours = 8 setup + 3 per matching rule + 6 per entry-screen
  change + 5 minutes per record reviewed by hand`
- Unexplained scrap dollars are **visibility, not savings**. Never call
  them savings. Someone still has to fix the cause.

**None of the assumptions come from a study.** They are starting points
to replace with the plant's own numbers in the first conversation.

## Adding a check

1. Add it to `issues` in the JSON with an area, minutes and a fix type.
2. Add its finder in `auditExports()` and its copy in `ISSUE_COPY`.
3. Plant it in `synthetic-supplier.ts` and count it in the answer key.
   The tests fail unless the audit finds exactly what was planted.
