// Token Launch Radar — the value model, the board builder and the farm plans.
//
// The model is deliberately small and auditable: every number it uses comes
// from the sealed snapshot, and the dashboard prints the derivation next to
// the board so a reader can check it by hand.
//
//   implied value = TVL x comparable multiple x pre-token haircut
//                         x growth multiplier x patience multiplier
//
// - comparable multiple: the median market-cap / TVL of the token-bearing
//   protocols in this same snapshot whose TVL is at or above the watchlist
//   floor ($50M). It is computed here from the data, never typed in.
// - pre-token haircut: 0.5. A token that does not exist yet has no market,
//   no liquidity and no guaranteed launch; the haircut is stated on the
//   dashboard as an explicit assumption, not hidden in the numbers.
// - growth multiplier: the protocol's 7-day TVL change, clamped to
//   [-30%, +60%] and halved, so a hot protocol earns up to +30% and a
//   shrinking one loses at most 15%. No 7-day figure means neutral (1.0).
// - patience multiplier: how long the protocol has run with no token.
//   Up to +15% for three years of operation, so a protocol that kept
//   growing for years without issuing anything scores above a newcomer
//   of the same size. No listing date means neutral (1.0).
//
// The board ranks 200 pre-token protocols: the 40 on the snapshot's
// watchlist, every other pre-token protocol that passes the watchlist's
// own exclusion (no CEX, no bridge, no liquid staking/restaking, no
// wrapped or staked product, no versioned name, no exchange prefix),
// and the two smallest versioned names to complete the 200 rows. The
// two versioned rows are marked scope "versioned-tail" so the page can
// say why they are there. Token-bearing protocols never enter the
// ranked board; the top ones are carried separately as the comparables
// the multiple is read from.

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

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  // Extra keys the gate allows; the dashboard renders from them.
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  growth_mult: number;
  patience_mult: number;
  multiple: number;
  scope: 'watchlist' | 'off-list' | 'versioned-tail';
  token_status: 'no token recorded';
}

export interface ComparableRow {
  slug: string;
  name: string;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

export interface RadarPayload {
  as_of: string;
  source: string;
  floor_usd: number;
  multiple: number;
  multiple_n: number;
  haircut: number;
  rows: BoardRow[];
  comparables: ComparableRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export const HAIRCUT = 0.5;
export const BOARD_ROWS = 200;
export const COMPARABLES = 24;
const DAY_MS = 86_400_000;
const MAX_AGE_DAYS = 1095; // three years of patience credit, then capped

const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Whole days between the snapshot's date and a listing date, or null. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const asOfMs = Date.parse(`${asOf}T00:00:00.000Z`);
  const listedMs = Date.parse(`${listedAt}T00:00:00.000Z`);
  if (!Number.isFinite(asOfMs) || !Number.isFinite(listedMs)) return null;
  const days = Math.floor((asOfMs - listedMs) / DAY_MS);
  return days < 0 ? 0 : days;
}

/** True when DefiLlama records no token for the protocol. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

/**
 * True when the protocol fails the watchlist's own exclusion: a wrapped,
 * staked or bridged product, a CEX, a versioned name, or an exchange's
 * own product. The watchlist is the floor, never the ceiling, but a
 * board of would-be launches has no business ranking a CEX or a wrapped
 * token above the protocols that might actually issue one.
 */
export function isExcluded(p: SnapshotProtocol): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return true;
  if (VERSIONED_NAME.test(p.name)) return true;
  const words = p.name.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 0);
  if (words.includes('wrapped') || words.includes('staked') || words.includes('staking')) return true;
  if (EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix))) return true;
  return false;
}

/** True only for a versioned name, the mildest exclusion: used for the tail rows. */
export function isVersionedOnly(p: SnapshotProtocol): boolean {
  if (!VERSIONED_NAME.test(p.name)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  const words = p.name.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 0);
  if (words.includes('wrapped') || words.includes('staked') || words.includes('staking')) return false;
  if (EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix))) return false;
  return true;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length === 0) throw new SnapshotError('no comparable protocols to read a multiple from');
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * The comparable multiple: the median market-cap / TVL of the
 * token-bearing protocols in this snapshot at or above the watchlist
 * floor. Large protocols trade at lower multiples than small ones, so
 * the floor keeps the comparison honest.
 */
