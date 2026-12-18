import { useMemo, useState } from "react";
import { BSC_EMPIRICAL_DATA } from "../data/readiness";
import { formatLots, formatRawUsdc, formatUsdPrice, shortenHash } from "../lib/ladder";
import { LAB_PRESETS, simulateThreeVenues, type LabScenarioInput } from "../lib/orderWatchingLab";

export function OrderWatchingLab() {
  const [presetIndex, setPresetIndex] = useState<number>(0);
  const preset = LAB_PRESETS[presetIndex];

  const [focusSide, setFocusSide] = useState<"buy" | "sell">(preset.focusSide);
  const [focusLots, setFocusLots] = useState<number>(preset.focusLots);
  const [focusLimitLevel, setFocusLimitLevel] = useState<number>(preset.focusLimitLevel);
  const [enableLatecomer, setEnableLatecomer] = useState<boolean>(preset.enableLatecomer);
  const [latecomerLots, setLatecomerLots] = useState<number>(preset.latecomerLots);

  const handleSelectPreset = (idx: number) => {
    const next = LAB_PRESETS[idx];
    setPresetIndex(idx);
    setFocusSide(next.focusSide);
    setFocusLots(next.focusLots);
    setFocusLimitLevel(next.focusLimitLevel);
    setEnableLatecomer(next.enableLatecomer);
    setLatecomerLots(next.latecomerLots);
  };

  const scenario: LabScenarioInput = useMemo(
    () => ({
      ...preset,
      focusSide,
      focusLots,
      focusLimitLevel,
      enableLatecomer,
      latecomerLots,
    }),
    [preset, focusSide, focusLots, focusLimitLevel, enableLatecomer, latecomerLots]
  );

  const comparison = useMemo(() => simulateThreeVenues(scenario), [scenario]);
  const venues = [comparison.publicAmm, comparison.publicCall, comparison.callbookFhe];
  const maxLeakage = Math.max(
    1,
    comparison.publicAmm.leakageQuoteUnits,
    comparison.publicCall.leakageQuoteUnits
  );

  return (
    <div className="lab-layout">
      {/* Header & Preset Selector */}
      <section className="panel" aria-label="Order-Watching Lab controls">
        <div className="panel-head">
          <div>
            <h2>Order-Watching Lab — Why Batching Needs FHE</h2>
            <p className="panel-subcopy">
              Run the exact same order set across three market venues to separate what uniform batching solves on its own (intra-batch transaction ordering) from what only FHE encryption solves (late-window book peeking &amp; directional order-flow copying).
            </p>
          </div>
          <div className="preset-bar" role="group" aria-label="Lab scenarios">
            {LAB_PRESETS.map((p, idx) => (
              <button
                key={p.id}
                type="button"
                className={idx === presetIndex ? "chip-btn active" : "chip-btn"}
                aria-pressed={idx === presetIndex}
                onClick={() => handleSelectPreset(idx)}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>

        <p className="scenario-summary">{preset.summary}</p>

        {/* Interactive Parameter Sliders */}
        <div className="lab-controls-grid">
          <div className="control-box">
            <span className="muted-label">Your Order Direction</span>
            <div className="side-toggle compact-toggle">
              <button
                type="button"
                className={focusSide === "buy" ? "side-btn buy active" : "side-btn buy"}
                onClick={() => setFocusSide("buy")}
              >
                Buy
              </button>
              <button
                type="button"
                className={focusSide === "sell" ? "side-btn sell active" : "side-btn sell"}
                onClick={() => setFocusSide("sell")}
              >
                Sell
              </button>
            </div>
          </div>

          <label className="control-box">
            <span className="muted-label">
              Your Order Size: <strong className="mono text-primary">{formatLots(focusLots)} lots</strong>
            </span>
            <input
              type="range"
              min={30}
              max={240}
              step={10}
              value={focusLots}
              onChange={(e) => setFocusLots(Number(e.target.value))}
            />
          </label>

          <label className="control-box">
            <span className="muted-label">
              Your Limit Tick:{" "}
              <strong className="mono text-gold">
                L{focusLimitLevel} ({formatUsdPrice(comparison.grid[focusLimitLevel])})
              </strong>
            </span>
            <input
              type="range"
              min={8}
              max={26}
              step={1}
              value={focusLimitLevel}
              onChange={(e) => setFocusLimitLevel(Number(e.target.value))}
            />
          </label>

          <div className="control-box">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={enableLatecomer}
                onChange={(e) => setEnableLatecomer(e.target.checked)}
              />
              <span>Enable Strategic Latecomer / Searcher ({formatLots(latecomerLots)} lots)</span>
            </label>
            <input
              type="range"
              min={30}
              max={180}
              step={5}
              disabled={!enableLatecomer}
              value={latecomerLots}
              onChange={(e) => setLatecomerLots(Number(e.target.value))}
            />
          </div>
        </div>
      </section>

      {/* Three-Venue Comparison Columns */}
      <section className="venue-grid" aria-label="Three-venue execution comparison">
        {venues.map((v) => {
          const isFhe = v.venue === "callbook_fhe";
          const isAmm = v.venue === "public_amm";
          const barWidth = isFhe ? 0 : Math.min(100, Math.round((v.leakageQuoteUnits / maxLeakage) * 100));
          return (
            <article
              key={v.venue}
              className={`panel venue-card ${isFhe ? "venue-fhe" : isAmm ? "venue-amm" : "venue-pubcall"}`}
            >
              <div className="venue-head">
                <h3>{v.title}</h3>
                <span className={`badge ${isFhe ? "badge-bid" : isAmm ? "badge-ask" : "badge-gold"}`}>
                  {isFhe ? "0 bps Leakage" : `-${v.leakageBps} bps vs FHE`}
                </span>
              </div>

              <div className="venue-metrics mono">
                <div>
                  <span className="muted-label">Your Execution Price</span>
                  <span className="metric-md">{formatUsdPrice(v.focusExecutionPrice)}</span>
                </div>
                <div>
                  <span className="muted-label">Your Fill</span>
                  <span className="metric-md">{formatLots(v.focusFillLots)} lots</span>
                </div>
                <div>
                  <span className="muted-label">Adverse Leakage vs FHE</span>
                  <span className={v.leakageQuoteUnits > 0 ? "metric-md text-ask" : "metric-md text-bid"}>
                    {v.leakageQuoteUnits > 0 ? `-${formatRawUsdc(v.leakageQuoteUnits)}` : "0 raw cUSDC ($0.00)"}
                  </span>
                </div>
                <div>
                  <span className="muted-label">Latecomer / Searcher Gain</span>
                  <span className={v.latecomerEdgeQuoteUnits > 0 ? "metric-md text-ask" : "metric-md text-bid"}>
                    {v.latecomerEdgeQuoteUnits > 0
                      ? `+${formatRawUsdc(v.latecomerEdgeQuoteUnits)}`
                      : "0 raw cUSDC ($0.00)"}
                  </span>
                </div>
              </div>

              <div className="leakage-meter">
                <div className="muted-label">Relative Execution Leakage</div>
                <div className="progress-track">
                  <div
                    className={isFhe ? "progress-fill fill-bid" : isAmm ? "progress-fill fill-ask" : "progress-fill fill-gold"}
                    style={{ width: `${barWidth}%` }}
                  />
                </div>
              </div>

              <dl className="venue-facts">
                <div>
                  <dt>Order Visibility During Window</dt>
                  <dd>{v.visibilityDuringWindow}</dd>
                </div>
                <div>
                  <dt>Ordering &amp; Timing Advantage</dt>
                  <dd>{v.orderPriorityEffect}</dd>
                </div>
                <div>
                  <dt>Outcome Analysis</dt>
                  <dd>{v.takeaway}</dd>
                </div>
              </dl>
            </article>
          );
        })}
      </section>

      {/* Honest BSC Mainnet Empirical Grounding */}
      <section className="panel empirical-panel" aria-label="BSC Mainnet empirical evidence">
        <div className="panel-head">
          <h2>Grounded in 72h BSC Mainnet Measurement (Not Generic MEV Claims)</h2>
          <span className="mono muted-inline">
            Blocks {BSC_EMPIRICAL_DATA.blockRange} · BNB @ ${BSC_EMPIRICAL_DATA.bnbPriceUsd}
          </span>
        </div>

        <div className="empirical-grid">
          <div className="empirical-card primary-threat">
            <div className="badge badge-gold">PRIMARY MEASURED BSC THREAT: LAUNCH &amp; ORDER-FLOW SNIPING</div>
            <div className="empirical-stats mono">
              <div>
                <strong>{BSC_EMPIRICAL_DATA.flapBlock0SnipePct}%</strong>
                <span>Flap launches sniped in Block 0 ({BSC_EMPIRICAL_DATA.flapTotalTokens.toLocaleString()} tokens)</span>
              </div>
              <div>
                <strong>{BSC_EMPIRICAL_DATA.flapBlock3SnipePct}%</strong>
                <span>Sniped within first 3 blocks (N=3)</span>
              </div>
              <div>
                <strong>+{BSC_EMPIRICAL_DATA.flapBlock0RealizedBnb} BNB</strong>
                <span>Block-0 realized profit in 72h (+{BSC_EMPIRICAL_DATA.flapBlock3RealizedBnb} BNB for blocks 0–2, lower bound)</span>
              </div>
              <div>
                <strong>{BSC_EMPIRICAL_DATA.flapSharedFunderPct}%</strong>
                <span>Shared-funder wallet clusters ({BSC_EMPIRICAL_DATA.flapSharedFunderClusters} groups; {BSC_EMPIRICAL_DATA.flapCreatorFundedPct}% creator-funded)</span>
              </div>
            </div>
            <p className="panel-subcopy">
              Single-transaction multi-wallet bundling was 0–0.02%, proving attackers split across multiple wallets rather than bundling one tx. Uniform-price encrypted batches neutralize cross-wallet ordering advantages structurally.
            </p>
          </div>

          <div className="empirical-card honest-disclosure">
            <div className="badge badge-blue">HONEST DISCLOSURE: CLASSIC DEX SANDWICHES WERE SMALL</div>
            <div className="empirical-stats mono">
              <div>
                <strong>{BSC_EMPIRICAL_DATA.strictValidSandwiches} txs</strong>
                <span>Strict valid sandwiches across {BSC_EMPIRICAL_DATA.sandwichSwapsAnalyzed.toLocaleString()} swaps (24h)</span>
              </div>
              <div>
                <strong>${BSC_EMPIRICAL_DATA.strictVictimLossUsd}</strong>
                <span>Total strict victim loss (+{BSC_EMPIRICAL_DATA.weakHeuristicMatches} weak-heuristic matches)</span>
              </div>
            </div>
            <p className="panel-subcopy">
              Most BSC retail flow already routes through private RPCs, so we do <strong>not</strong> frame classic AMM sandwiches as the primary BSC problem. Largest verified strict adjacent sandwich from our dataset (Block{" "}
              <span className="mono">{BSC_EMPIRICAL_DATA.largestStrictSandwich.block.toLocaleString()}</span>, victim loss{" "}
              <span className="mono">${BSC_EMPIRICAL_DATA.largestStrictSandwich.victimLossUsd}</span>):
            </p>
            <div className="tx-trio mono">
              <span>Frontrun: {shortenHash(BSC_EMPIRICAL_DATA.largestStrictSandwich.frontrunTx, 10, 8)}</span>
              <span>Victim: {shortenHash(BSC_EMPIRICAL_DATA.largestStrictSandwich.victimTx, 10, 8)}</span>
              <span>Backrun: {shortenHash(BSC_EMPIRICAL_DATA.largestStrictSandwich.backrunTx, 10, 8)}</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
