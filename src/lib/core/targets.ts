// Shared cost-control targets and store config — the single source of truth for
// every surface (ops-week report, daily recap parity, the owner budget view).
// Changing a number here changes it everywhere, by construction.

export const LABOR_TARGET = 0.22   // labor % of sales (matches daily recap)
export const LABOR_AMBER = 0.03    // amber band = target .. target+3pts

// Recipe-COGS: default/fallback, plus the derived "beat-your-run-rate" target.
export const COGS_TARGET = 0.25
export const COGS_IMPROVEMENT = 0.005  // 0.5-pt stretch below the trailing run-rate
export const COGS_FLOOR = 0.20
export const COGS_CAP = 0.28

export const DEFAULT_RATE = 13.50  // rate fallback when an employee has no history
export const HIST_WEEKS = 4        // trailing weeks for the same-weekday forecast

// Labor hygiene: roles that are $0-pay placeholders, excluded from hours/cost.
export const LABOR_EXCLUDE_ROLES = ['NON_EMP', 'Support'] as const

export const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

export const STORES = [
  { key: 'pines', name: 'Pines', num: '1392', wm: 'pines' },
  { key: 'miramar', name: 'Miramar', num: '1892', wm: 'miramar' },
  { key: 'margate', name: 'Margate', num: '2384', wm: 'margate' },
] as const

// PFG delivery cadence by store (JS getUTCDay: Tue=2, Fri=5). Pines/Miramar
// deliver Tue+Fri, Margate Tue — same source of truth as the order guide.
export const DELIVERY_DOWS: Record<string, number[]> = { Pines: [2, 5], Miramar: [2, 5], Margate: [2] }

// ── Constants relocated here, values unchanged ───────────────────────────────
// Each of these was a literal in the file that used it, which is how the Overview
// came to grade labor at 25% while Weekly Ops used 22%. Moving them changes no
// number; it gives each one a single address so the next surface reads it rather
// than restating it. `npm run check` fails if a new one appears outside this file.

/** Prime cost ceiling, LOADED (recipe COGS + labor incl. tips and burden).
 *  Was a local literal in app/api/budget/route.ts. NOT COGS_TARGET + LABOR_TARGET,
 *  which is the unloaded 0.47 — the two are different bases and both are shown. */
export const PRIME_TARGET = 0.52

/** Jolt evidence-photo pass rate below which the card reads red.
 *  Was a literal in components/JoltQualityCard.tsx. */
export const JOLT_QUALITY_TARGET = 0.85

/** Checklist completion target: share of scheduled checklists done (Ops Execution since
 *  Oct 2026, Jolt before). Was a literal in components/SopCard.tsx.
 *  Deliberately a separate constant from JOLT_QUALITY_TARGET despite sharing a
 *  value today — completing a checklist and photographing it well are different
 *  things, and tying them together would make one move when the other is tuned. */
export const SOP_COMPLETE_TARGET = 0.85

/** The day each store started running its checklists in Ops Execution (its first opening
 *  checklist there). Ops Execution scheduled every list for every store from 2026-07-17,
 *  while the stores were still on Jolt, so earlier days would read as all missed. Counting
 *  starts here; Sam confirmed the switch on 2026-10-22. Margate's lone Oct 6 test is ignored. */
export const CHECKLIST_SINCE: Record<string, string> = { Pines: '2026-10-12', Miramar: '2026-10-19', Margate: '2026-10-21' }

/** Inventory watchlist thresholds. Were literals in lib/inventoryWatchlistUtils.ts. */
export const FAST_MOVER_DAYS = 30
export const VARIANCE_FLAG_PCT = 0.15

/**
 * Salaried manager cost per store, per WEEK, BEFORE burden.
 *
 * ⚠️ This disagrees with cash-forecast/forecast.py, which carries
 * DAN_PER_ENTITY = {Miramar: 1386, Pines: 1386, Margate: 0} per BIWEEKLY period —
 * $693/week against the $625 here. Both are pre-burden (Budget applies `empBurden`
 * separately, forecast.py multiplies by PAY_BURDEN afterwards), so the bases match
 * and the $68/week/store gap is real: ~$7,072/yr across the two salaried entities.
 *
 * The value here is UNCHANGED pending a decision. Budget's comment says 625 makes
 * "Brink hourly + this salary + 0.85×tips tie to actual Staff Wages within ~1%";
 * forecast.py's 1386 is described as validated against the 7/31 ADP register. One of
 * those calibrations is stale. Do not resolve it by editing this line alone — the two
 * repos must move together or the Budget and Cash Flow tabs will disagree.
 * (The 7/31 payroll preview split his $1,386 per store per check into $1,250 salary +
 * $136 reimbursement, which is the whole gap: this figure is the salary alone.)
 */
