# Bot Yard routine cadence

Routine autonomous activity now runs twice as often as the reduced cadence
(one-third of the original frequency):

| Work | Previous | New |
| --- | --- | --- |
| Thoughts | 3 hours | 90 minutes |
| Trade decisions | 4.5 hours | 135 minutes |
| Cycle jitter | +/- 6–12 minutes | +/- 3–6 minutes |
| Initial slots | 6–30 minutes | 3–15 minutes |
| Worker dispatch | 6 minutes | 3 minutes |
| Canonical position writes and browser position reads | 1 minute | 30 seconds |
| Browser log/holdings refresh | 3 minutes | 90 seconds |
| P&L worker dispatch | 20 minutes | 10 minutes |
| Per-bot routine P&L refresh | 100 minutes | 50 minutes |
| P&L retry | 20 minutes | 10 minutes |
| Independent wallet balance refresh | Trade/accounting-dependent | Every 20–25 minutes, plus bounded request time |

Initial and subsequent due slots can run later by up to one dispatcher interval.
Already persisted due slots are not rewritten; after the next cycle completes,
the new schedule applies. Missed slots are skipped, not replayed in a burst.
Manual check-ins, withdrawals, sells, execution leases, receipt polling, and
transaction recovery retain their existing behavior. Visual walking stays smooth
locally without increasing server writes.

Balance refresh has its own five-minute dispatcher and does not wait for a
thought, trade, page visit or accounting backlog. It checks every ready live bot
(including paused bots), staggering up to 100 wallets by one second each. A
successful read is normally available within 30 minutes of the previous one.
Fresh balances from trades/check-ins skip redundant background requests.
Failed, stale or incomplete reads retain the last verified inventory and retry
at the next dispatch; provider outages can delay successful refreshes. This is
read-only maintenance, not permission to sign, trade or move funds.

P&L's bounded last-verified valuation/reference window remains 200 minutes so
the transition does not invalidate retained values. This does not relax fresh-price checks for trades or introduce
estimated purchase costs. Daily P&L uses the nearest retained reference at or
before the rolling boundary and is approximate at this sampling frequency.

## Unidentified holdings

Bot Yard, bot wallet pages, owner holdings, and X bot check-ins hide holding rows
without a meaningful symbol and verified decimals. They do not display raw base
units as balances or substitute abbreviated contract addresses as token names.
Stored inventory and accounting remain intact; no asset is sold, burned, or
transferred by this presentation filter. Identified Unicode tickers remain valid.

## Trading P&L scope

Unrealized P&L values only open lots established by audited bot trades. Untraded
wallet tokens (airdrops, unsolicited deposits, unrelated reserves and residues
of already closed positions) neither enter profit/loss nor trigger price lookup
or missing-cost checks. Inventory remains separate and unchanged. A P&L-only
balance read must never replace the complete wallet holdings snapshot.

Actual purchases, including positions that have fallen below the trading dust
threshold, retain their costs and losses. Missing prices, unknown historical
purchase costs and unexplained balance changes in those real positions are
still unknown, not zero. Excluding unrelated tokens does not repair incomplete
historical realized cost basis or fabricate a rolling daily reference.
