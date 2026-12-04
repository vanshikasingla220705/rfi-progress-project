# Live change guide

The panel will ask for a change during the demo. This guide says where each kind of change goes, with worked examples. Practise two or three of these before the interview.

## Set up for fast changes

Run in development mode so changes reload by themselves:

```bash
# terminal 1 (needs PostgreSQL running locally, or: docker compose up db)
cd server && npm run dev          # API on :4000, restarts on save
# terminal 2
cd web && npm run dev             # open http://localhost:5173, reloads on save
# terminal 3, after the change
cd server && npm test
```

If you only have Docker: make the change, then `docker compose up --build`.

## Map: where does the change go?

| The change is about… | File |
|---|---|
| A rule that can refuse an RFI | `server/src/domain/rules.ts` (pure function) + `evaluateRange()` in `server/src/services/rfiService.ts` |
| Which status can go to which, and who may do it | `server/src/domain/stateMachine.ts` (`TRANSITIONS`) |
| What happens when an action runs | `applyAction()` in `server/src/services/rfiService.ts` (one `case` per action) |
| How km are counted, strip colours, stuck stretches | `server/src/domain/progress.ts` |
| Planned against actual, days behind | `server/src/domain/schedule.ts` |
| A new database column or table | a new file `server/migrations/002_<name>.sql` (applied automatically on start) |
| A number the admin can change (100 m, 48 h, 30 days) | Admin → Rules, no code (`setting` table) |
| Curing hours | Admin → Layer order and curing, no code |
| Screens | `web/src/pages/*.tsx`; the RFI screen is `RfiDetail.tsx`, the strip is `components/StripView.tsx` |
| Colours, spacing | `web/src/styles.css` (tokens at the top) |
| Sample data | `server/src/seed.ts`, then `npm run reset` (or `docker compose exec app node dist/seed.js --reset`) |

---

## Example 1: no code, change a rule value

"Make the minimum RFI length 50 m" or "overdue after 24 hours": sign in as `admin` → Administration → Rules → change → Save rules. It takes effect at once, and the change is in the audit trail.

"WMM must cure 72 hours": Administration → Layer order and curing → set WMM to 72.

## Example 2: a new rule, "an RFI may not be longer than 1 km"

1. **Rule** (`server/src/domain/rules.ts`). Add the code to the `Violation['code']` union, then add:

```ts
export function checkMaxLength(range: Interval, layer: LayerRec, maxM = 1000): Violation[] {
  const len = range.to - range.from;
  if (len <= maxM) return [];
  return [{ code: 'MAX_LENGTH', message: `An RFI may cover at most ${maxM} m (this one is ${len} m)` }];
}
```
   and change the union to `code: 'BAD_RANGE' | … | 'MIN_LENGTH' | 'MAX_LENGTH';`

2. **Use it** (`server/src/services/rfiService.ts`, inside `evaluateRange`, in the returned array):

```ts
    ...checkMaxLength(range, layer),
```

3. **Test** (`server/tests/unit/rules.test.ts`):

```ts
it('refuses an RFI longer than 1 km', () => {
  expect(checkMaxLength({ from: 0, to: 1200 }, WMM)[0].message).toBe('An RFI may cover at most 1000 m (this one is 1200 m)');
  expect(checkMaxLength({ from: 0, to: 1000 }, WMM)).toEqual([]);
});
```

The form's live check and the server both show the new message, because they use the same `evaluateRange`.

Expect some integration tests to fail after this change, with `may cover at most 1000 m (this one is 3000 m)`. Their setup raises a 3 km RFI, which the new rule now refuses. That is the rule working. Say so to the panel, then either split those setup ranges in the tests (for example `approved(1, 'EMB', '9+000', '10+000')` three times) or pass a larger maximum. The sample data generator (`seed.ts`) raises RFIs of 300 to 600 m, so it is not affected. (Tried and verified on this codebase.)