export const MGR_WEEKLY: Record<string, number> = { Miramar: 625, Pines: 625, Margate: 0 }

/**
 * When that salary stops. Dan Madaffari was let go Mon 2026-10-12 and is off payroll; his
 * final check (Fri Oct 23, for the Oct 5–18 period) carries 4 days, taken here as four
 * workdays of the week of Oct 5. Budget counts MGR_WEEKLY in full for weeks before
 * MGR_LAST_WEEK, MGR_LAST_WEEK_SHARE of it that week, and nothing from the next week on.
 * cash-forecast/forecast.py makes the same cut on his last payday (DAN_LAST_PAYDAY).
 */
export const MGR_LAST_WEEK = '2026-10-05'
export const MGR_LAST_WEEK_SHARE = 4 / 5

/**
 * Card processing (PAR Payment Services — "PARPAY" on the bank feed), as a share of
 * all-channel Brink NET sales, per store. MEASURED, not a target: the monthly PARPAY
 * debit over net sales, Mar–Aug 2026 (QuickBooks "PARPAY Withdrawals", matched to the
 * bank): Margate $1,095 / $35,737 = 3.06% · Miramar $2,258 / $66,757 = 3.38% ·
 * Pines $2,020 / $60,943 = 3.31%.
 *
 * Replaces the Budget tab's flat 1.8% estimate, which was ALSO stacked on top of the fixed
 * "Card Processing Fees" bills — card processing was counted twice. Those bills stay in
 * sk_bills because the cash forecast uses them to date the monthly debit; the Budget tab
 * skips them and accrues this rate on each week's sales instead, since the cost moves with
 * card volume. The 1.8% under-stated it: it covered the processor's fee line only, while the
 * PARPAY debit is what actually leaves the account.
 */
export const CARD_PROCESSING_RATE: Record<string, number> = { Margate: 0.0306, Miramar: 0.0338, Pines: 0.0331 }
/** Fallback for a store not yet in CARD_PROCESSING_RATE — the three-store average. */
export const CARD_PROCESSING_DEFAULT = 0.0325

/**
 * Staffing adequacy — forecast orders ÷ staff on duty. HIGH IS BAD.
 *
 * Canon is daily-recap/recap.py `_uplh_style`, which these bands reproduce exactly.
 * The daily recap is the reference for insight methodology, so any surface showing
 * this metric must use these bands.
 *
 * ⚠️ NAME COLLISION: components/Heatmap.tsx also says "UPLH" but means something
 * else — units per labor hour, with per-store targets back-solved from wage cost
 * (STORE_UPH below). The ranges overlap, so a reader seeing "UPLH 7" gets "near
 * optimal" from the heatmap and "tight, red" from the recap. Same word, opposite
 * verdicts. Renaming one is a decision, not a refactor.
 *
 * PARTLY SETTLED 2026-08-18. Sam, asked which the Labor & crew screen should show:
 * "i want ubits not orders". So that screen plots UNITS per labor hour (STORE_UPH)
 * and its demand grid is in units too, which keeps supply and demand in one
 * currency on one screen. The kit had specified orders per person on duty there.
 *
 * These bands are therefore the DAILY RECAP's metric only — orders ÷ staff on duty.
 * Still worth renaming one of the two; the ambiguity is narrower now, not gone.
 */
export const STAFFING_BANDS = [
  { under: 3, word: 'overstaffed' },
  { max: 6, word: 'on target' },
  { max: 7.5, word: 'tight' },
  { word: 'understaffed' },
] as const

/** Units per labor hour, per store — the OTHER "UPLH". Back-solved from each store's
 *  June wage cost and average revenue per unit against the 22% labor target.
 *  Was a literal in components/Heatmap.tsx. See the collision note above. */
export const STORE_UPH: Record<string, number> = { pines: 7.5, miramar: 8.4, margate: 8.2 }

