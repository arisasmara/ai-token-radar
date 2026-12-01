// The token radar's model, radar-2: one snapshot of the protocol universe in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and adds
// pre-token protocols below the watchlist floor: the early rows the radar exists to find. A protocol is
// pre-token when its index entry records no token (no market cap, no CoinGecko id, no symbol); the
// snapshot's live-token protocols are kept apart and shown as the market's own values, never mixed into
// the ranked board.
//
// Implied value follows only from the snapshot's own figures, and no protocol name is ever
// special-cased: the same function scores every row.
//
//   categoryMultiple = median(mcap_usd / tvl_usd) over the live protocols of the same category
//                      (live = mcap_usd, gecko_id and symbol all non-null), when that category
//                      holds at least 5 live protocols; otherwise the median over all live
//                      protocols. Clamped to [0.02, 1.0]. A lending market's token does not trade
//                      at a DEX's multiple of TVL, and the market's own live protocols say so:
//                      on this snapshot Lending sits near 0.13 while Dexs sits near 0.34.
//   growthMult       = 1 + (clamp(change_7d, -60, 150) / 100) x 0.6
//   maturityMult     = 0.5 + min(age_days, 1095) / 1095 x 0.5   (age_days unknown: 365)
//   breadthMult      = 1 + 0.02 x min(chains.length - 1, 10)
//   implied          = max(1, round(tvl_usd x categoryMultiple x growthMult x maturityMult x breadthMult))
//
// Age is the time since DefiLlama first listed the protocol: the best record of how long it has run
// with no token. Breadth counts the chains a protocol runs on, capped at ten extra chains, because a
// protocol live on many chains has more surface for a token to land on. Every constant lives in MODEL
// below, is stated in the dashboard, and can be moved in the dashboard's model sandbox (page-side
// only: the sandbox never changes board.json).

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them and the sandbox may change them. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  breadth_step: number;
  breadth_max_extra: number;
  multiple_floor: number;
  multiple_cap: number;
  category_min_live: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.6,
  growth_floor: -60,
  growth_cap: 150,
  maturity_floor: 0.5,
  maturity_range: 0.5,
  maturity_days: 1095,
  unknown_age_days: 365,
  breadth_step: 0.02,
  breadth_max_extra: 10,
  multiple_floor: 0.02,
  multiple_cap: 1.0,
  category_min_live: 5,
};

/** The model's version label: the dashboard names it and the rules quote it. */
export const MODEL_VERSION = 'radar-2';

/** How many pre-token protocols below the watchlist floor the early radar carries, by TVL. */
export const EARLY_ROWS = 200;

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** Last-resort multiple, used only when the snapshot carries no live protocol at all. */
const FALLBACK_MULTIPLE = 0.2;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  category_multiple: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  watchlist: string[];
  overall_multiple: number;
  category_multiples: Record<string, number>;
  category_counts: Record<string, number>;
  overall_live: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The median of a sorted copy, or null when there is nothing to take a median of. */
function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A multiple kept inside the model's clamp. */
function clampMultiple(value: number, model: ModelConstants): number {
  return Math.min(model.multiple_cap, Math.max(model.multiple_floor, value));
}

/** Whether a protocol already trades: the snapshot records a token for it. */
export function isLive(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.gecko_id !== null && p.symbol !== null;
}

/** The market's own multiples, computed from the snapshot at runtime: one per category with enough
 *  live protocols, and the overall median as the fallback for every other category. `liveCounts`
 *  records how many live protocols each category's multiple rests on, so the dashboard can say
 *  openly when a multiple is the global median because a category has too few comparables. */
export interface CategoryMultiples {
  overall: number;
  byCategory: Map<string, number>;
  liveCounts: Map<string, number>;
  overallLive: number;
}

