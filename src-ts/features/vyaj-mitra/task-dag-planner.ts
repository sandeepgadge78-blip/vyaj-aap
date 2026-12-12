// VYAJ MITRA AI X - Phase 2: Multi-Intent Typed Task DAG Planner (006) & Batch Vasuli Engine (X03)
// Enforces separate preview & auth per write node, acyclic dependencies, and stop-on-failure semantics

import { getIstCurrentYm } from "../../core/ledger-v16.js";
import type { Borrower, Ym } from "../../types/domain.js";
import { getCapabilityByToolId, type CapabilitySpec } from "./capability-registry.js";
import { evaluateIntentConfidence, type ConfidenceAssessment } from "./context-and-confidence.js";
import { routeMarathiCommand, type RoutedIntent } from "./intent-router.js";

export type DagNodeStatus =
  | "pending"
  | "completed"
  | "failed"
  | "skipped_on_prior_failure"
  | "blocked";

export interface TaskDagNode {
  nodeId: string;
  index: number;
  dependsOn: string[];
  clauseText: string;
  routed: RoutedIntent;
  confidence: ConfidenceAssessment;
  toolId: string | null;
  capability: CapabilitySpec | null;
  isWrite: boolean;
  requiresSeparatePreview: boolean;
  requiresFreshAuth: boolean;
  status: DagNodeStatus;
  errorMr?: string;
}

export interface TaskDagPlan {
  rawInput: string;
  isMultiIntent: boolean;
  isBatchVasuli: boolean;
  nodes: TaskDagNode[];
  writeNodesCount: number;
  readNodesCount: number;
  hasBlockedNode: boolean;
  canExecute: boolean;
  summaryMr: string;
}

export interface DagExecutionOutcome {
  ok: boolean;
  completedCount: number;
  failedNodeId: string | null;
  skippedCount: number;
  results: Array<{ nodeId: string; status: DagNodeStatus; messageMr: string }>;
}

const MAX_DAG_NODES = 10;

function mapIntentToToolId(intent: RoutedIntent["intent"]): string | null {
  switch (intent) {
    case "COLLECT_PAYMENT":
    case "OPEN_AND_COLLECT_PAYMENT":
      return "payment.create";
    case "ADD_UDHARI_OR_LOAN":
      return "principal.increase";
    case "DECREASE_PAYMENT": return "payment.decrease";
    case "INCREASE_PAYMENT": return "payment.increase";
    case "REVERSE_PAYMENT": return "payment.reverse";
    case "REDUCE_PRINCIPAL":
      return "principal.decrease";
    case "FULL_SETTLEMENT":
      return "loan.settlement";
    case "PROMISE_NOTE":
      return "account.guarantor_promise";
    case "OPEN_ACCOUNT":
      return "app.navigate";
    case "CALL_BORROWER":
    case "WHATSAPP_REMINDER":
    case "SMS_REMINDER":
      return "reports.comms";
    case "BACKUP_STATUS":
      return "system.backup_sync";
    case "PREVIEW_INTEREST_WAIVER": return "interest.waiver";
    case "CHECK_PENDING_MONTHS":
    case "CHECK_SPECIFIC_MONTH":
    case "DAILY_BRIEFING":
    case "OVERDUE_LIST":
    case "AUDIT_CHECK":
      return "dashboard.audit";
    default:
      return null;
  }
}

const COLLECT_SUFFIX_RX = /((?:आज|काल|aaj|kal|today|yesterday|रोख|कॅश|cash|upi|यूपीआय|बँक|bank|जमा|jama|collect|deposit|भरा|करा|कर|kar|\s)+)$/i;
const HAS_COLLECT_VERB_RX = /(?:जमा|jama|collect|deposit|भरा)/i;
const HAS_DIGIT_RX = /[0-9०-९]+/;