/**
 * The shortest NetChef period that can carry a meaningful ACTUAL cost of goods.
 *
 * Actual COGS is (beginning + received − physical) × price. Over a full cycle the
 * received stock is also largely used, so it cancels. Over a 2-day window it does
 * not: one delivery lands inside the window and nothing has consumed it yet, so
 * actual comes out enormous against two days of sales.
 *
 * That is not hypothetical. On 2026-08-17 the only count period inside the week was
 * Aug 11–12 — two days — and the Overview reported actual COGS of 182.1% (Margate
 * 256.8%) beside a perfectly sane 26.0% theoretical. Theoretical survives a short
 * window because recipe usage scales with sales; actual does not, because receipts
 * are lumpy.
 *
 * A real inventory cycle is a week. 5 is the floor rather than 7 so a count taken a
 * day early or late still counts, while 1- and 2-day partials are refused. Below
 * this, actual COGS is reported as unavailable — never as a number.
 *
 * SHRINK depends on the same floor for the same reason. Since 2026-08-03 the API
 * loader also writes the NIGHTLY hot-list count into netchef_usage_api as a one-day
 * period, and /inventory/shrink was picking its period by taking the newest row —
 * so "week ending Aug 17" was Aug 17 alone, and it reported a +1006% net gap with
 * $11,964 of overage. Any surface measuring usage or variance across a period must
 * filter on this, not merely sort by date.
 */
export const INVENTORY_PERIOD_MIN_DAYS = 5

/**
 * How far one store's unit cost may sit from the same product's other readings (the
 * other stores, and its own a few weeks back) before it is treated as a CrunchTime
 * entry error rather than a price.
 *
 * On 2026-10-13 Miramar's inventory price for fresh strawberries went from $2.82 to
 * $634.88/LB, fresh blueberries $6.02 to $642.88/LB and hard-boiled eggs $0.38 to $19.00
 * each, while PFG and Walmart charged their usual prices. Because COGS values every
 * period at the last known price, Miramar's theoretical food cost read 133.7% and its
 * already-closed September weeks re-valued to ~120%; CrunchTime's own recipe costs did
 * the same from Oct 12 (bowls at $98 against $3.60 at the other two stores).
 *
 * The three stores buy the same products from the same vendors, so honest differences
 * are small: across every product carried by more than one store, the widest is 5.6×
 * (red pepper flakes), and the same recipe costs within ~10% store to store. 8× sits
 * clear of both, and catches the Oct 13 prices (49-225×) plus a Feb 5-8 Protein Box at
 * $56.53 against $3.95.
 *
 * A cost is refused when it is more than this from MOST of its independent readings:
 * each other store's figure, plus the store's own from COST_HISTORY_DAYS earlier. The
 * other stores are what make a genuine price move safe (every store sees it), and the
 * own-history reading settles items only two stores carry, where one other store
 * cannot say which of the pair is wrong. See core/cogs PRICE_CTE / recipeCostCtes.
 */
export const COST_OUTLIER_X = 8
export const COST_HISTORY_DAYS = 28

/**
 * WHAT COUNTS AS A "HOT" ITEM.
 *
 * There is no hot_item flag in the database. sk-inventory's spec describes the hot
 * list as "~15–25 highest-impact ingredient SKUs (protein powders, acai base,
 * strawberry, banana, top frozen fruit)", but nothing ever wrote that list down, and
 * NetChef's own `min_par` is 0 on all 488 store-items — never configured — so par
 * levels cannot define it either.
 *
 * So hot is DERIVED from what the store actually burns through: rank the items on the
 * nightly count template by weekly consumption value (forecast weekly usage × unit
 * cost) and take those making up the top share of it. That is self-maintaining — an
 * item becomes hot because it started moving, not because someone remembered to tag
 * it — and it lands close to the spec's number in practice.
 *
 * 0.70 is set by measurement, not by picking a round number. Through the live engine on
 * 2026-08-21 it yields 18 hot items at Margate, 15 at Pines and 12 at Miramar — around
 * the spec's 15–25 and short enough to read at a glance. The usual 0.80 Pareto point was
 * tried first and runs about half again as long, which stops being "the things that
 * matter".
 *
 * The candidate pool is smaller than the raw nightly-count list, because core/onHand's
 * `nightlyTracked` demands a real count history rather than merely appearing on a recent
 * template — which is why the per-store counts here sit below what a plain 14-day SQL
 * sweep of one-day periods suggests. Measure through the engine, not against the table,
 * or the number will look larger than what ships.
 */
export const HOT_ITEM_VALUE_SHARE = 0.70

