import { useState } from "react";
import { MAINNET_READINESS_MATRIX, NETWORK_ADDRESSES } from "../data/readiness";
import {
  classifyFactForActor,
  isCiphertextProtectedFact,
  REPO_EVIDENCE,
  REPO_VISIBILITY,
  type PerspectiveActor,
} from "../data/repoArtifacts";
import { shortenHash } from "../lib/ladder";

const PERSPECTIVES: { id: PerspectiveActor; label: string; summary: string }[] = [
  {
    id: "trader",
    label: "Trader (Order Owner)",
    summary:
      "Holds persistent FHE ACL on their own order size (q), limit tick (L), re-derived escrow (t), fill (x_i), payment, and refund. Cannot read other traders' orders or encrypted book totals.",
  },
  {
    id: "trader_viewer",
    label: "Authorized Viewer (disclose)",
    summary:
      "Decrypts a specific order only after its owner calls disclose(orderId, viewer) on-chain (max 3 viewers/order). Never receives access to internal book totals or other orders.",
  },
  {
    id: "public",
    label: "Public Observer / Keeper",
    summary:
      "Sees only public BSC metadata (sender, side, counts, fee, wrap/unwrap ERC-20 amounts) and the fixed 6-field clearing tuple after phase 4. Individual order details remain encrypted.",
  },
  {
    id: "rpc_provider",
    label: "RPC / Relayer",
    summary:
      "Observes network-layer metadata (requester IP address and wallet address) alongside public BSC chain data. Never sees FHE ciphertext plaintexts.",
  },
  {
    id: "zama_kms",
    label: "Zama KMS (Threshold)",
    summary:
      "Distributed threshold KMS quorum required to sign public decryptions and user re-encryptions (protocol trust assumption). Individual nodes do not hold the full decryption key.",
  },
];

