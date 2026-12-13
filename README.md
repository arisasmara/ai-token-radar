# Token Radar — pre-token protocols ranked by implied value

[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/arisasmara/ai-token-radar/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/arisasmara/ai-token-radar/reward.svg)](https://make.fun/bounty/token-radar-01)

An entry for [token-radar-01](https://make.fun/bounty/token-radar-01) on make.fun:
a dashboard that finds protocols whose token does not exist yet, ranks them by
an implied value, and shows a reader how to farm each one — and when not to.

## The model (radar-3)

```
implied value = value if it launches x odds it ever launches
```

Both halves are fitted at runtime from the sealed snapshot alone (758
DefiLlama protocols as of 2026-11-14, 40 on the watchlist). No protocol name
is special-cased, and no row is hand-picked.

**Classification.** A protocol is ranked when it records no token and is not a
bridge, liquid-staking, exchange, or wrapped/versioned product: **198 rows**
(40 watchlist + 20 off-list at or above $50M TVL + 138 early below it). Every
one of the 758 protocols lands in exactly one ledger bucket — 198 ranked, 92
priced comps, 152 token-but-no-usable-cap, 87 bridge, 90 liquid staking, 56
exchange, 83 versioned/wrapped — and the dashboard prints the ledger.

**Value if it launches.** A log-log size curve,
`log10(value) = 4.138 + 0.371 x log10(TVL)`, Huber-fitted on the 92 clean
live-token comps, capped at the comps' 80th-percentile market cap ($37.2M)
and floored at $10k. Extra terms (category effect, 7d growth, age, chain
count, and a placebo — slug length) were offered one at a time and kept only
if they improved **both** leave-one-out and walk-forward median fold-miss.
None survived: the size curve alone misses by 3.49x leave-one-out and 2.42x
walk-forward, against 4.20x for a flat 0.25xTVL rule. The P25–P75 band
(0.31x–3.73x) is measured from comp residuals; 50% of comp caps fall inside
it and 78% inside P10–P90, printed on the cover rather than promised.

**Token odds.** A logistic model on 383 dated, non-excluded peers (base rate
50.1% already have a token), terms kept only if they improve both 10-fold and
walk-forward Brier. Age, size, growth and chain count survived; the category
rate and the slug-length placebo were rejected. 10-fold Brier 0.201 against
0.252 for the base rate; AUC 0.768.

**Rank ranges** are 10th–90th percentile ranks over 200 seeded bootstrap
refits of both models, so a rank of 1 with a range of 1–4 is shown as such.

**Farm economics.** One stated scenario everywhere: a $7,500 position for 12
weeks capturing a pro-rata share of a drop worth 7.5% of implied value, minus
gas on the cheapest chain (Solana $0.25, L2 $0.60, Ethereum $3, Bitcoin $2,
other $1; 16 transactions) and 6%/yr carry, over 2.75 hours of work. FARM
needs net ≥ $25/hour: **8 FARM, 20 MARGINAL, 170 SKIP**, with the five worst
named on the cover. Each row still carries an 8-step farm plan derived from
its category, chains and verdict, every step stating its cost and time.

## The dashboard

`dashboard/` is a static page with no network. The cover leads with the
evidence: walk-forward miss, measured band honesty, odds Brier/AUC, terms
survived, the 758-protocol ledger, an integrity strip recomputed in the page
(checksum, ranks 1–198, watchlist 40/40, ledger 758/758, placebos rejected,
page recomputation landing on the board's dollars), and the never-farm five.
Tabs: the sortable/filterable board (search, category, chain, tier, verdict;
position/horizon inputs recompute farm economics live; CSV/JSON export), the
full ledger, the 92 priced comps, and model & validation with both term
tables. Clicking a row shows how its implied value is built term by term,
the farm economics, and the 8 steps.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to>/snapshot.json
```

Node 22, standard library only. Two runs write identical bytes.

## License

MIT. See [LICENSE](LICENSE).