export function categoryMultiples(snapshot: Snapshot, model: ModelConstants = MODEL): CategoryMultiples {
  const live = snapshot.protocols.filter(isLive);
  const overall = median(live.map((p) => p.mcap_usd! / p.tvl_usd)) ?? FALLBACK_MULTIPLE;
  const byCategory = new Map<string, number>();
  const liveCounts = new Map<string, number>();
  const ratios = new Map<string, number[]>();
  for (const p of live) {
    const key = p.category ?? '';
    const list = ratios.get(key);
    if (list === undefined) ratios.set(key, [p.mcap_usd! / p.tvl_usd]);
    else list.push(p.mcap_usd! / p.tvl_usd);
  }
  for (const [category, values] of ratios) {
    liveCounts.set(category, values.length);
    if (values.length >= model.category_min_live) {
      const m = median(values);
      if (m !== null) byCategory.set(category, clampMultiple(m, model));
    }
  }
  return { overall: clampMultiple(overall, model), byCategory, liveCounts, overallLive: live.length };
}

/** The multiple one protocol is scored with: its category's, or the overall median when its category
 *  holds too few live protocols to speak for itself. */
export function categoryMultipleFor(p: SnapshotProtocol, multiples: CategoryMultiples): number {
  return multiples.byCategory.get(p.category ?? '') ?? multiples.overall;
}

/** The breadth multiplier: one step per extra chain, capped. */
export function breadthMultiplier(p: SnapshotProtocol, model: ModelConstants = MODEL): number {
  const extra = Math.min(Math.max(p.chains.length - 1, 0), model.breadth_max_extra);
  return 1 + model.breadth_step * extra;
}

/** The four multipliers and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  multiples: CategoryMultiples,
): { implied: number; categoryMultiple: number; growthPct: number; growthMult: number; maturityMult: number; breadthMult: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const categoryMultiple = categoryMultipleFor(protocol, multiples);
  const breadthMult = breadthMultiplier(protocol, model);
  const implied = Math.max(1, Math.round(protocol.tvl_usd * categoryMultiple * growthMult * maturityMult * breadthMult));
  return { implied, categoryMultiple, growthPct, growthMult, maturityMult, breadthMult, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A whole word wrapped, staked or staking, in any case: a product of a token that already trades. */
const WRAPPED_OR_STAKED = /\b(wrapped|staked|staking)\b/i;

/** A name that begins with an exchange's name: the exchange's own product, not a pre-token protocol. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Categories the board never ranks: exchanges, bridges, and staked or restaked products of a token
 *  that already trades. */
const EXCLUDED_CATEGORIES = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange or a bridge, not a
 *  wrapped or staked product, not a versioned pool, and not an exchange's own product. */