export function VisibilityReadiness() {
  const [actor, setActor] = useState<PerspectiveActor>("public");
  const activePerspective = PERSPECTIVES.find((p) => p.id === actor) ?? PERSPECTIVES[2];

  return (
    <div className="vis-layout">
      {/* 1. Three-Perspective Selective Visibility Matrix (from visibility.json) */}
      <section className="panel" aria-label="Three-perspective selective visibility matrix">
        <div className="panel-head">
          <div>
            <h2>Selective Visibility — Who Sees What</h2>
            <p className="panel-subcopy">
              Loaded directly from repository single-source-of-truth <code>visibility.json</code> ({REPO_VISIBILITY.facts.length} tracked data surfaces across {REPO_VISIBILITY.actors.length} actors).
            </p>
          </div>

          <div className="perspective-switch" role="group" aria-label="Select observer perspective">
            {PERSPECTIVES.map((p) => (
              <button
                key={p.id}
                type="button"
                className={actor === p.id ? "chip-btn active" : "chip-btn"}
                aria-pressed={actor === p.id}
                onClick={() => setActor(p.id)}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <p className="perspective-summary">{activePerspective.summary}</p>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="visibility-table-caption"
          className="table-wrapper"
        >
          <table className="data-table visibility-table">
            <caption id="visibility-table-caption" className="sr-only">
              Selective visibility matrix for selected actor perspective
            </caption>
            <thead>
              <tr>
                <th scope="col">Data Surface / Fact</th>
                <th scope="col">{activePerspective.label}</th>
                <th scope="col">Enforcement Mechanism</th>
              </tr>
            </thead>
            <tbody>
              {REPO_VISIBILITY.facts.map((item, idx) => {
                const status = classifyFactForActor(item, actor);
                const isFheProtected = isCiphertextProtectedFact(item);
                const hiddenLabel = isFheProtected ? "HIDDEN (FHE)" : "NOT VISIBLE";
                return (
                  <tr key={idx}>
                    <th scope="row">{item.fact}</th>
                    <td className="mono">
                      <span
                        className={`vis-badge ${
                          status === "HIDDEN"
                            ? "vis-hidden"
                            : status === "GRANTED"
                              ? "vis-granted"
                              : "vis-visible"
                        }`}
                      >
                        {status === "HIDDEN"
                          ? hiddenLabel
                          : status === "GRANTED"
                            ? "GRANTED (ACL)"
                            : "VISIBLE"}
                      </span>
                    </td>
                    <td>{item.how}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. Verification Evidence Ledger (from evidence.json) */}
      <section className="panel" aria-label="Verification evidence index">
        <div className="panel-head">
          <h2>Verification Evidence Ledger</h2>
          <span className="mono muted-inline">
            Direct import from repo evidence.json ({REPO_EVIDENCE.length} verified records)
          </span>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="evidence-table-caption"
          className="table-wrapper"
        >
          <table className="data-table evidence-table">
            <caption id="evidence-table-caption" className="sr-only">
              Repository verification tests, benchmarks, static analysis, and fork dry-runs
            </caption>
            <thead>
              <tr>
                <th scope="col">Kind</th>
                <th scope="col">Target / Chain</th>
                <th scope="col">Reference</th>
                <th scope="col">Verified Claim</th>
                <th scope="col">Timestamp (UTC)</th>
              </tr>
            </thead>
            <tbody>
              {REPO_EVIDENCE.map((ev, idx) => (
                <tr key={`${ev.ref}-${idx}`}>
                  <th scope="row" className="mono">
                    <span className="badge badge-neutral">{ev.kind.toUpperCase()}</span>
                  </th>
                  <td className="mono">{ev.chain ?? "off-chain"}</td>
                  <td className="mono">{ev.ref}</td>
                  <td>{ev.what}</td>
                  <td className="mono muted-inline">{ev.at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 3. Mainnet Readiness 2-Column Matrix (from docs/MAINNET-READINESS.md) */}
      <section className="panel" aria-label="Mainnet readiness comparison">
        <div className="panel-head">
          <div>
            <h2>Mainnet Readiness Matrix (BSC Mainnet Chain 56)</h2>
            <p className="panel-subcopy">
              Deploying to BSC Mainnet is <strong>not</strong> a one-line address swap. Engineering properties already verified on local FHEVM and chain 97 fork are separated strictly from external chain 56 prerequisites.
            </p>
          </div>
        </div>

        <div
          tabIndex={0}
          role="region"
          aria-labelledby="readiness-table-caption"
          className="table-wrapper"
        >
          <table className="data-table readiness-table">
            <caption id="readiness-table-caption" className="sr-only">
              Already verified components versus external BSC Mainnet prerequisites
            </caption>
            <thead>
              <tr>
                <th scope="col">Domain</th>
                <th scope="col">Already Verified (Local FHEVM + Chain 97 Fork)</th>
                <th scope="col">Mainnet-Dependent Prerequisites (BSC Mainnet, Chain 56)</th>
              </tr>
            </thead>
            <tbody>
              {MAINNET_READINESS_MATRIX.map((row) => (
                <tr key={row.area}>
                  <th scope="row">{row.area}</th>
                  <td>{row.verified}</td>
                  <td>{row.mainnetPrerequisite}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h3 className="subhead">Verified Network Addresses</h3>
        <div
          tabIndex={0}
          role="region"
          aria-labelledby="addresses-table-caption"
          className="table-wrapper"
        >
          <table className="data-table address-table">
            <caption id="addresses-table-caption" className="sr-only">
              BSC Testnet chain 97 and BSC Mainnet chain 56 protocol addresses
            </caption>
            <thead>
              <tr>
                <th scope="col">Network</th>
                <th scope="col">Asset / Contract</th>
                <th scope="col">Address</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {NETWORK_ADDRESSES.map((a) => {
                const explorerBase = a.network.includes("97")
                  ? "https://testnet.bscscan.com"
                  : "https://bscscan.com";
                return (
                  <tr key={`${a.network}-${a.asset}`}>
                    <th scope="row" className="mono">
                      {a.network}
                    </th>
                    <td>{a.asset}</td>
                    <td className="mono" title={a.address}>
                      {a.address.startsWith("0x") ? (
                        <a
                          href={`${explorerBase}/address/${a.address}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="footer-link"
                        >
                          {shortenHash(a.address, 10, 8)}
                        </a>
                      ) : (
                        a.address
                      )}
                    </td>
                    <td>{a.status}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