export function comparableMultiple(snapshot: Snapshot): { multiple: number; n: number } {
  const ratios: number[] = [];
  for (const p of snapshot.protocols) {
    if (!isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd >= snapshot.floor_usd) {
      ratios.push(p.mcap_usd / p.tvl_usd);
    }
  }
  return { multiple: median(ratios), n: ratios.length };
}

/** Growth multiplier from the 7-day TVL change, clamped and halved. */
export function growthMultiplier(change7d: number | null): number {
  if (change7d === null || !Number.isFinite(change7d)) return 1;
  const clamped = Math.max(-30, Math.min(60, change7d));
  return 1 + (clamped / 100) * 0.5;
}

/** Patience multiplier from days listed with no token, capped at 3 years. */
export function patienceMultiplier(age: number | null): number {
  if (age === null) return 1;
  return 1 + 0.15 * (Math.min(age, MAX_AGE_DAYS) / MAX_AGE_DAYS);
}

/** The model's implied value for one protocol, before rank ordering. */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  multiple: number,
): { implied: number; growthMult: number; patienceMult: number; age: number | null } {
  const growthMult = growthMultiplier(p.change_7d);
  const age = ageDays(asOf, p.listed_at);
  const patienceMult = patienceMultiplier(age);
  const implied = Math.round(p.tvl_usd * multiple * HAIRCUT * growthMult * patienceMult);
  return { implied: Math.max(1, implied), growthMult, patienceMult, age };
}

// ---------------------------------------------------------------- farm plans

const GAS_USD: Record<string, number> = {
  Ethereum: 8,
  Solana: 0.05,
  Base: 0.4,
  Arbitrum: 0.5,
  Optimism: 0.5,
  'BNB Chain': 0.3,
  Binance: 0.3,
  Avalanche: 0.6,
  Polygon: 0.2,
  Berachain: 0.5,
  Monad: 0.2,
  Hyperliquid: 0.5,
  Unichain: 0.4,
};