/**
 * The categories a hot item can come from — NetChef's own `sub_category_name` values.
 * The test is "does running out stop us serving", not "is it an ingredient".
 *
 * 'Retail Goods' (bottled drinks, merchandise) and 'Operational Supplies' are excluded:
 * running out of a retail bottle costs an upsell, running out of acai base stops the
 * line. Excluded items are not dropped from the screen, they just sit below the hot
 * block.
 *
 * PACKAGING IS DELIBERATELY IN. Cups, lids and straws carry micro-category 'Smoothie
 * Packaging' inside 'Smoothie Goods', so they rank as hot — and they should: on
 * 2026-08-21 both Pines and Margate were at zero 32OZ cups, which stops service just as
 * hard as running out of fruit. Anyone tempted to filter packaging out by micro-category
 * should note it was checked and kept.
 */
export const HOT_ITEM_CATEGORIES = ['Smoothie Goods', 'Smoothie Bowls', 'Food'] as const

/* ── Overview-only targets ────────────────────────────────────────────────── */
/**
 * These grade only the Overview dashboard and have no counterpart on another
 * surface — but they are still business rules, and they were literals inside
 * lib/config.ts, which is outside this file. Values unchanged; only their address
 * moved, so config.ts now re-exports rather than restates them.
 */
export const EE_TARGET = 0.60
export const VOID_PCT_TARGET = 0.02
export const DISCOUNT_PCT_TARGET = 0.08
export const SALES_GROWTH_YOY_TARGET = 0.10
/** Guest satisfaction (SMG). 90% OSAT is the confirmed target. */
export const OSAT_TARGET = 0.90
export const SURVEYS_PER_STORE_MONTH = 22

/* ── Bill ↔ transaction matching ──────────────────────────────────────────── */
/**
 * How far a bank transaction's amount may sit from what a bill occurrence expects
 * before the pairing is refused.
 *
 * Was a literal `MATCH_TOLERANCE = 0.25` in BOTH bills/reconcile.ts and
 * bills/suggestMatch.ts, the second carrying the comment "matches reconcile.ts's own
 * tolerance" — two copies of one rule, kept in step by hand. Value unchanged.
 *
 * 0.25 is wide on purpose: PFG food cost genuinely swings (an occurrence expecting
 * $2,600 settled by a real $2,017 payment is a legitimate 22% miss), and payroll
 * varies by period. Tightening it starts rejecting true matches.
 */
export const BILL_MATCH_TOLERANCE = 0.25

/**
 * How far BEFORE its due date a transaction may sit and still be this occurrence's
 * payment. Deliberately tiny, and the asymmetry is the whole point.
 *
 * Sam, 2026-08-19: "there should definitely not be anything several days before the
 * date… Things that are auto payments should assume it's on or near the date."
 * The payment history agrees — signed offsets across 150 vendor-confirmed payments:
 * weekly auto median 0 / p90 +1, biweekly auto median 0 / p90 +1, monthly auto
 * median 0 / p90 +1. Money does not leave early.
 *
 * Every large negative offset in that history is ≈ exactly one full cadence (−7 on a
 * weekly bill, −30 on a monthly, −86 on a quarterly). Those are not early payments,
 * they are MISSED OCCURRENCES — Margate skips a PFG order, the occurrence is still
 * generated, and the next real payment gets attributed to it looking one cycle early.
 * Refusing to match them is correct: no suggestion beats a wrong one.
 */
export const BILL_MATCH_EARLY_DAYS = 2

/**
 * How far AFTER due a payment may land, by payment type. Late is normal — a manual
 * bill genuinely gets paid late, and an auto draft can slip a few days.
 *
 * Measured late tails: auto reaches +8, manual reaches +14. Auto is held tighter
 * because an auto-drafted bill that is 10 days late is more likely a mislabelled
 * payment type than a late draft — Sam: "there may be exceptions if auto payment is
 * mislabeled" — and 10 days leaves room for exactly that without letting an auto
 * bill reach halfway to its next occurrence.
 *
 * The caller additionally caps these by the bill's own cadence, so no window can
 * ever stretch far enough to claim the next occurrence's payment.
 */
export const BILL_MATCH_LATE_DAYS_AUTO = 10
export const BILL_MATCH_LATE_DAYS_MANUAL = 15

