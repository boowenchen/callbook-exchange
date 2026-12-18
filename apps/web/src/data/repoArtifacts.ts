import visibilityData from "@repo/visibility.json";
import evidenceData from "@repo/evidence.json";

export interface VisibilityFact {
  fact: string;
  visible_to: string[];
  granted_to?: string[];
  how: string;
}

export interface VisibilitySchema {
  actors: string[];
  facts: VisibilityFact[];
}

export interface EvidenceEntry {
  kind: string;
  chain?: string;
  ref: string;
  what: string;
  at: string;
}

export const REPO_VISIBILITY: VisibilitySchema = visibilityData as VisibilitySchema;
export const REPO_EVIDENCE: EvidenceEntry[] = evidenceData as EvidenceEntry[];

export type PerspectiveActor = "trader" | "trader_viewer" | "public";

export function classifyFactForActor(
  fact: VisibilityFact,
  actor: PerspectiveActor
): "VISIBLE" | "GRANTED" | "HIDDEN" {
  if (fact.visible_to.includes(actor)) return "VISIBLE";
  if (fact.granted_to?.includes(actor)) return "GRANTED";
  return "HIDDEN";
}
