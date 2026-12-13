// radar-3: implied value = value-if-it-launches x odds-it-ever-launches.
//
// Both halves are fitted at runtime from the sealed snapshot alone; no protocol
// name is special-cased anywhere below.
//
// Value-if-launches: a log-log size curve, log10(value) = alpha + beta*log10(TVL)
// plus whichever extra terms survive held-out testing, fitted by Huber IRLS on
// the clean live-token comps (token recorded, usable market cap, not a bridge /
// liquid-staking / exchange / wrapped product). The prediction is capped at the
// 80th percentile of comp market caps and floored at $10k, because a pre-token
// protocol should not be priced above what most launched tokens actually fetch.
//
// Token odds: a logistic model fitted on every dated, non-excluded protocol,
// outcome = a token is recorded. Terms enter one at a time in a fixed order and
// survive only if they improve BOTH 10-fold Brier and walk-forward Brier (fit on
// protocols listed before the median listing date, tested on the rest). The
// value terms face the same double test with leave-one-out and walk-forward
// median fold-miss. A placebo term (slug length) is offered to both models; if
// the tests are honest it should be rejected, and the tables print either way.
//
// Rank ranges come from 200 seeded bootstrap refits of both models. Farm
// economics price one stated scenario ($7,500 for 12 weeks) net of gas and
// carry, so every row carries a FARM / MARGINAL / SKIP verdict with figures.

export const MODEL_VERSION = 'radar-3';

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot has no protocols/watchlist arrays');
  }
  return raw;
}

// ---------------------------------------------------------------- classification

const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const EXCHANGE_HEADS = new Set([
  'Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini',
]);
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

const hasToken = (p: Protocol): boolean => p.gecko_id !== null || p.symbol !== null;
const exchangeHeaded = (p: Protocol): boolean => EXCHANGE_HEADS.has(p.name.split(' ')[0]!);
const wrappedOrVersioned = (p: Protocol): boolean =>
  WRAPPED_WORD.test(p.name) || VERSION_TAIL.test(p.name) || exchangeHeaded(p);
const excludedCategory = (p: Protocol): boolean =>
  p.category !== null && EXCLUDED_CATEGORIES.has(p.category);

/** Rankable: no token recorded, and not a bridge/staking/exchange/wrapped product. */
const isRanked = (p: Protocol): boolean => !hasToken(p) && !excludedCategory(p) && !wrappedOrVersioned(p);
/** Clean comp: a launched token with a usable cap, same exclusions. */
const isComp = (p: Protocol): boolean =>
  hasToken(p) && (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0 && !excludedCategory(p) && !wrappedOrVersioned(p);
/** Odds peer: dated, same exclusions, token or not. */
const isPeer = (p: Protocol): boolean => p.listed_at !== null && !excludedCategory(p) && !wrappedOrVersioned(p);

export type Bucket =
  | 'ranked' | 'priced comp' | 'token, no usable cap'
  | 'out: bridge' | 'out: liquid staking' | 'out: exchange' | 'out: versioned/wrapped';

/** Every protocol lands in exactly one ledger bucket; the buckets sum to the snapshot size. */
function bucketOf(p: Protocol): Bucket {
  if (isRanked(p)) return 'ranked';
  if (p.category === 'Bridge' || p.category === 'Canonical Bridge') return 'out: bridge';
  if (p.category === 'Liquid Staking' || p.category === 'Liquid Restaking' || p.category === 'Restaked BTC') {
    return 'out: liquid staking';
  }
  if (p.category === 'CEX' || exchangeHeaded(p)) return 'out: exchange';
  if (wrappedOrVersioned(p)) return 'out: versioned/wrapped';
  if (hasToken(p) && (p.mcap_usd ?? 0) > 0) return 'priced comp';
  return 'token, no usable cap';
}

// ---------------------------------------------------------------- small numerics

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));
const median = (xs: number[]): number => quantile(xs, 0.5);

function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const at = q * (s.length - 1);
  const lo = Math.floor(at);
  const hi = Math.min(s.length - 1, lo + 1);
  return s[lo]! + (s[hi]! - s[lo]!) * (at - lo);
}

/** Solve A x = b by Gaussian elimination with partial pivoting. */
function solve(aIn: number[][], bIn: number[]): number[] {
  const n = bIn.length;
  const a = aIn.map((row, i) => [...row, bIn[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[piv]![col]!)) piv = r;
    [a[col], a[piv]] = [a[piv]!, a[col]!];
    const d = a[col]![col]!;
    if (Math.abs(d) < 1e-12) continue;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r]![col]! / d;
      for (let c = col; c <= n; c++) a[r]![c]! -= f * a[col]![c]!;
    }
  }
  return a.map((row, i) => (Math.abs(row[i]!) < 1e-12 ? 0 : row[n]! / row[i]!));
}

/** Weighted least squares with a whisper of ridge so degenerate folds still solve. */
function wls(x: number[][], y: number[], w: number[]): number[] {
  const k = x[0]!.length;
  const a: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
  const b: number[] = new Array(k).fill(0);
  for (let i = 0; i < x.length; i++) {
    for (let r = 0; r < k; r++) {
      b[r]! += w[i]! * x[i]![r]! * y[i]!;
      for (let c = 0; c < k; c++) a[r]![c]! += w[i]! * x[i]![r]! * x[i]![c]!;
    }
  }
  for (let r = 1; r < k; r++) a[r]![r]! += 1e-6;
  return solve(a, b);
}