export function isRankable(p: SnapshotProtocol): boolean {
  return (
    isPreToken(p) &&
    !EXCLUDED_CATEGORIES.has(p.category ?? '') &&
    !VERSIONED.test(p.name) &&
    !WRAPPED_OR_STAKED.test(p.name) &&
    !EXCHANGE_PREFIX.test(p.name)
  );
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The headline sentence's figures: how many watchlist slugs, how many rows, how many live protocols. */
export interface BoardSummary {
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const multiples = categoryMultiples(snapshot, model);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries (it cannot, but the
  // board's coverage is the gate's row and is never gambled on a missing record).
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: pre-token protocols below the watchlist floor, by TVL, capped. Never a replacement
  // for a watchlist row: a chosen protocol stays chosen.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, model, multiples);
    return { p, ...v };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      // Full precision, never rounded: the page recomputes the implied value from these very
      // factors, and a rounded factor would move the product by thousands of dollars.
      category_multiple: s.categoryMultiple,
      growth_pct: s.growthPct,
      growth_multiplier: s.growthMult,
      maturity_multiplier: s.maturityMult,
      breadth_multiplier: s.breadthMult,
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The kind of farming a category calls for, from the category name alone. */
export type CategoryKind =
  | 'lending'
  | 'cdp'
  | 'collateral'
  | 'dex'
  | 'yield'
  | 'bridge'
  | 'staking'
  | 'derivatives'
  | 'prediction'
  | 'curator'
  | 'rwa'
  | 'insurance'
  | 'basis'
  | 'payments'
  | 'chain'
  | 'stable'
  | 'other';

export function categoryKind(p: SnapshotProtocol): CategoryKind {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('curator') || c.includes('allocator')) return 'curator';
  if (c.includes('basis')) return 'basis';
  if (c.includes('restak') || c.includes('staking')) return 'staking';
  if (c.includes('cdp')) return 'cdp';
  if (c.includes('collateral')) return 'collateral';
  if (c.includes('lend')) return 'lending';
  if (c.includes('dex') || c.includes('leveraged')) return 'dex';
  if (c.includes('yield')) return 'yield';
  if (c.includes('bridge')) return 'bridge';
  if (c.includes('perpetual') || c.includes('derivative')) return 'derivatives';
  if (c.includes('prediction')) return 'prediction';
  if (c.includes('rwa')) return 'rwa';
  if (c.includes('insurance')) return 'insurance';
  if (c.includes('payment') || c.includes('card')) return 'payments';
  if (c === 'chain') return 'chain';
  if (c.includes('stable')) return 'stable';
  return 'other';
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const name = p.name;
  switch (categoryKind(p)) {
    case 'lending':
      return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
    case 'cdp':
      return `Lock $${capital} of collateral in ${name} on ${chain}, mint a small amount of its stable asset against it, and keep the vault open.`;
    case 'collateral':
      return `Supply $${capital} of collateral to ${name} on ${chain}, borrow a small amount against it, and keep the loan healthy.`;
    case 'dex':
      return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
    case 'yield':
      return `Deposit $${capital} into ${name}'s highest-yield vault on ${chain} and keep the shares.`;
    case 'bridge':
      return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
    case 'staking':
      return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
    case 'derivatives':
      return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
    case 'prediction':
      return `Fund $${capital} and place one market position on ${name}.`;
    case 'curator':
      return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
    case 'rwa':
      return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
    case 'insurance':
      return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
    case 'basis':
      return `Deposit $${capital} of USDC into ${name}'s basis vault on ${chain} and hold the delta-neutral position.`;
    case 'payments':
      return `Route $${capital} through ${name} on ${chain} and keep the account active for the next payment.`;
    case 'chain':
      return `Bridge $${capital} to ${name} and use one of its native apps so the wallet is active on the chain.`;
    case 'stable':
      return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
    default:
      return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
  }
}

/** The category's second, different qualifying action: a farmer who only ever does one thing looks
 *  like a bot. It must differ from the first action and from the weekly repeat. */
function secondActionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const name = p.name;
  switch (categoryKind(p)) {
    case 'lending':
      return `Supply a second, smaller deposit to a different lending market on ${name}, so the wallet shows activity in more than one pool.`;
    case 'cdp':
      return `Deposit a second collateral type into the ${name} vault, or open a second small vault, so the account shows more than one collateral position.`;
    case 'collateral':
      return `Supply a second collateral asset to ${name}, so the account holds more than one collateral type.`;
    case 'dex':
      return `Swap a small amount through a second pool on ${name}, so the wallet shows trading in more than one pair.`;
    case 'yield':
      return `Deposit a small amount into a second vault on ${name}, so the account holds more than one vault share.`;
    case 'bridge':
      return `Use the bridged funds in a second app on the destination chain, so the wallet shows activity beyond the bridge itself.`;
    case 'staking':
      return `Delegate a small amount to a second validator or staking pool through ${name}.`;
    case 'derivatives':
      return `Open a second, smaller hedge in a different market on ${name}, so the account shows more than one position.`;
    case 'prediction':
      return `Place a small position on a second market on ${name}, so the account shows activity in more than one market.`;
    case 'curator':
      return `Vote on the vault's latest allocation proposal, or review and approve its new strategy, so the account shows governance activity.`;
    case 'rwa':
      return `Redeem a small part of the ${name} yield asset and mint it again, so the account shows a full mint-redeem cycle.`;
    case 'insurance':
      return `Buy a second, smaller cover for a different risk on ${name}.`;
    case 'basis':
      return `Deposit a small amount into ${name}'s second basis vault or a different strategy on the protocol.`;
    case 'payments':
      return `Set up a recurring payment or a second payment route through ${name}.`;
    case 'chain':
      return `Use a second native app on ${name}, so the wallet shows activity in more than one app.`;
    case 'stable':
      return `Redeem a small amount of the stable asset and mint it again, so the account shows a full cycle.`;
    default:
      return `Make a second, different on-chain action in the same app, such as a swap, a vote or a claim.`;
  }
}

/** The category's weekly action: the repeat that keeps the account counted. */
function weeklyActionFor(p: SnapshotProtocol): string {
  switch (categoryKind(p)) {
    case 'lending':
      return `Borrow a small amount against the position and repay it the same week so the account shows borrowing activity.`;
    case 'cdp':
      return `Adjust the vault once a week, minting or repaying a small amount so the account shows active management.`;
    case 'collateral':
      return `Top up the collateral or repay a little of the loan each week so the account shows active borrowing.`;
    case 'dex':
      return `Swap a small amount in the pool and add a little more liquidity so the account shows trading and LP activity.`;
    case 'yield':
      return `Claim any yield and compound it back into the vault each week so the account shows compounding.`;
    case 'bridge':
      return `Bridge a small amount back or onward through the protocol each week so the account shows repeated bridging.`;
    case 'staking':
      return `Claim any staking reward and restake it each week so the account shows compounding.`;
    case 'derivatives':
      return `Open and close one small hedged trade each week so the account shows trading activity.`;
    case 'prediction':
      return `Place one more small market position each week so the account shows repeated prediction activity.`;
    case 'curator':
      return `Deposit a small top-up into the vault each week so the account shows repeated allocation.`;
    case 'rwa':
      return `Buy a small top-up of the yield asset each week so the account shows repeated minting.`;
    case 'insurance':
      return `Keep the policy active and top it up when it nears expiry so the account shows continuous cover.`;
    case 'basis':
      return `Rebalance the basis position once a week so the account shows active management.`;
    case 'payments':
      return `Make one more payment through the protocol each week so the account shows repeated use.`;
    case 'chain':
      return `Use one native app on the chain each week so the account shows on-chain activity.`;
    case 'stable':
      return `Mint or redeem a small amount of the stable asset each week so the account shows repeated use.`;
    default:
      return `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`;
  }
}

/**
 * A protocol's farm plan: eight steps, each an action with a cost and a time. The plan is derived from
 * the protocol's own record (category, chains, TVL, age), never from a hand-written list of names.
 * Step 3 is a second, different qualifying action (not a repeat of step 2); step 6 is the
 * test-withdrawal that proves the exit works before the rest is moved.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: secondActionFor(p, capital, chain),
      cost: 'about $2 of gas',
      time: '10 minutes',
    },
    {
      text: weeklyActionFor(p),
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Withdraw a small test amount first and confirm it lands before withdrawing the rest; use only the protocol's own site and never pay anyone to claim.`,
      cost: 'gas of one test withdrawal',
      time: '10 minutes',
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    category_multiple: row.model.category_multiple,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    breadth_multiplier: row.model.breadth_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const multiples = categoryMultiples(snapshot, model);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const category_multiples: Record<string, number> = {};
  for (const [category, value] of [...multiples.byCategory.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    category_multiples[category] = value;
  }
  const category_counts: Record<string, number> = {};
  for (const [category, count] of [...multiples.liveCounts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    category_counts[category] = count;
  }
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    watchlist: [...snapshot.watchlist],
    overall_multiple: multiples.overall,
    category_multiples,
    category_counts,
    overall_live: multiples.overallLive,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
