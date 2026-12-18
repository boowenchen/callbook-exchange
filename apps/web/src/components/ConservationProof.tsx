import { useMemo, useState } from "react";
import { RECORDED_24_BATCHES, verifyConservation } from "../data/batches24";
import { getPeakHcuMetrics, HCU_LIMITS, PRODUCTION_HCU_MEASUREMENTS, type HcuMeasurement } from "../data/hcu";
import { formatLots, formatRawUsdc, formatUsdPrice } from "../lib/ladder";

type HcuFilter = "ALL" | HcuMeasurement["category"];

export function ConservationProof() {
  const summary = useMemo(() => verifyConservation(RECORDED_24_BATCHES), []);
  const peakHcu = useMemo(() => getPeakHcuMetrics(PRODUCTION_HCU_MEASUREMENTS), []);
  const [selectedBatchNo, setSelectedBatchNo] = useState<number>(20);
  const [hcuFilter, setHcuFilter] = useState<HcuFilter>("ALL");

  const activeBatch =
    RECORDED_24_BATCHES.find((b) => b.batch === selectedBatchNo) ?? RECORDED_24_BATCHES[0];

  const filteredHcu = useMemo(
    () =>
      hcuFilter === "ALL"
        ? PRODUCTION_HCU_MEASUREMENTS
        : PRODUCTION_HCU_MEASUREMENTS.filter((m) => m.category === hcuFilter),
    [hcuFilter]
  );

  // Trajectory SVG math
  const chartW = 760;
  const chartH = 220;
  const padL = 48;
  const padR = 20;
  const padT = 18;
  const padB = 28;
  const minP = 560;
  const maxP = 680;
  const xFor = (batchNo: number) => padL + ((batchNo - 1) / 23) * (chartW - padL - padR);
  const yFor = (price: number) =>
    padT + ((maxP - Math.max(minP, Math.min(maxP, price))) / (maxP - minP)) * (chartH - padT - padB);

  const centerLinePoints = RECORDED_24_BATCHES.map(
    (b) => `${xFor(b.batch).toFixed(1)},${yFor(b.ladderCenter).toFixed(1)}`
  ).join(" ");

  const settledPoints = RECORDED_24_BATCHES.filter((b) => b.status === "SETTLED");

  return (
    <div className="proof-layout">
      {/* Top KPI Row */}
      <section className="kpi-grid" aria-label="24-batch exact conservation summary">
        <div className="kpi-card">
          <div className="muted-label">Consecutive FHE Batches</div>
          <div className="kpi-value mono">{summary.totalBatches}</div>
          <div className="kpi-sub">
            {summary.settledCount} settled · {summary.cancelledCount} refunded (T=0 / low quorum / empty)
          </div>
        </div>
        <div className="kpi-card">
          <div className="muted-label">Matched Base Volume</div>
          <div className="kpi-value mono text-bid">{formatLots(summary.totalVolumeLots)} lots</div>
          <div className="kpi-sub mono">
            Buy {formatLots(summary.totalBuyLots)} == Sell {formatLots(summary.totalSellLots)} (0 dust)
          </div>
        </div>
        <div className="kpi-card">
          <div className="muted-label">Matched Quote Volume (6-dec raw)</div>
          <div className="kpi-value mono text-gold">{formatRawUsdc(summary.totalQuotePaid)}</div>
          <div className="kpi-sub mono">
            Paid == Received · Discrepancy: {summary.quoteDiscrepancy} raw
          </div>
        </div>
        <div className="kpi-card">
          <div className="muted-label">Post-Claim Market Residue</div>
          <div className="kpi-value mono text-bid">
            {summary.totalBaseResidue} / {summary.totalQuoteResidue}
          </div>
          <div className="kpi-sub">
            0 cWBNB &amp; 0 cUSDC trapped · 0 BNB fee residue
          </div>
        </div>
      </section>

      {/* Price Trajectory & Center Pipelining Chart */}
      <section className="panel" aria-label="24-batch clearing price and ladder center pipelining chart">
        <div className="panel-head">
          <h2>24-Batch Clearing Price &amp; Center-Price Pipelining</h2>
          <span className="mono muted-inline">
            Reproduce: forge test --match-contract ContinuousBatchesTest -vv
          </span>
        </div>

        <div className="chart-frame">
          <svg
            viewBox={`0 0 ${chartW} ${chartH}`}
            className="trajectory-svg"
            role="img"
            aria-label="Clearing prices and ladder center prices across 24 consecutive FHE batches"
          >
            {[570, 600, 630, 660].map((p) => (
              <g key={p}>
                <line
                  x1={padL}
                  y1={yFor(p)}
                  x2={chartW - padR}
                  y2={yFor(p)}
                  stroke="#232C37"
                  strokeDasharray="3 4"
                />
                <text x={padL - 8} y={yFor(p) + 4} textAnchor="end" className="svg-axis-label">
                  ${p}
                </text>
              </g>
            ))}

            {/* Ladder Center Step Trajectory */}
            <polyline
              fill="none"
              stroke="#4CA3FF"
              strokeWidth="1.75"
              strokeDasharray="5 3"
              points={centerLinePoints}
            />

            {/* Cancelled / Refunded Vertical Markers */}
            {RECORDED_24_BATCHES.filter((b) => b.status === "REFUNDING").map((b) => (
              <g key={`cancel-${b.batch}`}>
                <line
                  x1={xFor(b.batch)}
                  y1={padT}
                  x2={xFor(b.batch)}
                  y2={chartH - padB}
                  stroke="#E05D6F"
                  strokeOpacity="0.35"
                  strokeWidth="1.5"
                />
                <text
                  x={xFor(b.batch)}
                  y={padT + 10}
                  textAnchor="middle"
                  className="svg-cancel-label"
                >
                  ×
                </text>
              </g>
            ))}

            {/* Settled Clearing Price Dots */}
            {settledPoints.map((b) => {
              const isSelected = b.batch === selectedBatchNo;
              return (
                <g
                  key={b.batch}
                  className="svg-point-group"
                  onClick={() => setSelectedBatchNo(b.batch)}
                >
                  <circle
                    cx={xFor(b.batch)}
                    cy={yFor(b.clearingPrice)}
                    r={isSelected ? 6.5 : 4.2}
                    fill={isSelected ? "#D4AF6A" : "#2FBF8F"}
                    stroke="#0B0E11"
                    strokeWidth="1.5"
                  />
                </g>
              );
            })}

            {[1, 5, 10, 15, 20, 24].map((num) => (
              <text
                key={`x-${num}`}
                x={xFor(num)}
                y={chartH - 6}
                textAnchor="middle"
                className="svg-axis-label"
              >
                B{num}
              </text>
            ))}
          </svg>

          <div className="chart-legend mono">
            <span><i className="swatch swatch-gold" /> Selected Batch Clearing p*</span>
            <span><i className="swatch swatch-bid" /> Settled Batch Clearing p* (19)</span>
            <span><i className="swatch swatch-blue" /> Pipelined Ladder Center</span>
            <span><i className="swatch swatch-ask" /> Cancelled / Refunded Batch (5)</span>
          </div>
        </div>

        <div className="selected-batch-callout mono">
          <strong>
            Batch #{activeBatch.batch} · {activeBatch.scenario}
          </strong>
          <span>
            Center {formatUsdPrice(activeBatch.ladderCenter)} ·{" "}
            {activeBatch.status === "SETTLED"
              ? `k*=${activeBatch.kStar} · p*=${formatUsdPrice(activeBatch.clearingPrice)} · T=${formatLots(activeBatch.volumeLots)} lots · Quote=${formatRawUsdc(activeBatch.quotePaid)} · Residue 0/0`
              : "ok=false · Masked 0/0 · 100% Principal Refunded"}
          </span>
          <span className="callout-note">{activeBatch.note}</span>
        </div>
      </section>

      {/* Responsive Accessible 24-Batch Conservation Table */}
      <section className="panel" aria-label="Full 24-batch conservation ledger">
        <div className="panel-head">
          <h2>Exact Conservation Ledger (Batches 1–24)</h2>
          <span className="mono muted-inline">
            Cumulative-floor telescoping rationing: 0 lot dust, 0 quote dust
          </span>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="batches-table-caption"
          className="table-wrapper"
        >
          <table className="data-table batches-table">
            <caption id="batches-table-caption" className="sr-only">
              24 consecutive two-sided FHE batches with exact lot and quote conservation
            </caption>
            <thead>
              <tr>
                <th scope="col">Batch</th>
                <th scope="col">Scenario</th>
                <th scope="col">Center</th>
                <th scope="col">k*</th>
                <th scope="col">p*</th>
                <th scope="col">Volume T</th>
                <th scope="col">Rationed</th>
                <th scope="col">Quote Paid / Recv (raw cUSDC)</th>
                <th scope="col">Residue</th>
              </tr>
            </thead>
            <tbody>
              {RECORDED_24_BATCHES.map((b) => (
                <tr
                  key={b.batch}
                  className={b.batch === selectedBatchNo ? "row-selected" : ""}
                  onClick={() => setSelectedBatchNo(b.batch)}
                >
                  <th scope="row" className="mono">
                    #{b.batch}
                  </th>
                  <td className="mono">{b.scenario}</td>
                  <td className="mono">{formatUsdPrice(b.ladderCenter)}</td>
                  <td className="mono">{b.status === "SETTLED" ? b.kStar : "—"}</td>
                  <td className="mono text-gold">
                    {b.status === "SETTLED" ? formatUsdPrice(b.clearingPrice) : "REFUND"}
                  </td>
                  <td className="mono">{formatLots(b.volumeLots)}</td>
                  <td className="mono">{b.buyersRationed}</td>
                  <td className="mono">
                    {formatLots(b.quotePaid)} / {formatLots(b.quoteReceived)}
                  </td>
                  <td className="mono text-bid">
                    {b.baseResidue} / {b.quoteResidue}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* HCU <= 15M & Depth <= 4M Safety Margin Chart */}
      <section className="panel" aria-label="Per-operation HCU and depth safety envelope">
        <div className="panel-head">
          <div>
            <h2>Per-Operation HCU &amp; Depth Safety Envelope (K=32)</h2>
            <p className="panel-subcopy">
              BSC Testnet chain 97 enforces 20M HCU/tx &amp; 5M depth/tx. Every production call stays strictly within our 15M HCU / 4M depth hard line (peak{" "}
              <span className="mono text-gold">{(peakHcu.maxHcu.hcu / 1e6).toFixed(2)}M HCU</span> on{" "}
              <span className="mono">{peakHcu.maxHcu.operation}</span>).
            </p>
          </div>
          <div className="filter-pills" role="group" aria-label="Filter HCU operations">
            {(
              [
                "ALL",
                "Admission (K=32)",
                "6-Step Clearing",
                "Settlement & Claims",
                "Wrapper & Recovery",
              ] as const
            ).map((cat) => (
              <button
                key={cat}
                type="button"
                className={hcuFilter === cat ? "chip-btn active" : "chip-btn"}
                aria-pressed={hcuFilter === cat}
                onClick={() => setHcuFilter(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="hcu-chart-list">
          <div className="hcu-scale-header mono">
            <span>Operation</span>
            <span className="hcu-axis-markers">
              <span>0M</span>
              <span className="text-gold">15M Safety Line (75%)</span>
              <span className="text-ask">20M Chain 97 Cap</span>
            </span>
            <span>HCU / Depth</span>
          </div>

          {filteredHcu.map((m) => {
            const pctCap = Math.min(100, (m.hcu / HCU_LIMITS.CHAIN97_TX_HCU_CAP) * 100);
            const depthPct = Math.min(100, (m.depth / HCU_LIMITS.CHAIN97_TX_DEPTH_CAP) * 100);
            return (
              <div key={m.id} className="hcu-row">
                <div className="hcu-op">
                  <span className="mono">{m.operation}</span>
                  <span className="hcu-cat">{m.category}</span>
                </div>
                <div className="hcu-bar-area">
                  <div className="hcu-safety-marker" title="15M HCU hard safety line (75% of 20M cap)" />
                  <div
                    className={m.hcu > 12_000_000 ? "hcu-bar bar-gold" : "hcu-bar bar-blue"}
                    style={{ width: `${Math.max(m.hcu > 0 ? 1.5 : 0, pctCap)}%` }}
                  />
                  <div
                    className="depth-bar"
                    style={{ width: `${Math.max(m.depth > 0 ? 1.2 : 0, depthPct)}%` }}
                    title={`Depth: ${m.depth.toLocaleString()} / 5,000,000`}
                  />
                </div>
                <div className="hcu-numbers mono">
                  <span>{(m.hcu / 1e6).toFixed(2)}M HCU</span>
                  <span className="muted-inline">{(m.depth / 1e6).toFixed(2)}M depth</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