const dot = (a: number[], b: number[]): number => a.reduce((s, v, i) => s + v * b[i]!, 0);

/** Huber IRLS: downweights the comps whose caps sit far off the size curve. */
function huberFit(x: number[][], y: number[]): number[] {
  let w = y.map(() => 1);
  let beta = wls(x, y, w);
  for (let iter = 0; iter < 25; iter++) {
    w = y.map((yi, i) => {
      const r = Math.abs(yi - dot(beta, x[i]!));
      return r <= 0.35 ? 1 : 0.35 / r;
    });
    const next = wls(x, y, w);
    const moved = Math.max(...next.map((v, i) => Math.abs(v - beta[i]!)));
    beta = next;
    if (moved < 1e-10) break;
  }
  return beta;
}

/** Logistic regression by IRLS with a small ridge on the slopes. */
function logisticFit(x: number[][], y: number[]): number[] {
  const k = x[0]!.length;
  let beta = new Array(k).fill(0);
  const base = clamp(y.reduce((s, v) => s + v, 0) / y.length, 0.01, 0.99);
  beta[0] = Math.log(base / (1 - base));
  for (let iter = 0; iter < 40; iter++) {
    const a: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
    const b: number[] = new Array(k).fill(0);
    for (let i = 0; i < x.length; i++) {
      const p = 1 / (1 + Math.exp(-clamp(dot(beta, x[i]!), -30, 30)));
      const w = Math.max(p * (1 - p), 1e-6);
      const z = dot(beta, x[i]!) + (y[i]! - p) / w;
      for (let r = 0; r < k; r++) {
        b[r]! += w * x[i]![r]! * z;
        for (let c = 0; c < k; c++) a[r]![c]! += w * x[i]![r]! * x[i]![c]!;
      }
    }
    for (let r = 1; r < k; r++) a[r]![r]! += 0.05;
    const next = solve(a, b);
    const moved = Math.max(...next.map((v, i) => Math.abs(v - beta[i]!)));
    beta = next;
    if (moved < 1e-10) break;
  }
  return beta;
}