## Example 3: a new status, "contractor can withdraw a Submitted RFI"

1. **Migration** `server/migrations/002_withdrawn.sql`:

```sql
ALTER TABLE rfi DROP CONSTRAINT rfi_status_check;
ALTER TABLE rfi ADD CONSTRAINT rfi_status_check CHECK (status IN
  ('DRAFT','SUBMITTED','SCHEDULED','INSPECTED','APPROVED','REJECTED','PARTLY_APPROVED','WITHDRAWN'));
```
   (The name of the generated check constraint is `rfi_status_check`; confirm with `\d rfi` in psql.)

2. **State machine** (`server/src/domain/stateMachine.ts`): add `'WITHDRAWN'` to `STATUSES`, `'withdraw'` to `ACTIONS`, a label in `STATUS_LABEL` and `ACTION_LABEL`, and:

```ts
  withdraw: { from: 'SUBMITTED', to: 'WITHDRAWN', role: 'CONTRACTOR' },
```
   Update the count in the exhaustive test (`expect(allowed).toBe(8)`).

3. **Action** (`applyAction` in `rfiService.ts`):

```ts
    case 'withdraw': {
      await stamp(`decision_remarks = $6`, [(input.remarks ?? '').trim() || 'Withdrawn by contractor']);
      return r.id;
    }
```
   Withdrawn is not in `OPEN_STATUSES`, so the stretch is free again straight away.

4. **Screen**: in `web/src/format.ts` add `WITHDRAWN: 'Withdrawn'`; in `RfiDetail.tsx`, in the action box:

```tsx
{can('withdraw') && (
  <button className="btn btn-danger" onClick={() => run('withdraw', {}, `${r.number} withdrawn`)}>Withdraw this RFI</button>
)}
```
   Add `.b-WITHDRAWN { color: #555b60; background: #eceeea; }` to `styles.css`.

## Example 4: a new field, "lab test reference on approval"

1. Migration: `ALTER TABLE rfi ADD COLUMN lab_reference TEXT;`
2. `rfiService.ts`: add `labReference: z.string().max(100).optional()` to `ActionBody`; in `case 'approve'` add `lab_reference = $7` to the `stamp(...)` SQL and `input.labReference ?? null` to its parameters; in `rfiDto` add `labReference: r.lab_reference`.
3. `RfiDetail.tsx`: an `<input>` in the Decision form bound to `form.labReference`, sent in `run('approve', { remarks: form.remarks, labReference: form.labReference }, …)`; show it under *Decision* in the details list.

The audit trail records the new column automatically: the trigger compares every column.

## Example 5: let another role do something

"The PM may also reject": a transition has one role today. Change `role: Role` to `roles: Role[]` in `TRANSITIONS`, use `roles: ['ENGINEER', 'PM']` for `reject`, and in `assertTransition` and `availableActions` check `t.roles.includes(role)`. The PM also needs to be allowed to act on the package: `canAct()` and the check in `act()` (in `rfiService.ts`) use `actor.packageIds`, so either assign the PM to packages in Administration → Users, or let `canSeeAllPackages(actor)` pass there.

## Example 6: show another column in the RFI list

`web/src/components/RfiTable.tsx`: add a `<th>` and a `<td>`. The data already has, for example, `r.createdBy`, `r.submittedAt`, `r.inspectedBy`, `r.description` (see `rfiDto` in `rfiService.ts`).

## Example 7: a different overlap or progress rule

* "Count only approvals older than 7 days": `isActive()` in `server/src/domain/progress.ts`.
* "Stuck after 30 days for GSB but 15 for DBM": add a `stuck_days` column to `layer` and use it in `stuckStretches()` instead of the single `days`.

## If something goes wrong in front of the panel

* The server explains every refusal; read the message aloud. It usually says what to fix.
* `npm test` in `server/` shows quickly whether you broke an existing rule.
* Roll back: `git checkout -- .` (or `git stash`).
