# Token Radar

![Token Radar](https://make.fun/badge/token-radar-01.svg)
![Rank](https://make.fun/badge/token-radar-01/adzinsyariif/token-radar-1208/rank.svg)
![Reward](https://make.fun/badge/token-radar-01/adzinsyariif/token-radar-1208/reward.svg)

A launch radar for the protocols that record no token yet. It reads the
sealed DefiLlama snapshot (758 protocols, fetched 2026-11-14), ranks the 198
genuine pre-token protocols by what their launch would be worth, and gives
every one a five-step farm plan with costs and times.

**How a rank is priced:** implied value = TVL × category multiple × growth
× maturity × breadth. The multiple is the median market-cap-to-TVL ratio of
the token-bearing protocols in the same category, read from the snapshot —
never a hardcoded name. Growth comes from the 7-day TVL change (clamped to
−30%…+60%, half weight); maturity adds up to +25% for two years tracked with
no token recorded; breadth adds +2% per extra chain, up to +8%.

The board covers the whole 40-protocol watchlist (TVL ≥ $50,000,000, no token
recorded, no wrapped, staked or bridged product) plus every genuine pre-token
protocol below the floor. The 416 protocols whose token already trades are set
aside, never ranked. Rank 1 is Steakhouse Financial at $745,897,750 implied;
the board's total implied value is $5,427,258,821.

**The dashboard** (`dashboard/`) is a static page with no network: a sortable,
filterable board, a detail view per protocol with the full value-model
breakdown, and the farm steps. It loads its data from `data.js`, written by
the program beside the page.

**Run it** (Node 22, standard library only):

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json
```

That writes `out/board.json`, `out/data.js`, `out/dashboard/`,
`out/screenshots/` and `out/dossier.json`. The run is deterministic: the same
snapshot always writes the same bytes.

Nothing here predicts whether or when a token is issued. A protocol
*records* no token, which is what the snapshot says — not proof it has none —
and no farm step guarantees any distribution.
