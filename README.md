# Pons Bot

Pons Bot brings Robinhood Chain wallets and Pons launches directly to X. Mention [@Ponsbotfamily](https://x.com/Ponsbotfamily) in a post, describe what you want in ordinary language, and receive a confirmation when it is complete. New X launches use Pons V3 instant pools; existing tokens and previously prepared requests retain their original protocol and fee infrastructure.

## What you can do

- Claim your personal Robinhood Chain wallet and retrieve the same address anytime.
- View your ETH and token holdings on a public Pons Bot wallet page.
- Buy and sell supported tokens with dollar, ETH, token, percentage, or paired-asset amounts where applicable.
- Send ETH or tokens to a wallet address or another X user.
- Buy a token and send the purchased amount to someone in one request.
- Burn tokens by amount or percentage.
- Launch tokens on Pons with optional artwork, description, website, X account, Telegram link, pairing asset, developer buy, holder fee sharing, or a creator-share buyback-and-burn percentage.
- Collect creator fees through the automated fee infrastructure and manage Delta Liquidity positions and LP fees.

## Example posts

```text
@Ponsbotfamily what's my wallet?
@Ponsbotfamily show my balance
@Ponsbotfamily buy $25 of PONSBOT
@Ponsbotfamily send 25 PONSBOT to @user
@Ponsbotfamily buy $100 of PONSBOT and send it to @user
@Ponsbotfamily launch Pons Bot ticker $PONSBOT, pair with MSFT, dev buy $100 of MSFT
@Ponsbotfamily claim my fees for $PONSBOT
```

## Launching on Pons

Token launches are available through X. Include a name and ticker, or give a ticker alone to use it as the name too. Other launch details are optional. New V3 launches create a locked Uniswap V4 position immediately, without a bonding-curve graduation step. Their contract addresses need not have the older `b07` suffix. The Pons fee is checked live, with gas simulated separately.

Supported pairing assets are maintained in `lib/pons-pair-catalog.json` and published in the website guide and help replies. Approval is checked against the selected factory before launching; catalog membership alone is not proof of live approval. ETH is the default. Existing V1/V2 tokens continue using their own contracts and routes.

When a non-ETH pairing asset is selected, the developer buy is made in that paired asset. You can provide an exact asset amount, such as `dev buy 2 MSFT`, or a dollar or ETH amount that Pons Bot converts into the paired asset before launching.

Learn more on the [How It Works](https://www.ponsbot.family/how-it-works) page.