/* ── Crew exception thresholds (Labor & crew) ─────────────────────────────── */
/**
 * Drawer variance a till may be off before it is worth asking about.
 *
 * Already in use — it was `Math.abs(c.ownPerTill) > 5` inside the employees page.
 * Moved here because a threshold inside a component is invisible to anyone reading
 * this file to ask what the app grades against. Value unchanged.
 */
export const DRAWER_VARIANCE_LIMIT = 5

/**
 * Void rate a person may run before it is flagged, in absolute terms.
 * Also already in use — `<Rate limit={0.02}>` on the same page. Value unchanged.
 */
export const VOID_LIMIT_PCT = 0.02

/**
 * How far past the REST-OF-SHIFT void rate a person's own rate must sit to be worth
 * raising. The kit's Labor & crew names this rule in its own subtitle: "void rates
 * past double the shift baseline".
 *
 * NEW — the app displayed both figures side by side but never compared them. It is
 * here rather than in a component so it is visible and arguable. It matters because
 * an absolute 2% limit flags a whole busy store on a bad night, while "double the
 * people working the same shift" isolates the one person, which is the only version
 * of this a manager can act on.
 */
export const VOID_VS_SHIFT_MULTIPLE = 2

/* ── Intraday: the Now screen and its send-home calls ──────────────────────────────
 * Brink is pulled every 30 minutes in open hours (brink-intraday job), so the Now screen
 * can judge staffing while the day is still running. Sam, 2026-10-01: staffing is judged
 * in UNITS made, not orders ("not all orders are created equal"), the number of people a
 * half-hour needs comes from the unit threshold (no fixed minimum of two), and truck days
 * need an extra pair of hands through receiving. */

/** Made units one person can comfortably turn out in a half-hour. Sam chose 6 from the
 *  September backtest: 5 → ~$1,320/mo of calls with no overloaded crew, 6 → ~$2,250 and
 *  one (an unforecastable surge), 7 → ~$3,240 and seven. For scale, August–September:
 *  one person alone routinely handled up to 8 (P90), two people 13 between them.
 *  A bowl counts as one unit, like a smoothie (Sam, 2026-10-01). */
export const UNITS_PER_PERSON_HALF_HOUR = 6

/** Truck-day receiving windows, ET, on the DELIVERY_DOWS days. One extra person is kept on
 *  the floor through them. Pines and Miramar are read off when each store already brings in
 *  an extra person on truck days (Aug–Sep) — confirmed "about right" by Sam, 2026-10-01.
 *  ⚠️ Margate is an ESTIMATE: it shows no extra person on truck days, but it is an early
 *  stop on its Tuesday PFG route (stop 2–4 of the day), as Pines is (stop 3–5, ~8 AM);
 *  Miramar is a late stop (7–12), which matches its midday window. */
export const TRUCK_WINDOWS: Record<string, [string, string]> = {
  Pines: ['08:00', '10:00'], Miramar: ['11:30', '14:30'], Margate: ['08:00', '10:00'],
}

/** A send-home call needs at least this many hours of the shift left to be worth making. */
export const SEND_HOME_MIN_HOURS = 1

/** The staffing forecast uses a BUSY version of the weekday, not the average: the
 *  Nth-busiest of the last HIST_WEEKS same weekdays for each half-hour (2 = second-busiest
 *  of four). Sending someone home on an average forecast is wrong half the time. */
export const BUSY_RANK = 2

/** Today's pace (units so far ÷ usual by now) scales the forecast, clamped so one odd
 *  half-hour cannot swing the rest of the day. */
export const PACE_CLAMP: readonly [number, number] = [0.7, 1.5]

/** Late = no clock-in this many minutes after the scheduled start (alerts spec, 2026-09-30). */
export const LATE_MINUTES = 15

/** Brink refresh windows, ET, by JS getDay (0 = Sun). MIRRORS run_intraday.py WINDOWS in
 *  brink-extractor — change both together. Outside them nothing new lands. */
export const REFRESH_WINDOWS: Record<number, [string, string]> = {
  0: ['08:30', '21:00'], 1: ['06:30', '22:00'], 2: ['06:30', '22:00'], 3: ['06:30', '22:00'],
  4: ['06:30', '22:00'], 5: ['06:30', '22:00'], 6: ['08:30', '22:00'],
}

/** Inside a refresh window, data older than this is stale: calls pause rather than act on it. */
export const INTRADAY_STALE_MINUTES = 45