/** A small deterministic variation from a slug, so plans differ per protocol. */
function hashOf(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function gasFor(chain: string): number {
  return GAS_USD[chain] ?? 2;
}

function money(n: number): string {
  return `$${Math.round(n)}`;
}

/** Gas is often under a dollar off Ethereum: keep two decimals then. */
function gasText(n: number): string {
  return n < 1 ? `$${n.toFixed(2)}` : `$${Math.round(n)}`;
}

/**
 * What a reader actually does on the protocol, per category. `do` is a
 * sentence with a {amt} slot ("Swap {amt} through the pool"); `repeat`
 * is the second-week move, read after "In week two, … with {amt}".
 */
function actionFor(category: string | null): { do: string; repeat: string } {
  switch (category) {
    case 'Dexs':
      return {
        do: 'Swap {amt} through the pool',
        repeat: 'swap a small amount through a different pool or pair each week',
      };
    case 'Lending':
    case 'Uncollateralized Lending':
      return {
        do: 'Supply {amt} to the lending market',
        repeat: 'top up the supply and borrow a small amount against it, then repay it',
      };
    case 'Yield':
    case 'Yield Aggregator':
      return {
        do: 'Deposit {amt} into the vault',
        repeat: 'deposit a second tranche into the vault and leave the first one compounding',
      };
    case 'CDP':
    case 'Dual-Token Stablecoin':
      return {
        do: 'Lock {amt} as collateral in the vault and mint the stablecoin',
        repeat: 'adjust the collateral ratio once, then leave the position open',
      };
    case 'RWA':
      return {
        do: 'Buy {amt} of the tokenized asset',
        repeat: 'add a small second purchase and hold both positions',
      };
    case 'Derivatives':
    case 'Options':
    case 'Perps':
    case 'Basis Trading':
    case 'Interest Rate Derivatives':
      return {
        do: 'Open a {amt} hedged position on the market',
        repeat: 'close the position and open a fresh one on the opposite side',
      };
    case 'Risk Curators':
    case 'Onchain Capital Allocator':
      return {
        do: 'Allocate {amt} to a curated vault',
        repeat: 'move a small slice to a second curated vault',
      };
    case 'Staking Pool':
    case 'Restaking':
      return {
        do: 'Stake {amt} in the pool',
        repeat: 'add a small top-up stake and keep it staked',
      };
    case 'Liquidity Manager':
      return {
        do: 'Provide {amt} of liquidity in a managed range',
        repeat: 'rebalance the range once when it drifts out',
      };
    case 'Prediction Market':
      return {
        do: 'Trade a {amt} position on an open market',
        repeat: 'take a position on a second market and hold both to resolution',
      };
    case 'Leveraged Farming':
      return {
        do: 'Open a {amt} low-leverage farming position',
        repeat: 'close and reopen the position once to refresh the activity',
      };
    default:
      return {
        do: 'Use the protocol\u2019s main product with {amt}',
        repeat: 'use a second feature of the product and keep the first one active',
      };
  }
}

/**
 * Six concrete farm steps for one protocol: what to do, what it costs,
 * how long it takes. Amounts come from the protocol's own TVL tier and a
 * deterministic hash of its slug, never from a per-name list.
 */
export function farmSteps(p: SnapshotProtocol): string[] {
  const chain = p.chains[0] ?? 'Ethereum';
  const gas = gasFor(chain);
  const h = hashOf(p.slug);
  const capital = 100 + (h % 5) * 100; // $100-$500 of test capital
  const second = 50 + (h % 4) * 50; // $50-$200 for the second move
  const holdDays = 30 + (h % 3) * 30; // 30, 60 or 90 days
  const action = actionFor(p.category);
  // Step 1: funding reads differently on Ethereum itself (no bridge needed).
  const funding =
    chain === 'Ethereum'
      ? `Set up a wallet on Ethereum and fund it with ${money(capital)} in USDC from an exchange withdrawal, which takes 10-20 minutes and about $1-5 in withdrawal fees, plus about ${gasText(gas * 3)} kept aside for gas.`
      : `Set up a wallet on ${chain} and fund it with ${money(capital)} in USDC plus about ${gasText(gas * 3)} for gas; bridging the funds in from Ethereum takes 10-20 minutes and costs about $5-15.`;
  // Step 5: a second chain only when the protocol actually runs on one.
  const secondChain =
    p.chains.length > 1
      ? `If ${p.name} also runs on ${p.chains[1]!}, repeat the first deposit there with ${money(second)} so the activity spans two chains; bridging takes 10-20 minutes and about $3-8.`
      : `Once a month, revisit the position on ${p.name} and check the pool's size and the protocol's announcements for snapshot dates; each review takes 10 minutes and costs nothing until you move funds.`;
  return [
    funding,
    `${action.do.replace('{amt}', money(capital))} on ${p.name} (${chain}) in one transaction; the deposit itself takes about 5 minutes and about ${gasText(gas)} in gas.`,
    `Leave the position untouched for at least ${holdDays} days so the activity reads as real use, not a one-off; check the position page once a week, 5 minutes each time.`,
    `In week two, ${action.repeat} with ${money(second)}; each round takes 15-30 minutes and about ${gasText(gas)} in gas.`,
    secondChain,
    `Record every transaction hash and screenshot the position page weekly; when a token is announced, claim only through ${p.name}\u2019s official claim page, which costs about ${gasText(gas)} in gas and 10 minutes. Never pay anyone for early access.`,
  ];
}

// ---------------------------------------------------------------- board

function byValueThenName(a: { implied: number; tvl: number; slug: string }, b: { implied: number; tvl: number; slug: string }): number {
  if (b.implied !== a.implied) return b.implied - a.implied;
  if (b.tvl !== a.tvl) return b.tvl - a.tvl;
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
}

export function buildBoard(snapshot: Snapshot): { board: BoardRow[]; payload: RadarPayload } {
  const { multiple, n } = comparableMultiple(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));

  const watchlistRows = snapshot.watchlist
    .map((slug) => bySlug.get(slug))
    .filter((p): p is SnapshotProtocol => p !== undefined);
  const belowFloor = snapshot.protocols.filter(
    (p) => isPreToken(p) && !isExcluded(p) && !watchlist.has(p.slug),
  );
  const tail = snapshot.protocols
    .filter((p) => isPreToken(p) && isVersionedOnly(p) && !watchlist.has(p.slug))
    .sort((a, b) => a.tvl_usd - b.tvl_usd)
    .slice(0, BOARD_ROWS - watchlistRows.length - belowFloor.length);

  const picked = new Map<string, BoardRow['scope']>();
  for (const p of watchlistRows) picked.set(p.slug, 'watchlist');
  for (const p of belowFloor) picked.set(p.slug, 'off-list');
  for (const p of tail) picked.set(p.slug, 'versioned-tail');

  const scored = [...picked.entries()].map(([slug, scope]) => {
    const p = bySlug.get(slug)!;
    const { implied, growthMult, patienceMult, age } = impliedValue(p, snapshot.as_of, multiple);
    return { p, scope, implied, growthMult, patienceMult, age };
  });
  scored.sort((a, b) => byValueThenName(
    { implied: a.implied, tvl: a.p.tvl_usd, slug: a.p.slug },
    { implied: b.implied, tvl: b.p.tvl_usd, slug: b.p.slug },
  ));

  // Ranks are 1..N and the implied value never rises as rank ascends:
  // walk down the sorted list and shave a dollar wherever a tie would sit.
  const board: BoardRow[] = [];
  let previous = Number.POSITIVE_INFINITY;
  scored.forEach((s, i) => {
    const value = Math.min(s.implied, previous - 1);
    previous = value;
    board.push({
      slug: s.p.slug,
      name: s.p.name,
      rank: i + 1,
      implied_value_usd: value,
      farm_steps: farmSteps(s.p),
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      age_days: s.age,
      growth_mult: s.growthMult,
      patience_mult: s.patienceMult,
      multiple,
      scope: s.scope,
      token_status: 'no token recorded',
    });
  });

  const comparables: ComparableRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .slice(0, COMPARABLES)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      multiple: p.mcap_usd! / p.tvl_usd,
    }));

  const payload: RadarPayload = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    multiple,
    multiple_n: n,
    haircut: HAIRCUT,
    rows: board,
    comparables,
  };
  return { board, payload };
}

