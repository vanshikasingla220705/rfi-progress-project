# Demo script (3 to 5 minute screen recording, and the live demo)

Before recording: `docker compose exec app node dist/seed.js --reset` (or `docker compose down -v && docker compose up`) for clean data. Use two browser windows side by side: a normal one and a private one (separate sessions). Zoom the browser to 90% so the strip fits.

| Time | Show | Say (in your own words) |
|---|---|---|
| 0:00 | Sign-in page | "Assignment 4: RFI workflow with layer-wise progress. One command, `docker compose up`, starts it with sample data." |
| 0:15 | Sign in as `pm` → Overview | "Every km here comes only from approved RFIs. Three packages, each layer against the monthly plan." |
| 0:35 | PKG1 → Strip view; select a few blocks | "Chainage across, layers down, built bottom to top. Green approved, blue under inspection, red rejected. Selecting a block lists its RFIs." Point out GSB: approved 10+000–10+500 and 10+700–11+000, red 10+500–10+700, and no WMM. |
| 1:05 | Window 1: `contractor1` → Raise an RFI: WMM 10+000 to 11+000 | "The check runs as I type: refused, *GSB not approved on 10+500 to 10+700*. The server enforces the same rule even if the UI is bypassed." |
| 1:25 | Change *To* to 10+500 → Submit | "Accepted: PKG1/WMM/0001." |
| 1:35 | Window 2: `eng1` → My inspections → the RFI → Schedule → Record inspection → *Approve part* 10+000 to 10+300 | "The engineer approves part. The rest becomes revision R1 for the contractor to correct." |
| 2:05 | PKG1 strip view | "WMM km done: 0.300." |
| 2:15 | Window 1: sign out, sign in as `eng2`. Both windows open the same *Inspected* SG RFI (12+000–12+500). Click Approve in both. | "Two engineers at the same moment: one wins; the other is told who approved it and when, and nothing is applied twice. The database has a lock and a version check, plus constraints that make overlapping approvals impossible." |
| 2:45 | PKG3 → strip: amber hatched WMM/DBM at 4+200 | "Variant B: a lab test failed on GSB, the engineer revoked it, everything above is flagged at risk and progress dropped." |
| 3:05 | PKG2 → strip: realignment marker | "Variant C: at 14+600 the chainage jumps back to 14+450. All maths uses real positions, so lengths stay right." |
| 3:20 | PKG3 → Planned against actual | "Plan dashed, approvals solid; days behind or ahead per layer." |
| 3:35 | PKG1 → Stuck and waiting | "Stretches idle more than 30 days, RFIs waiting more than 48 hours." |
| 3:50 | RFI detail → Audit trail; then the Audit trail page | "Every change: who, what, old, new, when. Written by database triggers, append-only." |
| 4:10 | Terminal: `docker compose --profile test run --rm tests` (or show a finished run) | "113 automated tests: chainage gaps, overlaps, partial approval, the state machine, the four variants, and true concurrent requests." |
| 4:30 | Close | "Assumptions and architecture are in the README." |

## For the live demo

* Have the panel scenario ready on PKG1 with fresh data.
* Keep `docs/LIVE_CHANGE_GUIDE.md` open for the live change.
* If the network or Docker fails, play the recording.
* Useful extra moves if there is time: the *As on date* picker (strip view), *Save as PNG*, *Weekly report (PDF)*, Admin → Test clock → *Forward 3 days*, then show the RFIs that became overdue.
