// Token Radar: the value model and farm plans for token-radar-01.
//
// Everything here is derived from the sealed snapshot alone. No protocol
// name is hardcoded anywhere in the ranking: a protocol's place comes from
// its own TVL, its seven-day TVL change, how long DefiLlama has tracked it
// with no token recorded, and how many chains it runs on, priced against
// the market caps of token-bearing protocols in its own category.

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ScoredRow {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  multiple: number;
  growth_factor: number;
  maturity_factor: number;
  breadth_factor: number;
  implied_value_usd: number;
  rank: number;
  farm_steps: string[];
}

export interface RadarBuild {
  rows: ScoredRow[];
  as_of: string;
  floor_usd: number;
  watchlist_size: number;
  candidates: number;
  token_bearing: number;
  excluded_products: number;
  total_implied_usd: number;
  overall_multiple: number;
  multiples: Record<string, number>;
}

const DAY_MS = 86_400_000;

// Categories whose protocols are a wrapped, staked or bridged product of a
// token that already trades, not a protocol still waiting on a launch.
const PRODUCT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** True when the protocol records no token at all in the snapshot. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

/**
 * True when the protocol looks like a wrapped, staked or bridged product of
 * a token that already trades, or a versioned copy of another protocol.
 * Mirrors the watchlist rule, using only the snapshot's ten fields.
 */
export function isProductOrVersion(p: SnapshotProtocol): boolean {
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return true;
  if (VERSION_SUFFIX.test(p.name)) return true;
  if (WRAPPED_WORD.test(p.name)) return true;
  if (EXCHANGE_PREFIX.test(p.name)) return true;
  return false;
}