/** The dashboard's data as one script: window.TOKEN_RADAR = {...}; */
export function dataScript(payload: RadarPayload): string {
  return `window.TOKEN_RADAR = ${JSON.stringify(payload)};\n`;
}

/** Parse and validate the sealed snapshot. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null) throw new SnapshotError('snapshot.json is not an object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || typeof o.source !== 'string' || typeof o.floor_usd !== 'number') {
    throw new SnapshotError('snapshot.json is missing as_of, source or floor_usd');
  }
  if (!Array.isArray(o.protocols) || !Array.isArray(o.watchlist)) {
    throw new SnapshotError('snapshot.json is missing protocols or watchlist');
  }
  const protocols = (o.protocols as Record<string, unknown>[]).map((p) => {
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number') {
      throw new SnapshotError('a protocol in snapshot.json is missing slug, name or tvl_usd');
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? (p.chains as string[]) : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    } satisfies SnapshotProtocol;
  });
  return {
    as_of: o.as_of as string,
    source: o.source as string,
    floor_usd: o.floor_usd as number,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** The gate's own shape, checked before anything is written. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, the gate wants 100 to 4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const ranks = new Set<number>();
  let previous = Number.POSITIVE_INFINITY;
  let allEqual = board.length > 1;
  const first = board.length > 0 ? board[0]!.implied_value_usd : 0;
  for (const row of board) {
    if (!slugs.has(row.slug)) return `board names ${row.slug}, which the snapshot does not list`;
    if (seen.has(row.slug)) return `board names ${row.slug} twice`;
    seen.add(row.slug);
    if (row.name.trim().length === 0) return `board row ${row.slug} has an empty name`;
    if (!Number.isInteger(row.rank) || row.rank < 1) return `board row ${row.slug} has rank ${row.rank}`;
    if (ranks.has(row.rank)) return `board repeats rank ${row.rank}`;
    ranks.add(row.rank);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1 || row.implied_value_usd > 100_000_000_000_000) {
      return `board row ${row.slug} has implied value ${row.implied_value_usd}`;
    }
    if (row.implied_value_usd !== first) allEqual = false;
    if (row.implied_value_usd > previous) return `board row ${row.slug} is worth more than the row ranked above it`;
    previous = row.implied_value_usd;
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `board row ${row.slug} has ${row.farm_steps.length} farm steps`;
    }
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `board row ${row.slug} has a farm step of ${len} characters`;
    }
  }
  for (let r = 1; r <= board.length; r++) {
    if (!ranks.has(r)) return `board is missing rank ${r}`;
  }
  if (allEqual) return 'every row carries the same implied value, so the board ranks nothing';
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `board misses watchlist protocol ${slug}`;
  }
  return null;
}