/** Deterministic PRNG for the bootstrap (mulberry32). */
function rng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a checksum over the board's identity lines; the page recomputes it. */
export function boardChecksum(rows: { slug: string; rank: number; implied_value_usd: number }[]): string {
  let h = 0x811c9dc5;
  const text = rows.map((r) => `${r.slug}:${r.rank}:${r.implied_value_usd}`).join('\n');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const DAY_MS = 86_400_000;
const ageDays = (p: Protocol, asOf: string): number | null =>
  p.listed_at === null
    ? null
    : Math.max(0, Math.round((Date.parse(asOf) - Date.parse(p.listed_at)) / DAY_MS));
const growthPp = (p: Protocol): number => clamp(p.change_7d ?? 0, -60, 120);

// ---------------------------------------------------------------- value model

export type ValueTerm = 'category' | 'growth' | 'age' | 'chains' | 'placebo';
const VALUE_CANDIDATES: { term: ValueTerm; label: string }[] = [
  { term: 'category', label: 'category effect (shrunken n/(n+4), n>=3)' },
  { term: 'growth', label: '7d TVL growth, pp clamped [-60,120]' },
  { term: 'age', label: 'log10(age days + 30)' },
  { term: 'chains', label: 'log10(1 + chain count)' },
  { term: 'placebo', label: 'PLACEBO: slug length' },
];

interface ValueFit {
  terms: ValueTerm[];
  beta: number[]; // [alpha, sizeSlope, ...one per non-category term, in VALUE_CANDIDATES order]
  catEffect: Map<string, number>;
}

/** Raw feature values for one protocol; age imputed with the comp median when undated. */
function valueFeatures(p: Protocol, asOf: string, medianAge: number): Record<ValueTerm, number> {
  const age = ageDays(p, asOf) ?? medianAge;
  return {
    category: 0, // enters as an offset, not a column
    growth: growthPp(p) / 100,
    age: Math.log10(age + 30),
    chains: Math.log10(1 + p.chains.length),
    placebo: p.slug.length / 10,
  };
}

const columnTerms = (terms: ValueTerm[]): ValueTerm[] =>
  VALUE_CANDIDATES.map((c) => c.term).filter((t) => t !== 'category' && terms.includes(t));

function valueDesign(
  rows: Protocol[], terms: ValueTerm[], asOf: string, medianAge: number,
): number[][] {
  const cols = columnTerms(terms);
  return rows.map((p) => {
    const f = valueFeatures(p, asOf, medianAge);
    return [1, Math.log10(Math.max(p.tvl_usd, 1)), ...cols.map((t) => f[t])];
  });
}

/**
 * Fit the size curve (+ kept terms). When the category term is in, category
 * effects are alternating-estimated: fit with the effects as an offset, then
 * re-estimate each effect as its mean residual shrunk by n/(n+4) (categories
 * with fewer than 3 comps get none), recentered to a count-weighted mean of 0.
 */
function fitValue(comps: Protocol[], terms: ValueTerm[], asOf: string, medianAge: number): ValueFit {
  const x = valueDesign(comps, terms, asOf, medianAge);
  const y = comps.map((p) => Math.log10(p.mcap_usd!));
  const catEffect = new Map<string, number>();
  if (!terms.includes('category')) return { terms, beta: huberFit(x, y), catEffect };
  let beta = huberFit(x, y);
  for (let round = 0; round < 4; round++) {
    const sums = new Map<string, { s: number; n: number }>();
    comps.forEach((p, i) => {
      const cat = p.category ?? '(none)';
      const resid = y[i]! - dot(beta, x[i]!);
      const e = sums.get(cat) ?? { s: 0, n: 0 };
      e.s += resid; e.n += 1; sums.set(cat, e);
    });
    catEffect.clear();
    let wSum = 0; let wN = 0;
    for (const [cat, e] of sums) {
      if (e.n < 3) continue;
      const eff = (e.s / e.n) * (e.n / (e.n + 4));
      catEffect.set(cat, eff);
      wSum += eff * e.n; wN += e.n;
    }
    const centre = wN > 0 ? wSum / wN : 0;
    for (const [cat, eff] of catEffect) catEffect.set(cat, eff - centre);
    const offset = comps.map((p) => catEffect.get(p.category ?? '(none)') ?? 0);
    beta = huberFit(x, y.map((yi, i) => yi - offset[i]!));
  }
  return { terms, beta, catEffect };
}

/** Uncapped log10 value-if-launches for one protocol under a fit. */
function predictLogValue(fit: ValueFit, p: Protocol, asOf: string, medianAge: number): number {
  const cols = columnTerms(fit.terms);
  const f = valueFeatures(p, asOf, medianAge);
  const x = [1, Math.log10(Math.max(p.tvl_usd, 1)), ...cols.map((t) => f[t])];
  return dot(fit.beta, x) + (fit.catEffect.get(p.category ?? '(none)') ?? 0);
}

/** Median fold-miss: 2.0 means the typical prediction is 2x off, either way. */
const foldMiss = (predLog: number[], actual: number[]): number =>
  median(predLog.map((pl, i) => Math.pow(10, Math.abs(pl - Math.log10(actual[i]!)))));

export interface TermTest {
  term: string;
  label: string;
  loo: number; // value model: LOO median fold-miss; odds model: 10-fold Brier
  wf: number; // walk-forward counterpart
  kept: boolean;
}

interface ValueModel {
  fit: ValueFit;
  cap: number;
  tests: TermTest[];
  baseLoo: number;
  baseWf: number;
  finalLoo: number;
  finalWf: number;
  flatBaselineMiss: number;
  bandLo: number; bandHi: number; // P25/P75 multipliers on implied
  band10: number; band90: number;
  inside2575: number; inside1090: number; // measured share of comp caps inside the bands
  medianAge: number;
}

function buildValueModel(comps: Protocol[], asOf: string): ValueModel {
  const ages = comps.map((p) => ageDays(p, asOf)).filter((a): a is number => a !== null);
  const medianAge = median(ages);
  const actual = comps.map((p) => p.mcap_usd!);
  const dated = comps.filter((p) => p.listed_at !== null);
  const splitDate = median(dated.map((p) => Date.parse(p.listed_at!)));

  const looMiss = (terms: ValueTerm[]): number => {
    const preds = comps.map((p, i) => {
      const rest = comps.filter((_, j) => j !== i);
      return predictLogValue(fitValue(rest, terms, asOf, medianAge), p, asOf, medianAge);
    });
    return foldMiss(preds, actual);
  };
  const wfMiss = (terms: ValueTerm[]): number => {
    const train = dated.filter((p) => Date.parse(p.listed_at!) < splitDate);
    const test = dated.filter((p) => Date.parse(p.listed_at!) >= splitDate);
    const fit = fitValue(train, terms, asOf, medianAge);
    return foldMiss(test.map((p) => predictLogValue(fit, p, asOf, medianAge)), test.map((p) => p.mcap_usd!));
  };

  let kept: ValueTerm[] = [];
  let bestLoo = looMiss(kept);
  let bestWf = wfMiss(kept);
  const baseLoo = bestLoo;
  const baseWf = bestWf;
  const tests: TermTest[] = [];
  for (const cand of VALUE_CANDIDATES) {
    const trial = [...kept, cand.term];
    const loo = looMiss(trial);
    const wf = wfMiss(trial);
    const keep = loo < bestLoo && wf < bestWf;
    tests.push({ term: cand.term, label: cand.label, loo, wf, kept: keep });
    if (keep) { kept = trial; bestLoo = loo; bestWf = wf; }
  }

  const fit = fitValue(comps, kept, asOf, medianAge);
  const cap = quantile(actual, 0.8);
  // Bands from the final model's comp residuals (actual / predicted, uncapped).
  const ratios = comps.map((p) => p.mcap_usd! / Math.pow(10, predictLogValue(fit, p, asOf, medianAge)));
  const bandLo = quantile(ratios, 0.25);
  const bandHi = quantile(ratios, 0.75);
  const band10 = quantile(ratios, 0.1);
  const band90 = quantile(ratios, 0.9);
  const inside = (lo: number, hi: number): number =>
    ratios.filter((r) => r >= lo && r <= hi).length / ratios.length;
  return {
    fit, cap, tests, baseLoo, baseWf,
    finalLoo: bestLoo, finalWf: bestWf,
    flatBaselineMiss: foldMiss(comps.map((p) => Math.log10(0.25 * p.tvl_usd)), actual),
    bandLo, bandHi, band10, band90,
    inside2575: inside(bandLo, bandHi), inside1090: inside(band10, band90),
    medianAge,
  };
}

/** Capped, floored value-if-launches in dollars. */
function valueIfLaunches(vm: ValueModel, p: Protocol, asOf: string): number {
  const raw = Math.pow(10, predictLogValue(vm.fit, p, asOf, vm.medianAge));
  return clamp(raw, 10_000, vm.cap);
}

// ---------------------------------------------------------------- token odds

export type OddsTerm = 'age' | 'size' | 'growth' | 'category' | 'chains' | 'placebo';
const ODDS_CANDIDATES: { term: OddsTerm; label: string }[] = [
  { term: 'age', label: 'years since listed (no-token clock)' },
  { term: 'size', label: 'log10 TVL' },
  { term: 'growth', label: '7d growth pp clamped [-60,120]' },
  { term: 'category', label: 'category token rate (shrunken, leave-one-out)' },
  { term: 'chains', label: 'chain count' },
  { term: 'placebo', label: 'PLACEBO: slug length' },
];

interface OddsContext {
  peers: Protocol[];
  baseRate: number;
  medianAgeYears: number;
  /** Leave-one-out shrunken category token rate per peer slug. */
  looCatRate: Map<string, number>;
  /** Full-peer shrunken category token rate (for rows that are not peers). */
  catRate: Map<string, number>;
  mean: Record<OddsTerm, number>;
  sd: Record<OddsTerm, number>;
}

function oddsContext(peers: Protocol[], asOf: string): OddsContext {
  const baseRate = peers.filter(hasToken).length / peers.length;
  const byCat = new Map<string, { k: number; n: number }>();
  for (const p of peers) {
    const e = byCat.get(p.category ?? '(none)') ?? { k: 0, n: 0 };
    e.n += 1; if (hasToken(p)) e.k += 1;
    byCat.set(p.category ?? '(none)', e);
  }
  // Shrink toward the base rate with a prior weight of 8 peers.
  const shrink = (k: number, n: number): number => (k + 8 * baseRate) / (n + 8);
  const catRate = new Map([...byCat].map(([c, e]) => [c, shrink(e.k, e.n)]));
  const looCatRate = new Map(peers.map((p) => {
    const e = byCat.get(p.category ?? '(none)')!;
    return [p.slug, shrink(e.k - (hasToken(p) ? 1 : 0), e.n - 1)] as const;
  }));
  const medianAgeYears = median(peers.map((p) => (ageDays(p, asOf) ?? 0) / 365.25));
  const ctx: OddsContext = {
    peers, baseRate, medianAgeYears, looCatRate, catRate,
    mean: {} as Record<OddsTerm, number>, sd: {} as Record<OddsTerm, number>,
  };
  for (const { term } of ODDS_CANDIDATES) {
    const xs = peers.map((p) => oddsRaw(ctx, p, asOf)[term]);
    const m = xs.reduce((s, v) => s + v, 0) / xs.length;
    ctx.mean[term] = m;
    ctx.sd[term] = Math.sqrt(xs.reduce((s, v) => s + (v - m) ** 2, 0) / xs.length) || 1;
  }
  return ctx;
}

function oddsRaw(ctx: OddsContext, p: Protocol, asOf: string): Record<OddsTerm, number> {
  const age = ageDays(p, asOf);
  return {
    age: age === null ? ctx.medianAgeYears : age / 365.25,
    size: Math.log10(Math.max(p.tvl_usd, 1)),
    growth: growthPp(p),
    category: ctx.looCatRate.get(p.slug) ?? ctx.catRate.get(p.category ?? '(none)') ?? ctx.baseRate,
    chains: p.chains.length,
    placebo: p.slug.length,
  };
}

const oddsDesign = (ctx: OddsContext, rows: Protocol[], terms: OddsTerm[], asOf: string): number[][] =>
  rows.map((p) => {
    const raw = oddsRaw(ctx, p, asOf);
    return [1, ...terms.map((t) => (raw[t] - ctx.mean[t]) / ctx.sd[t])];
  });

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-clamp(z, -30, 30)));
const brier = (pred: number[], y: number[]): number =>
  pred.reduce((s, p, i) => s + (p - y[i]!) ** 2, 0) / pred.length;

