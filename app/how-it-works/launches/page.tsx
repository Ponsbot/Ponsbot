import type { Metadata } from "next";
import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";
import { PUBLISHED_PAIR_LIST } from "@/lib/pair-catalog";

export const metadata: Metadata = {
  title: "How to launch",
  description: "Learn how to launch a token on Pons through Pons Bot.",
  alternates: { canonical: "/how-it-works/launches" },
};

const launchDetails = [
  { title: "Trading starts at launch", body: "New launches create a Uniswap pool with permanently locked liquidity immediately. There is no bonding-curve graduation step for new tokens." },
  { title: "Free launch eligibility", body: "Only verified X accounts can launch. Free launches require an eligible new Pons Bot wallet and available Pons sponsorship. Pons covers its launch fee and the launch gas. If Pons's sponsorship budget is exhausted, your launch uses ETH already in your wallet when it can cover the launch fee and gas. Existing wallets keep their current address and use the funded launch flow. Free launches do not cover later trades, fee claims or other transactions." },
  { title: "Choose a name and ticker", body: "Include a name and ticker for your launch." },
  { title: "Add artwork and details", body: "Attach a PNG, JPEG or WebP under 5 MB for a free launch. Free launches accept names up to 32 characters and tickers up to 10, subject to Pons’s character and byte limits. You can also include a description, website, X profile, and Telegram link. Artwork is optional for funded launches." },
  { title: "Select a paired asset", body: `ETH is the default. Published alternatives are: ${PUBLISHED_PAIR_LIST}.` },
  { title: "Add a developer buy", body: "A dev buy is optional and uses the funded launch flow. Enter it in USD, ETH, or the exact paired asset. Keep enough ETH for the Pons launch fee and gas as well as the purchase. For non-ETH pairs, supported USD and ETH funding is converted to the paired asset before launch." },
  { title: "Choose where creator fees go", body: "Pons-sponsored launches assign creator fees directly to your Pons Bot wallet, without the Pons Bot 5% allocation. To assign fees to an X handle or wallet address, or share fees with holders at launch, use the funded launch flow." },
  { title: "Claim creator fees", body: "For a direct-fee launch, ask “claim creator fees for $TICKER” or use its contract address. Fee claims need ETH for gas. Existing automated-fee tokens keep their current setup: 95% goes to the assigned recipient and 5% buys and burns $PONSBOT. Holder-sharing launches distribute through their holder-fee setup." },
  { title: "Buy back and burn your token", body: "In a funded automated-fee launch, choose a percentage of your creator-fee share to automatically buy back and burn your token. Add “assign 50% of fees to buyback and burn,” or change it later as the current fee owner. This uses your share after the Pons Bot 5% allocation. Assigning fees to another recipient or sharing them with holders is a separate choice." },
];

export default function LaunchGuidePage() {
  return <main><SiteHeader /><section className="how-page guide-page">
    <Link className="back-link guide-back-link" href="/how-it-works">← How it works</Link>
    <div className="section-heading"><p className="eyebrow">Launch on Pons</p><h1>Launch on Pons with<br />just one X post.</h1><p className="page-lede">Tell Pons Bot the token you want to launch. Start with a name and ticker, then add as many optional details as you want.</p></div>
    <div className="guide-card-grid">{launchDetails.map((detail) => <article key={detail.title}><h2>{detail.title}</h2><p>{detail.body}</p></article>)}</div>
    <section className="guide-example"><p className="eyebrow">Example launches</p><div className="guide-example-list"><code>@Ponsbotfamily launch NAME $TICKER</code><code>@Ponsbotfamily launch NAME $TICKER, description “DESCRIPTION”, website WEBSITE</code><code>@Ponsbotfamily launch NAME $TICKER, dev buy $100</code><code>@Ponsbotfamily launch NAME $TICKER paired with NVDA</code><code>@Ponsbotfamily launch NAME $TICKER, assign fees to @USER</code><code>@Ponsbotfamily launch NAME $TICKER with holder fee sharing</code><code>@Ponsbotfamily launch NAME $TICKER, assign 50% of fees to buyback and burn</code></div><p>Attach an image for a free-launch request. Eligibility and Pons sponsorship must be available; dev buys and custom fee choices use the funded flow.</p><p>For a guided setup, ask “How do I launch?” and reply “get started.” Pons Bot will collect the required and optional details one step at a time.</p></section>
  </section><SiteFooter /></main>;
}