/** Weekly hours past which hourly pay is time-and-a-half (FLSA). The week is Monday–Sunday:
 *  payroll periods run Mon–Sun in pairs (e.g. 13–26 Jul 2026). The Now screen flags anyone
 *  whose worked + still-scheduled hours this week pass it, counting every store they work at. */
export const WEEKLY_OT_HOURS = 40

/** Repeat lateness: a late start (LATE_MINUTES) is called out when it is at least the
 *  REPEAT_LATE_MIN-th in the last LATE_LOOKBACK_DAYS. The alerts spec (2026-09-30) asked for a
 *  repeat-lateness summary; these numbers are the first proposal, not a policy Sam set. */
export const LATE_LOOKBACK_DAYS = 14
export const REPEAT_LATE_MIN = 2

/** What's selling (approved mock-up, Sam 2026-10-12): the Now screen's top sellers and the
 *  items moving away from their usual-by-now. Hourly counts are small, so a swing is listed
 *  only when chance is an unlikely explanation:
 *    ahead       today ≥ MIX_AHEAD_RATIO × usual AND at least MIX_AHEAD_MIN more units
 *    behind      usual ≥ MIX_BEHIND_MIN_USUAL by now AND today under MIX_BEHIND_RATIO of it
 *    may be out  none today where MIX_OUT_MIN_USUAL or more usually sold (Poisson P(0) < 2%)
 *  "Usual" is the Now screen's own: the last HIST_WEEKS same weekdays through this half-hour.
 *  Phones list the top 3 of MIX_TOP_N (a now.css rule). */
export const MIX_TOP_N = 5
export const MIX_AHEAD_RATIO = 2
export const MIX_AHEAD_MIN = 4
export const MIX_BEHIND_MIN_USUAL = 5
export const MIX_BEHIND_RATIO = 0.5
export const MIX_OUT_MIN_USUAL = 4

// ── Schedule builder (approved mock-up, Sam 2026-10-06) ──────────────────────────
// The builder plans each half-hour with the Now page's own rule (UNITS_PER_PERSON_HALF_HOUR,
// BUSY_RANK, HIST_WEEKS, TRUCK_WINDOWS) so a schedule and the day it produces are judged
// the same way. These are the settings it adds.

/** When the crew is on, by store and JS getDay (0 = Sun) — first person in, last person out.
 *  Measured, not set: the most common first start and last end on the posted Brink schedule,
 *  hourly crew, Aug 11 – Oct 5 2026. All three stores moved Sunday's start from 9:30 to 8:30
 *  on Sep 13; Margate's Sunday crew has finished at 8 since Sep 27. */
export const CREW_HOURS: Record<string, Record<number, [string, string]>> = {
  Pines:   { 0: ['08:30', '20:30'], 1: ['06:30', '21:30'], 2: ['06:30', '21:30'], 3: ['06:30', '21:30'],
             4: ['06:30', '21:30'], 5: ['06:30', '21:30'], 6: ['07:30', '21:30'] },
  Miramar: { 0: ['08:30', '20:30'], 1: ['06:30', '21:30'], 2: ['06:30', '21:30'], 3: ['06:30', '21:30'],
             4: ['06:30', '21:30'], 5: ['06:30', '21:30'], 6: ['07:30', '21:30'] },
  Margate: { 0: ['08:30', '20:00'], 1: ['06:30', '21:00'], 2: ['06:30', '21:00'], 3: ['06:30', '21:00'],
             4: ['06:30', '21:00'], 5: ['06:30', '21:00'], 6: ['07:30', '21:00'] },
}

/** Nobody closes alone (Sam, 2026-09-24): the last half-hour of the day needs this many. */
export const CLOSE_MIN_PEOPLE = 2

/** Shortest and longest shift the draft will propose, in hours. Proposed with the mock-up
 *  (Margate's posted shifts run 3.5–7.5 h, median 5) — not yet a policy Sam has set. */
export const SHIFT_MIN_HOURS = 3.5
export const SHIFT_MAX_HOURS = 8

/** A "rush" in the plain-language day summary: a stretch where more than one person's worth
 *  of made units is expected in a half-hour (one person = UNITS_PER_PERSON_HALF_HOUR). */
export const RUSH_UNITS = 7

/** A person's "usual" hours = their average weekly scheduled hours at that store over this
 *  many recent weeks (from the week they first appear). The draft fills the people furthest
 *  below their usual first. */
export const USUAL_HOURS_WEEKS = 6