function auc(pred: number[], y: number[]): number {
  const pos = pred.filter((_, i) => y[i] === 1);
  const neg = pred.filter((_, i) => y[i] === 0);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

interface OddsModel {
  ctx: OddsContext;
  terms: OddsTerm[];
  beta: number[];
  tests: TermTest[];
  baseBrier10: number; baseBrierWf: number;
  finalBrier10: number; finalBrierWf: number;
  inSampleBrier: number;
  auc: number;
}

function buildOddsModel(peers: Protocol[], asOf: string): OddsModel {
  const ctx = oddsContext(peers, asOf);
  const y = peers.map((p) => (hasToken(p) ? 1 : 0));
  const splitDate = median(peers.map((p) => Date.parse(p.listed_at!)));

  const brier10 = (terms: OddsTerm[]): number => {
    const pred = new Array(peers.length).fill(0);
    for (let fold = 0; fold < 10; fold++) {
      const train = peers.filter((_, i) => i % 10 !== fold);
      const beta = logisticFit(oddsDesign(ctx, train, terms, asOf), train.map((p) => (hasToken(p) ? 1 : 0)));
      peers.forEach((p, i) => {
        if (i % 10 === fold) pred[i] = sigmoid(dot(beta, oddsDesign(ctx, [p], terms, asOf)[0]!));
      });
    }
    return brier(pred, y);
  };
  const brierWf = (terms: OddsTerm[]): number => {
    const train = peers.filter((p) => Date.parse(p.listed_at!) < splitDate);
    const test = peers.filter((p) => Date.parse(p.listed_at!) >= splitDate);
    const beta = logisticFit(oddsDesign(ctx, train, terms, asOf), train.map((p) => (hasToken(p) ? 1 : 0)));
    return brier(
      oddsDesign(ctx, test, terms, asOf).map((x) => sigmoid(dot(beta, x))),
      test.map((p) => (hasToken(p) ? 1 : 0)),
    );
  };

  let kept: OddsTerm[] = [];
  let best10 = brier10(kept);
  let bestWf = brierWf(kept);
  const baseBrier10 = best10;
  const baseBrierWf = bestWf;
  const tests: TermTest[] = [];
  for (const cand of ODDS_CANDIDATES) {
    const trial = [...kept, cand.term];
    const b10 = brier10(trial);
    const bwf = brierWf(trial);
    const keep = b10 < best10 && bwf < bestWf;
    tests.push({ term: cand.term, label: cand.label, loo: b10, wf: bwf, kept: keep });
    if (keep) { kept = trial; best10 = b10; bestWf = bwf; }
  }

  const beta = logisticFit(oddsDesign(ctx, peers, kept, asOf), y);
  const inPred = oddsDesign(ctx, peers, kept, asOf).map((x) => sigmoid(dot(beta, x)));
  return {
    ctx, terms: kept, beta, tests, baseBrier10, baseBrierWf,
    finalBrier10: best10, finalBrierWf: bestWf,
    inSampleBrier: brier(inPred, y), auc: auc(inPred, y),
  };
}

const tokenOdds = (om: OddsModel, p: Protocol, asOf: string): number =>
  sigmoid(dot(om.beta, oddsDesign(om.ctx, [p], om.terms, asOf)[0]!));

// ---------------------------------------------------------------- farm economics

export const SCENARIO = { position: 7500, weeks: 12, dropShare: 0.075, carryRate: 0.06, hours: 2.75 };

const L2_CHAINS = new Set([
  'Base', 'Arbitrum', 'Optimism', 'Polygon', 'zkSync Era', 'Linea', 'Scroll', 'Blast',
  'Mantle', 'Mode', 'Unichain', 'Ink', 'Soneium', 'World Chain', 'Taiko', 'xDai',
  'Polygon zkEVM', 'Manta', 'Zora', 'Fraxtal', 'Boba', 'Metis', 'Abstract', 'Katana',
  'Robinhood Chain', 'Plasma', 'Monad', 'Hyperliquid L1', 'Sonic', 'Berachain', 'Sei',
]);

/** Stated gas table: dollars per transaction on the row's cheapest chain. */
function gasPerTx(chain: string): number {
  if (chain === 'Solana') return 0.25;
  if (chain === 'Ethereum') return 3;
  if (chain === 'Bitcoin') return 2;
  if (L2_CHAINS.has(chain)) return 0.6;
  return 1;
}

export interface FarmEcon {
  capture: number; fees: number; carry: number; net: number; netPerHour: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  gasChain: string; gasPerTx: number;
}

/**
 * One stated scenario: a $7,500 position held 12 weeks captures a pro-rata
 * share of a drop worth 7.5% of implied value; fees are ~14 transactions plus
 * entry/exit on the cheapest chain; carry is 6%/yr on the position; the work
 * is 0.75h of setup/exit plus 10 minutes a week (2.75h total).
 */
function farmEcon(p: Protocol, implied: number, position = SCENARIO.position, weeks = SCENARIO.weeks): FarmEcon {
  const gasChain = [...p.chains].sort((a, b) => gasPerTx(a) - gasPerTx(b) || a.localeCompare(b))[0] ?? 'Ethereum';
  const g = gasPerTx(gasChain);
  const capture = SCENARIO.dropShare * implied * (position / (p.tvl_usd + position));
  const fees = g * 16;
  const carry = position * SCENARIO.carryRate * (weeks / 52);
  const net = capture - fees - carry;
  const hours = 0.75 + (10 / 60) * weeks;
  const netPerHour = net / hours;
  return {
    capture, fees, carry, net, netPerHour, gasChain, gasPerTx: g,
    verdict: netPerHour >= 25 ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP',
  };
}

// ---------------------------------------------------------------- farm steps

/** The qualifying action a category rewards, in plain words. */
function categoryAction(category: string | null): { main: string; second: string; weekly: string } {
  const c = (category ?? '').toLowerCase();
  if (c.includes('dex') || c.includes('liquidity')) return {
    main: 'add liquidity to a pool with real volume (a major pair, not a dust pair)',
    second: 'make a handful of genuine swaps through the interface on different days',
    weekly: 'rebalance or top up the LP position once so the account stays visibly active',
  };
  if (c.includes('lend') || c.includes('cdp') || c.includes('curator') || c.includes('allocator')) return {
    main: 'supply a blue-chip asset (ETH, BTC or a major stablecoin) to a listed market',
    second: 'borrow a small amount against the supply and repay it in full a few days later',
    weekly: 'check the health factor and add a small supply top-up so the position never looks abandoned',
  };
  if (c.includes('derivative') || c.includes('option') || c.includes('leveraged')) return {
    main: 'open a small, hedged position (or deposit into the vault that backs traders)',
    second: 'close and reopen once at a different size so both sides of the book see you',
    weekly: 'roll or adjust the position once; never leave leverage unattended for a week',
  };
  if (c.includes('yield') || c.includes('farm') || c.includes('restaking') || c.includes('staking')) return {
    main: 'deposit into the flagship vault/pool the protocol itself promotes',
    second: 'use a second, different vault or strategy so activity is not one-note',
    weekly: 'harvest or compound rewards once and record the balance change',
  };
  if (c.includes('rwa') || c.includes('stablecoin') || c.includes('payments')) return {
    main: 'mint or buy the protocol asset and hold it in the fresh wallet',
    second: 'move part of it through the protocol once (transfer, redeem-and-remint, or pay)',
    weekly: 'add a small amount or make one transfer so the holding history keeps growing',
  };
  if (c.includes('chain') || c.includes('bridge')) return {
    main: 'bridge in through the official bridge and use two native apps',
    second: 'deploy or mint something trivial on-chain (a contract, an NFT) from the fresh wallet',
    weekly: 'make one native transaction a week on different days, not in one burst',
  };
  return {
    main: 'use the core product the way its own docs describe, with real funds at stake',
    second: 'use a second, different feature of the product so the history is not one-note',
    weekly: 'repeat the core action once at a small size so activity spans many weeks',
  };
}

const money = (n: number): string =>
  n >= 1000 ? `$${Math.round(n).toLocaleString('en-US')}` : `$${n.toFixed(2)}`;

/** Eight concrete steps per row, each carrying its cost and its time. */
function farmSteps(p: Protocol, econ: FarmEcon): string[] {
  const act = categoryAction(p.category);
  const chain = econ.gasChain;
  const gas = money(econ.gasPerTx);
  const size = SCENARIO.position;
  const verdictNote = econ.verdict === 'FARM'
    ? 'the numbers clear the bar at the stated scenario'
    : econ.verdict === 'MARGINAL'
      ? 'the numbers only just clear zero, so size down or wait for cheaper entry'
      : 'the numbers do not clear zero at the stated scenario, so treat this as a watch, not a farm';
  return [
    `Decide first: ${p.name} is a ${econ.verdict} at a ${money(size)} / ${SCENARIO.weeks}-week scenario (net ${money(econ.net)}, ${money(econ.netPerHour)}/h) — ${verdictNote}. If farming, use a fresh wallet that has never touched your main funds. Cost: ${gas} gas to fund it on ${chain}. Time: 10 minutes.`,
    `On ${chain} (cheapest chain on this row, ~${gas} a transaction), ${act.main} with about ${money(size * 0.8)} of the ${money(size)} position; keep the rest liquid for fees and top-ups. Screenshot the position and note the entry date. Cost: ${money(econ.gasPerTx * 2)} gas. Time: 15 minutes.`,
    `Within the first week, ${act.second}, using roughly ${money(size * 0.2)}. Two different qualifying actions beat one repeated action in almost every points system. Cost: ${money(econ.gasPerTx * 3)} gas. Time: 15 minutes.`,
    `Once a week for ${SCENARIO.weeks} weeks, ${act.weekly}. Vary the weekday and the amount slightly; identical weekly transactions read as a bot. Cost: about ${gas} gas a week. Time: 10 minutes a week.`,
    `Hold the core position for the full ${SCENARIO.weeks} weeks. Early withdrawal is the most common way farmers disqualify themselves; only exit early if the protocol shows real distress (paused withdrawals, exploit news). Cost: ${money(econ.carry)} carry at 6%/yr on ${money(size)}. Time: 2 minutes a week to check.`,
    `In week 2, test the exit: withdraw about $50, confirm it lands, then redeposit. A position you cannot leave is a trap, and discovering that at claim time is too late. Cost: ${money(econ.gasPerTx * 2)} gas. Time: 10 minutes.`,
    `If a token is announced, claim only from the official page linked by the protocol's own site and socials — never from a search ad, a DM, or a lookalike domain. Check the contract address against two official sources before signing anything. Cost: ${gas} gas. Time: 15 minutes.`,
    `Keep a farm log for ${p.name}: dates, amounts, transaction hashes, points if shown, and the exit. It proves eligibility in a dispute, stops you double-farming a dead protocol, and makes the tax record trivial. Cost: $0. Time: 5 minutes a week.`,
  ];
}

// ---------------------------------------------------------------- board assembly

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  rank_lo: number;
  rank_hi: number;
  tier: 'watchlist' | 'off-list' | 'early';
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  undated: boolean;
  odds: number;
  value_if_launches_usd: number;
  implied_value_usd: number;
  implied_p25_usd: number;
  implied_p75_usd: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  net_usd: number;
  net_per_hour_usd: number;
  capture_usd: number;
  fees_usd: number;
  carry_usd: number;
  gas_chain: string;
  farm_steps: string[];
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const round4 = (n: number): number => Math.round(n * 10000) / 10000;
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

export interface Radar {
  [key: string]: unknown;
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const asOf = snapshot.as_of;
  const watch = new Set(snapshot.watchlist);
  const ranked = snapshot.protocols.filter(isRanked);
  const comps = snapshot.protocols.filter(isComp);
  const peers = snapshot.protocols.filter(isPeer);

  const vm = buildValueModel(comps, asOf);
  const om = buildOddsModel(peers, asOf);

  const scored = ranked.map((p) => {
    const value = valueIfLaunches(vm, p, asOf);
    const odds = tokenOdds(om, p, asOf);
    return { p, value, odds, implied: Math.max(1, Math.round(value * odds)) };
  });
  scored.sort((a, b) => b.implied - a.implied || b.p.tvl_usd - a.p.tvl_usd || a.p.slug.localeCompare(b.p.slug));

  // Bootstrap rank ranges: resample comps and peers, refit both final models,
  // re-rank. Standardisation and category-rate features stay fixed; the fitted
  // coefficients and category value effects move. Seeded, so runs agree.
  const rand = rng(20261114);
  const bootRanks = new Map<string, number[]>(scored.map((s) => [s.p.slug, []]));
  for (let b = 0; b < 200; b++) {
    const compSample = comps.map(() => comps[Math.floor(rand() * comps.length)]!);
    const peerSample = peers.map(() => peers[Math.floor(rand() * peers.length)]!);
    const fitB = fitValue(compSample, vm.fit.terms, asOf, vm.medianAge);
    const vmB: ValueModel = { ...vm, fit: fitB };
    const betaB = logisticFit(
      oddsDesign(om.ctx, peerSample, om.terms, asOf),
      peerSample.map((p) => (hasToken(p) ? 1 : 0)),
    );
    const impliedB = scored.map((s) => ({
      slug: s.p.slug,
      implied: valueIfLaunches(vmB, s.p, asOf)
        * sigmoid(dot(betaB, oddsDesign(om.ctx, [s.p], om.terms, asOf)[0]!)),
    }));
    impliedB.sort((a, c) => c.implied - a.implied || a.slug.localeCompare(c.slug));
    impliedB.forEach((r, i) => bootRanks.get(r.slug)!.push(i + 1));
  }

  const board: BoardRow[] = scored.map((s, i) => {
    const econ = farmEcon(s.p, s.implied);
    const ranks = bootRanks.get(s.p.slug)!;
    const rank = i + 1;
    return {
      slug: s.p.slug,
      name: s.p.name,
      rank,
      rank_lo: Math.min(rank, Math.max(1, Math.floor(quantile(ranks, 0.1)))),
      rank_hi: Math.max(rank, Math.min(scored.length, Math.ceil(quantile(ranks, 0.9)))),
      tier: watch.has(s.p.slug) ? 'watchlist' : s.p.tvl_usd >= snapshot.floor_usd ? 'off-list' : 'early',
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      age_days: ageDays(s.p, asOf),
      undated: s.p.listed_at === null,
      odds: round4(s.odds),
      value_if_launches_usd: Math.round(s.value),
      implied_value_usd: s.implied,
      implied_p25_usd: Math.round(s.implied * vm.bandLo),
      implied_p75_usd: Math.round(s.implied * vm.bandHi),
      verdict: econ.verdict,
      net_usd: round2(econ.net),
      net_per_hour_usd: round2(econ.netPerHour),
      capture_usd: round2(econ.capture),
      fees_usd: round2(econ.fees),
      carry_usd: round2(econ.carry),
      gas_chain: econ.gasChain,
      farm_steps: farmSteps(s.p, econ),
    };
  });

  const ledgerCounts = new Map<Bucket, number>();
  for (const p of snapshot.protocols) {
    const b = bucketOf(p);
    ledgerCounts.set(b, (ledgerCounts.get(b) ?? 0) + 1);
  }
  const ledgerOrder: Bucket[] = [
    'ranked', 'priced comp', 'token, no usable cap',
    'out: bridge', 'out: liquid staking', 'out: exchange', 'out: versioned/wrapped',
  ];
  const setAside = snapshot.protocols.filter((p) => bucketOf(p) !== 'ranked');
  const biggestAside = [...setAside].sort((a, b) => b.tvl_usd - a.tvl_usd)[0]!;
  const verdictCounts = { FARM: 0, MARGINAL: 0, SKIP: 0 };
  for (const r of board) verdictCounts[r.verdict] += 1;
  const neverFarm = [...board]
    .sort((a, b) => a.net_per_hour_usd - b.net_per_hour_usd)
    .slice(0, 5)
    .map((r) => ({ slug: r.slug, name: r.name, net: r.net_usd, netPerHour: r.net_per_hour_usd, implied: r.implied_value_usd }));

  const valueCols = columnTerms(vm.fit.terms);
  const radar: Radar = {
    model: MODEL_VERSION,
    asOf,
    source: snapshot.source,
    floorUsd: snapshot.floor_usd,
    totalProtocols: snapshot.protocols.length,
    watchlistSize: snapshot.watchlist.length,
    checksum: boardChecksum(board),
    scenario: SCENARIO,
    ledger: ledgerOrder.map((bucket) => ({ bucket, count: ledgerCounts.get(bucket) ?? 0 })),
    biggestAside: {
      name: biggestAside.name, tvl: biggestAside.tvl_usd,
      category: biggestAside.category, bucket: bucketOf(biggestAside),
    },
    verdictCounts,
    neverFarm,
    value: {
      alpha: vm.fit.beta[0]!,
      beta: vm.fit.beta[1]!,
      terms: vm.fit.terms,
      coefs: Object.fromEntries(valueCols.map((t, i) => [t, vm.fit.beta[i + 2]!])),
      catEffects: Object.fromEntries([...vm.fit.catEffect].map(([c, e]) => [c, e])),
      cap: vm.cap,
      compCount: comps.length,
      medianAgeDays: vm.medianAge,
      baseLoo: round4(vm.baseLoo), baseWf: round4(vm.baseWf),
      finalLoo: round4(vm.finalLoo), finalWf: round4(vm.finalWf),
      flatBaselineMiss: round4(vm.flatBaselineMiss),
      bandLo: round4(vm.bandLo), bandHi: round4(vm.bandHi),
      band10: round4(vm.band10), band90: round4(vm.band90),
      inside2575: round4(vm.inside2575), inside1090: round4(vm.inside1090),
      tests: vm.tests.map((t) => ({ ...t, loo: round4(t.loo), wf: round4(t.wf) })),
    },
    odds: {
      peerCount: peers.length,
      baseRate: round4(om.ctx.baseRate),
      medianAgeYears: round6(om.ctx.medianAgeYears),
      terms: om.terms,
      intercept: om.beta[0]!,
      coefs: Object.fromEntries(om.terms.map((t, i) => [t, om.beta[i + 1]!])),
      mean: Object.fromEntries(ODDS_CANDIDATES.map(({ term }) => [term, om.ctx.mean[term]])),
      sd: Object.fromEntries(ODDS_CANDIDATES.map(({ term }) => [term, om.ctx.sd[term]])),
      catRates: Object.fromEntries([...om.ctx.catRate].map(([c, r]) => [c, r])),
      looCatRates: Object.fromEntries([...om.ctx.looCatRate].map(([s, r]) => [s, r])),
      baseBrier10: round4(om.baseBrier10), baseBrierWf: round4(om.baseBrierWf),
      finalBrier10: round4(om.finalBrier10), finalBrierWf: round4(om.finalBrierWf),
      inSampleBrier: round4(om.inSampleBrier),
      auc: round4(om.auc),
      tests: om.tests.map((t) => ({ ...t, loo: round4(t.loo), wf: round4(t.wf) })),
    },
    rows: board,
    comps: [...comps]
      .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
      .map((p) => ({
        slug: p.slug, name: p.name, category: p.category, chains: p.chains,
        tvl: p.tvl_usd, mcap: p.mcap_usd, symbol: p.symbol,
        predicted: Math.round(Math.pow(10, predictLogValue(vm.fit, p, asOf, vm.medianAge))),
      })),
    all: snapshot.protocols.map((p) => ({
      slug: p.slug, name: p.name, category: p.category, tvl: p.tvl_usd,
      bucket: bucketOf(p), watch: watch.has(p.slug),
    })),
  };
  return { board, radar };
}

/** The dashboard's data file: one assignment, no network, recomputed in-page. */
export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}

/** Self-check against the gate's board invariants; null when the board is clean. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `row count ${board.length} outside 100-4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'duplicate slugs';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `unknown slug ${r.slug}`;
  for (const slug of snapshot.watchlist) if (!slugs.has(slug)) return `watchlist slug ${slug} missing`;
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    if (byRank[i]!.rank !== i + 1) return `ranks are not 1..N at ${i + 1}`;
    if (!Number.isInteger(byRank[i]!.implied_value_usd) || byRank[i]!.implied_value_usd <= 0) {
      return `implied not a positive integer at rank ${i + 1}`;
    }
    if (i > 0 && byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) {
      return `implied rises at rank ${i + 1}`;
    }
    const steps = byRank[i]!.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `farm_steps count at rank ${i + 1}`;
    for (const s of steps) {
      const len = s.trim().length;
      if (len < 20 || len > 600) return `farm step length ${len} at rank ${i + 1}`;
    }
  }
  return null;
}