/** Whole days between two YYYY-MM-DD dates, or null when either is missing. */
function ageDays(from: string | null, asOf: string): number | null {
  if (from === null) return null;
  const ms = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.floor(ms / DAY_MS);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * The pricing multiple for a category: the median market-cap-to-TVL ratio
 * of the token-bearing protocols in that category, read from the snapshot.
 * Categories with fewer than two token-bearing comparables fall back to the
 * whole-snapshot median. Clamped to [0.02, 1.50] so one outlier cannot set
 * the price for a whole category.
 */
export function categoryMultiples(protocols: SnapshotProtocol[]): {
  byCategory: Record<string, number>;
  overall: number;
} {
  const ratiosByCategory = new Map<string, number[]>();
  const allRatios: number[] = [];
  for (const p of protocols) {
    if (p.gecko_id === null || p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    allRatios.push(ratio);
    const key = p.category ?? 'Uncategorised';
    const list = ratiosByCategory.get(key) ?? [];
    list.push(ratio);
    ratiosByCategory.set(key, list);
  }
  const overall = clamp(median(allRatios), 0.02, 1.5);
  const byCategory: Record<string, number> = {};
  for (const [key, list] of ratiosByCategory) {
    byCategory[key] = list.length >= 2 ? clamp(median(list), 0.02, 1.5) : overall;
  }
  return { byCategory, overall };
}

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/**
 * The implied value of a launch, in whole dollars:
 *   TVL x category multiple x growth x maturity x breadth
 * - growth: the 7-day TVL change, clamped to [-30%, +60%], worth half its
 *   size (a protocol growing 60% in a week prices 30% above its TVL base).
 * - maturity: up to +25% for two years tracked with no token recorded; a
 *   protocol that has run that long without launching is the most overdue.
 * - breadth: +2% per extra chain, up to +8% for five or more chains.
 */
export function impliedValue(
  p: SnapshotProtocol,
  multiple: number,
  asOf: string,
): { value: number; growth: number; maturity: number; breadth: number; age: number | null } {
  const change = p.change_7d === null ? 0 : clamp(p.change_7d, -30, 60);
  const growth = 1 + change / 200;
  const age = ageDays(p.listed_at, asOf);
  const maturity = age === null ? 1 : 1 + (Math.min(age, 730) / 730) * 0.25;
  const breadth = 1 + Math.min(Math.max(p.chains.length - 1, 0), 4) * 0.02;
  const value = Math.max(1, Math.round(p.tvl_usd * multiple * growth * maturity * breadth));
  return { value, growth, maturity, breadth, age };
}

/** Parse and lightly validate the sealed snapshot. Throws on bad shape. */
export function parseSnapshot(text: string): Snapshot {
  const data = JSON.parse(text) as Partial<Snapshot>;
  if (typeof data.as_of !== 'string' || !Array.isArray(data.protocols) || !Array.isArray(data.watchlist)) {
    throw new Error('snapshot: expected as_of, protocols[] and watchlist[]');
  }
  for (const p of data.protocols) {
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number') {
      throw new Error('snapshot: a protocol is missing slug, name or tvl_usd');
    }
  }
  return data as Snapshot;
}

// ---------------------------------------------------------------- farm plans

function money(low: number, high: number): string {
  return `$${low}–$${high}`;
}

type PlanFn = (name: string, chain: string, chain2: string, tvl: string) => string[];

const PLANS: Record<string, PlanFn> = {
  Lending: (name, chain) => [
    `Set up a wallet on ${chain} and fund it with ${money(100, 300)} in USDC plus ${money(5, 10)} of gas token; bridging in takes 10–20 minutes and costs about ${money(1, 5)}.`,
    `Supply ${money(50, 200)} of USDC into ${name} on ${chain} and leave it earning for at least 4 weeks; the deposit costs roughly ${money(0.5, 3)} in gas and starts your usage history.`,
    `Borrow ${money(20, 80)} against the supply once, then repay it within a week, so the position shows both sides of the market; each borrow and repay costs about ${money(0.5, 3)} in gas.`,
    `Top the supply up by ${money(25, 50)} every 2 weeks and keep the position open for 2–3 months; a quiet, long-lived lender position is what most retroactive distributions have rewarded.`,
    `Check the position weekly (5 minutes), screenshot your supplied balance monthly, and withdraw only after the farm window ends; exiting early forfeits the streak the plan is building.`,
  ],
  Dexs: (name, chain) => [
    `Set up a wallet on ${chain} and fund it with ${money(100, 300)} in USDC plus ${money(5, 10)} of gas token; bridging in takes 10–20 minutes and costs about ${money(1, 5)}.`,
    `Swap ${money(25, 75)} of USDC for another asset on ${name} on ${chain}, then swap half back a day later; each swap costs about ${money(0.5, 3)} in gas and registers you as an active trader.`,
    `Add ${money(50, 150)} of liquidity to one pool on ${name} and hold the position for at least 4 weeks; providing liquidity costs roughly ${money(1, 5)} in gas plus the pool's own fee.`,
    `Trade at least once a week for 6–8 weeks, varying the pair and the size between ${money(10, 50)}; regular small traders, not one big trade, are the pattern distributions usually reward.`,
    `Keep the liquidity in place for the full window and remove it only after the farm ends; an early exit breaks the position age the plan is building, so check fees weekly (5 minutes).`,
  ],
  Yield: (name, chain) => [
    `Set up a wallet on ${chain} and fund it with ${money(100, 300)} in USDC plus ${money(5, 10)} of gas token; bridging in takes 10–20 minutes and costs about ${money(1, 5)}.`,
    `Deposit ${money(50, 200)} into a ${name} vault on ${chain} and leave it compounding for at least 4 weeks; the deposit costs roughly ${money(0.5, 3)} in gas.`,
    `Add ${money(25, 50)} to the same vault every 2 weeks so the deposit history shows steady use rather than a single one-off; each top-up costs about ${money(0.5, 3)} in gas.`,
    `Try a second vault or strategy on ${name} with ${money(25, 50)} in week 3 to show breadth of use; switching strategies costs one more deposit transaction, about ${money(0.5, 3)}.`,
    `Leave the vaults untouched for 2–3 months, check the balance weekly (5 minutes), and withdraw only after the farm window ends; early exits reset the compounding streak.`,
  ],
  'Risk Curators': (name, chain) => [
    `Set up a wallet on ${chain} and fund it with ${money(200, 500)} in USDC plus ${money(5, 10)} of gas token; bridging in takes 10–20 minutes and costs about ${money(1, 5)}.`,
    `Allocate ${money(100, 300)} to a vault curated by ${name} on ${chain} and hold it for at least 6 weeks; the deposit costs roughly ${money(1, 5)} in gas.`,
    `Split a second ${money(50, 100)} across a different curator vault on the same platform in week 2, so the wallet shows diversified allocation; each extra deposit costs about ${money(1, 5)} in gas.`,
    `Rebalance once a month, moving ${money(25, 50)} between vaults, and keep a written log of each allocation with its date; the log takes 5 minutes and proves a deliberate, lasting position.`,
    `Stay allocated for 2–3 months and check vault performance weekly (5 minutes); curator vaults reward patient capital, so do not chase the highest weekly yield by hopping vaults.`,
  ],
  RWA: (name, chain) => [
    `Set up a wallet on ${chain} and fund it with ${money(200, 500)} in USDC plus ${money(5, 10)} of gas token; bridging in takes 10–20 minutes and costs about ${money(1, 5)}.`,
    `Buy ${money(100, 300)} of a tokenised real-world asset through ${name} on ${chain}; the purchase costs roughly ${money(1, 5)} in gas plus the platform's mint fee, if any.`,
    `Hold the position for at least 6 weeks and collect the yield it pays; RWA positions are slow by design, so patience is the whole strategy and weekly checks take 5 minutes.`,
    `Add ${money(50, 100)} in a second asset class on ${name} in week 3, if one is open to your wallet, to show breadth; some RWA products need identity checks, which take 1–3 days.`,
    `Keep the assets until the farm window ends and record each holding with its date; RWA distributions have historically favoured holders who stayed through a full quarter.`,
  ],
  CDP: (name, chain) => [
    `Set up a wallet on ${chain} and fund it with ${money(200, 500)} in collateral plus ${money(5, 10)} of gas token; bridging in takes 10–20 minutes and costs about ${money(1, 5)}.`,
    `Open a vault on ${name} on ${chain}, lock ${money(100, 300)} of collateral and mint ${money(30, 100)} of its stable asset, keeping the collateral ratio above 200%; opening costs roughly ${money(1, 5)} in gas.`,
    `Use the minted stable asset in a second protocol for a week, then repay it; the round trip costs two transactions of about ${money(0.5, 3)} each and shows the vault being used, not parked.`,
    `Top the collateral up by ${money(25, 50)} in week 3 to keep the ratio healthy if prices move; checking the ratio weekly takes 5 minutes and avoids a liquidation.`,
    `Keep the vault open for 2–3 months, repay the minted amount only after the farm window ends, and keep a log of the vault's open date; long-lived vaults are the positions distributions usually count.`,
  ],
  Derivatives: (name, chain) => [
    `Set up a wallet on ${chain} and fund it with ${money(200, 400)} in USDC plus ${money(5, 10)} of gas token; bridging in takes 10–20 minutes and costs about ${money(1, 5)}.`,
    `Open a small ${money(25, 50)} perpetual position on ${name} on ${chain} at 2x leverage or less, and close it within 2 days; each open and close costs about ${money(0.5, 3)} in gas plus trading fees.`,
    `Trade at least once a week for 6–8 weeks, keeping every position under ${money(25, 50)} and never risking more than 5% of the wallet on one trade; weekly trading takes about 15 minutes.`,
    `Try a second market on ${name} in week 3 with a ${money(10, 25)} position to show breadth; losing trades still count as activity, but size them so a loss never hurts.`,
    `Stop trading for a week before the farm window ends and keep a log of every trade with its date and size; steady, small, regular volume is the pattern that has been rewarded, not one big bet.`,
  ],
  Payments: (name, chain) => [
    `Set up a wallet on ${chain} and fund it with ${money(100, 300)} in USDC plus ${money(5, 10)} of gas token; bridging in takes 10–20 minutes and costs about ${money(1, 5)}.`,
    `Make a first ${money(10, 50)} payment or transfer through ${name} on ${chain} to a second wallet you control; the transfer costs roughly ${money(0.5, 3)} in gas.`,
    `Use ${name} for a real payment at least once a week for 6–8 weeks, varying the amount between ${money(5, 50)}; regular use is the activity a distribution would look for.`,
    `Invite no one and pay no one to use it; only your own genuine payments count, and a second wallet's receipt of ${money(5, 20)} a week is enough to build the history.`,
    `Keep using it through the farm window and export the transaction history monthly (5 minutes); a clean, steady payment record is the whole case for the position.`,
  ],
  Chain: (name, chain) => [
    `Set up a wallet on ${chain} and fund it with ${money(50, 150)} in the chain's gas token plus ${money(50, 100)} in USDC; bridging in takes 10–20 minutes and costs about ${money(1, 5)}.`,
    `Use ${name} for its core function on ${chain} with ${money(25, 50)} at least twice in the first week; each interaction costs roughly ${money(0.5, 3)} in gas.`,
    `Return at least once a week for 6–8 weeks and repeat the core interaction with ${money(10, 50)}; weekly use takes about 10 minutes and builds a steady on-chain record.`,
    `Try a second feature of ${name} in week 3 with ${money(10, 25)} to show breadth of use; new features are often the ones a later distribution checks first.`,
    `Keep the activity going for 2–3 months and export the transaction history monthly (5 minutes); a chain-level protocol rewards wallets that were there before the crowd, so start early and stay regular.`,
  ],
};

const GENERIC_PLAN: PlanFn = (name, chain) => [
  `Set up a wallet on ${chain} and fund it with ${money(100, 300)} in USDC plus ${money(5, 10)} of gas token; bridging in takes 10–20 minutes and costs about ${money(1, 5)}.`,
  `Use ${name} on ${chain} with ${money(50, 150)} in its core function and leave the position open for at least 4 weeks; the first interaction costs roughly ${money(0.5, 3)} in gas.`,
  `Repeat the core interaction once a week for 6–8 weeks with ${money(25, 50)} each time, so the wallet shows steady use rather than a single visit; weekly use takes about 15 minutes.`,
  `Try a second feature of ${name} in week 3 with ${money(25, 50)} to show breadth; a wallet that used two features reads as a real user, not a one-click farmer.`,
  `Keep the position open for 2–3 months, check it weekly (5 minutes), and exit only after the farm window ends; early exits break the usage streak the plan is building.`,
];

/** The farm plan for one protocol: the plan of its category, or the generic plan. */
export function farmPlan(p: SnapshotProtocol): string[] {
  const chain = p.chains[0] ?? 'Ethereum';
  const chain2 = p.chains[1] ?? chain;
  const tvl = `$${Math.round(p.tvl_usd / 1_000_000)}M`;
  // Near-identical categories share one plan: an aggregator farms like yield,
  // a capital allocator like a risk curator, basis trading like derivatives.
  const key =
    p.category === 'Yield Aggregator'
      ? 'Yield'
      : p.category === 'Onchain Capital Allocator'
        ? 'Risk Curators'
        : p.category === 'Basis Trading' ||
            p.category === 'Leveraged Farming' ||
            p.category === 'Interest Rate Derivatives'
          ? 'Derivatives'
          : p.category === 'CDP Manager'
            ? 'CDP'
            : p.category ?? '';
  const plan = PLANS[key] ?? GENERIC_PLAN;
  return plan(p.name, chain, chain2, tvl);
}

// ---------------------------------------------------------------- the build

/** Score every genuine pre-token protocol and rank it by implied value. */
export function buildRadar(snapshot: Snapshot): RadarBuild {
  const { byCategory, overall } = categoryMultiples(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);
  const candidates = snapshot.protocols.filter(
    (p) => recordsNoToken(p) && !isProductOrVersion(p),
  );
  const tokenBearing = snapshot.protocols.filter((p) => !recordsNoToken(p)).length;
  const excludedProducts = snapshot.protocols.filter(
    (p) => recordsNoToken(p) && isProductOrVersion(p),
  ).length;

  const scored: ScoredRow[] = candidates.map((p) => {
    const multiple = byCategory[p.category ?? 'Uncategorised'] ?? overall;
    const { value, growth, maturity, breadth, age } = impliedValue(p, multiple, snapshot.as_of);
    return {
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'Uncategorised',
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: age,
      watchlist: watchlist.has(p.slug),
      multiple,
      growth_factor: growth,
      maturity_factor: maturity,
      breadth_factor: breadth,
      implied_value_usd: value,
      rank: 0,
      farm_steps: farmPlan(p),
    };
  });

  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd);
  // Ranks 1..N with implied value never rising as rank ascends.
  for (let i = 0; i < scored.length; i++) {
    const row = scored[i]!;
    if (i > 0 && row.implied_value_usd >= scored[i - 1]!.implied_value_usd) {
      row.implied_value_usd = scored[i - 1]!.implied_value_usd - 1;
    }
    row.rank = i + 1;
  }

  return {
    rows: scored,
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    watchlist_size: snapshot.watchlist.length,
    candidates: candidates.length,
    token_bearing: tokenBearing,
    excluded_products: excludedProducts,
    total_implied_usd: scored.reduce((n, r) => n + r.implied_value_usd, 0),
    overall_multiple: overall,
    multiples: byCategory,
  };
}

/** The gate's own checks on a finished board, as a single message or null. */
export function boardIssue(rows: ScoredRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `board holds ${rows.length} rows, the gate wants 100 to 4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const r of rows) {
    if (!slugs.has(r.slug)) return `board names ${r.slug}, not one of the snapshot's protocols`;
    if (seen.has(r.slug)) return `board names ${r.slug} twice`;
    seen.add(r.slug);
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const step of r.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) return `${r.slug} has a farm step of ${trimmed.length} characters`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `board misses watchlist protocol ${slug}`;
  }
  for (let i = 0; i < rows.length; i++) {
    if (rows[i]!.rank !== i + 1) return `row ${i} has rank ${rows[i]!.rank}, expected ${i + 1}`;
    if (i > 0 && rows[i]!.implied_value_usd > rows[i - 1]!.implied_value_usd) {
      return `implied value rises at rank ${i + 1}`;
    }
  }
  if (rows.length >= 2 && rows.every((r) => r.implied_value_usd === rows[0]!.implied_value_usd)) {
    return 'every implied value is the same: not a ranking';
  }
  return null;
}