/** Holiday forecast factor = last year's holiday net ÷ the surrounding same-weekday baseline
 *  (4 weeks before, 2 after), clamped to this range — identical to the daily recap. Relocated
 *  from ops-week so Weekly Ops and the schedule builder read one rule. */
export const HOLIDAY_FACTOR_CLAMP: readonly [number, number] = [0.4, 2.2]

/* ── ORDER SCREEN (/inventory/order) ─────────────────────────────────────────────────
 * Settings Sam reviewed on the Order mock-up, 2026-10-18. */

/** Days one PFG order has to cover. All three stores order one truck a week since
 *  2026-10-06 (Pines and Miramar moved off Tue+Fri); DELIVERY_DOWS still lists the Friday
 *  PFG offers them, so the Order screen does not derive its cover from it. */
export const ORDER_COVER_DAYS = 7

/** Most an item should hold after an order, in days, by category. Past this the extra ties
 *  up cash and risks waste, so the screen warns when someone orders beyond the suggestion.
 *  Bananas are capped separately (ORDER_ITEMS maxPacks). */
export const ORDER_MAX_DAYS: Record<string, number> = {
  frozen: 14, fresh: 6, dairy: 10, chilled: 10, protein: 21, food: 21, pack: 21, dry: 21, juice: 21, retail: 21,
}

/** Another store lends shelf-stable goods only beyond what it needs to reach its own next
 *  truck plus this many days (Sam, 2026-10-18: "enough to make it to the next truck and a
 *  buffer"). */
export const TRANSFER_BUFFER_DAYS = 7

/** PFG adds a small-order fee below roughly this order total: charged on two ~$1,030
 *  orders, not on $1,233 (pfs_invoices, Jul–Oct 2026). */
export const PFG_MIN_ORDER = 1200
export const PFG_SMALL_ORDER_FEE = 50

/** "Usually bought by now": a PFG item bought at least this many times since March, still
 *  live (last bought within the larger of these), and due by the next truck. */
export const REGULAR_MIN_BUYS = 4
export const REGULAR_STALE_MULTIPLE = 2.5
export const REGULAR_STALE_MIN_DAYS = 60

/** Count-based usage: weeks of weekly counts read, and the fewest count-to-count intervals
 *  that make a rate (the median is used, so one bad count cannot swing it). */
export const USAGE_COUNT_WEEKS = 10
export const USAGE_MIN_INTERVALS = 3

/** A count older than this is a projection, not a count: stores count weekly on Monday, so
 *  past eight days a week was skipped (Pines and Miramar had no 10/12 count) and on-hand
 *  is last count + deliveries − usage over a fortnight or more. Shown with "~". */
export const COUNT_STALE_DAYS = 8

/* ── Hub feed (/api/hub/*, read by the Nexus agent hub) ──────────────────────────────
 * Sam's spec for the hub's cash summary, 2026-10-25. Presentation only: neither changes a
 * forecast number, they choose which of the forecast's own rows and lines are sent. */

/** Forecast days /api/hub/cash returns per store, from today. firstBelowZero and lowest are
 *  read over these days (the Cash Flow screen's low spans the forecast's whole horizon). */
export const HUB_CASH_DAYS = 14

/** A forecast outflow line at or above this many dollars is listed by name on its day. */
export const HUB_OUTFLOW_ITEM_MIN = 300

/** /api/hub/bills: bills due this many days ahead are listed as "coming due". */
export const HUB_BILLS_AHEAD_DAYS = 7
/** /api/hub/bills: bank debits this size or larger that settle no bill are listed as
 *  possible new vendors, looking back this many days. */
export const HUB_BILLS_UNMATCHED_MIN = 25
export const HUB_BILLS_UNMATCHED_DAYS = 14

/** Ring Alarm feed (jobs/ring-poller): the poller runs every 5 minutes, so a last good poll
 *  older than this means it has stopped and arm/disarm times may be missing, not absent.
 *  Three missed runs, chosen 2026-12-19 with the feed; not a figure Sam set. */
export const RING_STALE_MINUTES = 15

/** Schlage lock feed (jobs/lock-poller): polled every 5 minutes like Ring, so the same three
 *  missed runs. Past this, lock and unlock entries may be missing, not absent, and the lock's
 *  "locked now" is out of date. Chosen 2026-12-21 with the feed; not a figure Sam set. */
export const LOCK_STALE_MINUTES = 15