// X03: Detect comma-separated multi-customer batch vasuli (e.g. "Ramesh 500, Vijay 700 aaj UPI jama")
function splitBatchVasuliClauses(rawInput: string): { isBatch: boolean; clauses: string[] } {
  const parts = rawInput
    .split(/,\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return { isBatch: false, clauses: [] };

  const last = parts[parts.length - 1];
  if (!HAS_COLLECT_VERB_RX.test(last)) return { isBatch: false, clauses: [] };

  const numericParts = parts.filter((p) => HAS_DIGIT_RX.test(p));
  if (numericParts.length < 2) return { isBatch: false, clauses: [] };

  const suffixMatch = last.match(COLLECT_SUFFIX_RX);
  const sharedSuffix = suffixMatch ? suffixMatch[1].trim() : "जमा कर";

  const expanded = parts.slice(0, MAX_DAG_NODES + 1).map((p) => {
    if (HAS_COLLECT_VERB_RX.test(p)) return p;
    return `${p} ${sharedSuffix}`.trim();
  });
  return { isBatch: true, clauses: expanded };
}

// 006: Split multi-intent clauses cleanly without breaking single-customer compound open+collect
function splitMultiIntentClauses(rawInput: string): { isBatch: boolean; clauses: string[] } {
  const clean = String(rawInput || "").trim();
  if (!clean) return { isBatch: false, clauses: [] };

  const batch = splitBatchVasuliClauses(clean);
  if (batch.isBatch) return batch;

  // Split on explicit multi-command connectors
  const splitParts = clean
    .split(/\s*(?:;+|\s+(?:आणि|नंतर|मग|ani|aani|and|then)\s+)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);

  if (splitParts.length <= 1) {
    return { isBatch: false, clauses: [clean] };
  }

  return { isBatch: false, clauses: splitParts.slice(0, MAX_DAG_NODES + 1) };
}

export function planTaskDag(
  rawInput: string,
  borrowers: Borrower[],
  initialContext: { activeBorrowerId?: string; activeBorrowerName?: string; activeYm?: Ym } = {},
  refDate: Date = new Date()
): TaskDagPlan {
  const { isBatch, clauses } = splitMultiIntentClauses(rawInput);
  const rollingCtx: { activeBorrowerId?: string; activeBorrowerName?: string; activeYm?: Ym } = {
    ...initialContext,
    activeYm: initialContext.activeYm || getIstCurrentYm()
  };

  const nodes: TaskDagNode[] = [];
  let writeNodesCount = 0;
  let readNodesCount = 0;
  let hasBlockedNode = clauses.length > MAX_DAG_NODES;

  for (let i = 0; i < Math.min(clauses.length, MAX_DAG_NODES); i += 1) {
    const clause = clauses[i];
    let routed = routeMarathiCommand(clause, borrowers, rollingCtx, refDate);
    if (
      i > 0 &&
      !isBatch &&
      rollingCtx.activeBorrowerName &&
      !routed.borrowerId &&
      !routed.needsDisambiguation &&
      (routed.intent === "COLLECT_PAYMENT" ||
        routed.intent === "ADD_UDHARI_OR_LOAN" ||
        routed.intent === "FULL_SETTLEMENT" ||
        routed.intent === "PROMISE_NOTE" ||
        routed.intent === "CALL_BORROWER" ||
        routed.intent === "WHATSAPP_REMINDER" ||
        routed.intent === "SMS_REMINDER")
    ) {
      routed = routeMarathiCommand(`${rollingCtx.activeBorrowerName} ${clause}`, borrowers, rollingCtx, refDate);
    }
    const confidence = evaluateIntentConfidence(routed, clause);
    const toolId = mapIntentToToolId(routed.intent);
    const capability = toolId ? getCapabilityByToolId(toolId) : null;
    const isWrite = Boolean(routed.requiresConfirmation || (capability && capability.riskLevel !== "read"));

    const isBlocked = !routed.ok || routed.validationErrors.length > 0 || !toolId ||
      (isBatch && (routed.intent !== "COLLECT_PAYMENT" || !routed.borrowerId || routed.needsDisambiguation ||
        nodes.some(node => node.routed.borrowerId === routed.borrowerId && node.routed.targetYm === routed.targetYm)));
    if (isBlocked) hasBlockedNode = true;
    if (isWrite) writeNodesCount += 1;
    else readNodesCount += 1;

    // Update rolling context for downstream nodes in same command (e.g. open account -> collect payment)
    if (!isBatch && routed.borrowerId && routed.borrowerName && !routed.needsDisambiguation) {
      rollingCtx.activeBorrowerId = routed.borrowerId;
      rollingCtx.activeBorrowerName = routed.borrowerName;
    }
    if (!isBatch && routed.targetYm) {
      rollingCtx.activeYm = routed.targetYm;
    }

    const nodeId = `step_${i + 1}`;
    const dependsOn = i > 0 ? [`step_${i}`] : [];
    nodes.push({
      nodeId,
      index: i,
      dependsOn,
      clauseText: clause,
      routed,
      confidence,
      toolId,
      capability,
      isWrite,
      requiresSeparatePreview: isWrite,
      requiresFreshAuth: isWrite,
      status: isBlocked ? "blocked" : "pending",
      errorMr: isBlocked
        ? routed.blockedReason || routed.validationErrors[0] || "हा टप्पा वैध नाही."
        : undefined
    });
  }

  const isMultiIntent = nodes.length > 1;
  const canExecute = nodes.length > 0 && !hasBlockedNode;
  const summaryMr = isBatch
    ? `बॅच वसुली योजना (${nodes.length} ग्राहक): प्रत्येक ग्राहकासाठी स्वतंत्र प्रिव्ह्यू व पडताळणी आवश्यक.`
    : isMultiIntent
      ? `मल्टी-इंटेंट योजना (${nodes.length} टप्पे — ${writeNodesCount} आर्थिक नोंदी, ${readNodesCount} वाचन): प्रत्येक आर्थिक नोंदीस स्वतंत्र मंजुरी आवश्यक.`
      : nodes[0]?.capability?.titleMr || "एकल आदेश योजना";

  return {
    rawInput,
    isMultiIntent,
    isBatchVasuli: isBatch,
    nodes,
    writeNodesCount,
    readNodesCount,
    hasBlockedNode,
    canExecute,
    summaryMr
  };
}

// 006 (P1): Execute DAG sequentially in topological order; enforce per-write authorization & stop immediately on failure
export async function executeTaskDag(
  plan: TaskDagPlan,
  handlers: {
    authorizeWriteNode: (node: TaskDagNode) => Promise<boolean> | boolean;
    executeNode: (node: TaskDagNode) => Promise<{ ok: boolean; messageMr: string }>;
  }
): Promise<DagExecutionOutcome> {
  const results: Array<{ nodeId: string; status: DagNodeStatus; messageMr: string }> = [];
  let completedCount = 0;
  let failedNodeId: string | null = null;
  let skippedCount = 0;

  if (!plan.canExecute || plan.hasBlockedNode) {
    return { ok: false, completedCount: 0, failedNodeId: plan.nodes.find(n => n.status === "blocked")?.nodeId ?? null,
      skippedCount: plan.nodes.length, results: plan.nodes.map(n => ({
        nodeId: n.nodeId, status: "blocked", messageMr: n.errorMr || "अस्पष्ट किंवा अपूर्ण बॅच थांबवली."
      })) };
  }
  for (const node of plan.nodes) {
    if (failedNodeId !== null) {
      node.status = "skipped_on_prior_failure";
      skippedCount += 1;
      results.push({
        nodeId: node.nodeId,
        status: node.status,
        messageMr: "मागील टप्पा अयशस्वी झाल्यामुळे हा टप्पा सुरक्षिततेसाठी थांबवला आहे."
      });
      continue;
    }

    if (node.status === "blocked") {
      failedNodeId = node.nodeId;
      results.push({
        nodeId: node.nodeId,
        status: "blocked",
        messageMr: node.errorMr || "अवैध टप्पा नाकारला."
      });
      continue;
    }

    if (node.isWrite) {
      const approved = Boolean(await handlers.authorizeWriteNode(node));
      if (!approved) {
        node.status = "failed";
        failedNodeId = node.nodeId;
        results.push({
          nodeId: node.nodeId,
          status: "failed",
          messageMr: "वापरकर्त्याने मंजुरी/PIN रद्द केल्यामुळे पुढील टप्पे थांबवले."
        });
        continue;
      }
    }

    try {
      const stepRes = await handlers.executeNode(node);
      if (!stepRes.ok) {
        node.status = "failed";
        failedNodeId = node.nodeId;
        results.push({ nodeId: node.nodeId, status: "failed", messageMr: stepRes.messageMr });
        continue;
      }
      node.status = "completed";
      completedCount += 1;
      results.push({ nodeId: node.nodeId, status: "completed", messageMr: stepRes.messageMr });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "अज्ञात त्रुटी");
      node.status = "failed";
      failedNodeId = node.nodeId;
      results.push({ nodeId: node.nodeId, status: "failed", messageMr: msg });
    }
  }

  return {
    ok: failedNodeId === null && completedCount === plan.nodes.length,
    completedCount,
    failedNodeId,
    skippedCount,
    results
  };
}