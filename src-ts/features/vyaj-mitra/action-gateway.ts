// VYAJ MITRA AI - Phase 4: Security Gateway & Financial Action State Machine
// Strict state transitions | Idempotency | Revision & Closed-Month Re-Check | Zero Direct DB Writes

import {
  computeBorrowerLedger,
  fmtYmMr,
  formatPaiseInr,
  getIstTodayIso,
  paiseToRupees
} from "../../core/ledger-v16.js";
import type { Borrower, IsoDate, Ym } from "../../types/domain.js";

export type ActionKind =
  | "collect_payment"
  | "add_extra_principal"
  | "full_settlement"
  | "save_promise";

export type ActionState =
  | "proposed"
  | "validated"
  | "previewed"
  | "confirmed"
  | "executing"
  | "committed"
  | "failed"
  | "cancelled"
  | "expired";

export interface ActionTransitionLog {
  state: ActionState;
  atMs: number;
  noteMr: string;
}

export interface ActionProposal {
  id: string;
  idempotencyKey: string;
  ownerId: string;
  actionKind: ActionKind;
  borrowerId: string;
  borrowerName: string;
  expectedDocVersion: number;
  openAccountFirst: boolean;
  ledgerMonth: Ym;
  ledgerMonthMr: string;
  paymentDate: IsoDate;
  amountPaise: bigint | null;
  amountRupees: number | null;
  mode: string;
  note: string;
  promiseDate: IsoDate | null;
  createdAtMs: number;
  expiresAtMs: number;
  state: ActionState;
  summaryMr: string;
  history: ActionTransitionLog[];
}

export interface ProposalCreateInput {
  ownerId: string;
  borrower: Borrower;
  actionKind: ActionKind;
  ledgerMonth: Ym;
  paymentDate?: IsoDate;
  amountPaise?: bigint | null;
  mode?: string;
  note?: string;
  promiseDate?: IsoDate | null;
  openAccountFirst?: boolean;
  hideAmounts?: boolean;
  nowMs?: number;
  ttlMs?: number;
}

export interface ProposalCreateResult {
  ok: boolean;
  proposal: ActionProposal | null;
  errorMr?: string;
}

export interface FinancialWriteExecutor {
  collectMonthlyPayment: (args: {
    ownerId: string;
    borrower: Borrower;
    ym: Ym;
    amountRupees: number;
    amountPaise: bigint;
    paymentDate: IsoDate;
    mode: string;
    idempotencyKey: string;
  }) => Promise<void>;
  addExtraPrincipal?: (args: {
    ownerId: string;
    borrower: Borrower;
    amountRupees: number;
    amountPaise: bigint;
    note: string;
    idempotencyKey: string;
  }) => Promise<void>;
  closeAccount?: (args: {
    ownerId: string;
    borrower: Borrower;
    settlementAmountRupees: number;
    paymentDate: IsoDate;
    note: string;
    idempotencyKey: string;
  }) => Promise<void>;
  savePromise?: (args: {
    ownerId: string;
    borrower: Borrower;
    promiseDate: IsoDate;
    amountRupees: number | null;
    note: string;
    idempotencyKey: string;
  }) => Promise<void>;
}

export interface ExecuteActionOptions {
  liveOwnerId: string;
  liveBorrower: Borrower | null | undefined;
  executor: FinancialWriteExecutor;
  isDemoSandbox?: boolean;
  isMonthClosed?: (ym: Ym) => boolean | Promise<boolean>;
  verifyPin?: () => Promise<boolean>;
  nowMs?: number;
  idempotencyStore?: Set<string>;
}

export interface ExecuteActionResult {
  ok: boolean;
  state: ActionState;
  idempotencyKey: string;
  messageMr: string;
  requiresFreshPreview: boolean;
}

export interface SerializedActionProposal {
  version: 1;
  id: string;
  idempotencyKey: string;
  ownerId: string;
  actionKind: ActionKind;
  borrowerId: string;
  borrowerName: string;
  expectedDocVersion: number;
  openAccountFirst: boolean;
  ledgerMonth: Ym;
  ledgerMonthMr: string;
  paymentDate: IsoDate;
  amountPaiseStr: string | null;
  amountRupees: number | null;
  mode: string;
  note: string;
  promiseDate: IsoDate | null;
  createdAtMs: number;
  expiresAtMs: number;
  state: ActionState;
  summaryMr: string;
  history: ActionTransitionLog[];
}

const DEFAULT_TTL_MS = 120_000; // 2 minutes fresh preview window
const YM_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const globalCommittedKeys = new Set<string>();
const globalInFlightKeys = new Set<string>();
let proposalCounter = 0;

function makeNonce(nowMs: number): string {
  proposalCounter += 1;
  const rand = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0");
  return `${nowMs.toString(36)}_${proposalCounter}_${rand}`;
}

function pushState(proposal: ActionProposal, state: ActionState, atMs: number, noteMr: string): void {
  proposal.state = state;
  proposal.history.push({ state, atMs, noteMr });
}

export function createActionProposal(input: ProposalCreateInput): ProposalCreateResult {
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS;
  const ownerId = String(input.ownerId || "").trim();
  const borrower = input.borrower;
  const borrowerId = String(borrower?.id || "").trim();
  const borrowerName = String(borrower?.name || "ग्राहक").trim();
  const paymentDate = input.paymentDate || getIstTodayIso();
  const hideAmounts = Boolean(input.hideAmounts);

  if (!ownerId) {
    return { ok: false, proposal: null, errorMr: "आर्थिक नोंद करण्यासाठी लॉगिन असणे आवश्यक आहे." };
  }
  if (!borrower || !borrowerId || borrower.isDeleted) {
    return { ok: false, proposal: null, errorMr: "निवडलेले ग्राहक खाते उपलब्ध नाही किंवा हटवलेले आहे." };
  }
  if (!YM_REGEX.test(input.ledgerMonth)) {
    return { ok: false, proposal: null, errorMr: "हिशोबाचा महिना अवैध आहे (YYYY-MM आवश्यक)." };
  }
  if (!ISO_DATE_REGEX.test(paymentDate)) {
    return { ok: false, proposal: null, errorMr: "प्रत्यक्ष जमा तारीख अवैध आहे (YYYY-MM-DD आवश्यक)." };
  }

  const requiresAmount = input.actionKind !== "save_promise";
  const amountPaise = input.amountPaise ?? null;
  if (requiresAmount && (amountPaise === null || amountPaise <= 0n)) {
    return { ok: false, proposal: null, errorMr: "रक्कम शून्यापेक्षा जास्त असणे आवश्यक आहे." };
  }
  if (input.actionKind === "save_promise") {
    if (!input.promiseDate || !ISO_DATE_REGEX.test(input.promiseDate)) {
      return { ok: false, proposal: null, errorMr: "वचन तारीख स्पष्ट (YYYY-MM-DD) असणे आवश्यक आहे." };
    }
  }

  const ledger = computeBorrowerLedger(borrower, input.ledgerMonth);
  if (input.actionKind !== "save_promise") {
    if (ledger.isClosed) {
      return { ok: false, proposal: null, errorMr: `${borrowerName} यांचे हे खाते आधीच बंद (Closed) आहे.` };
    }
    if (ledger.isLocked && input.actionKind === "collect_payment") {
      return {
        ok: false,
        proposal: null,
        errorMr: `${fmtYmMr(input.ledgerMonth)} हा महिना लॉक आहे; त्यात थेट बदल करता येणार नाही.`
      };
    }
  }

  const amountRupees = amountPaise !== null ? paiseToRupees(amountPaise) : null;
  const nonce = makeNonce(nowMs);
  const id = `vmp_${nonce}`;
  const idempotencyKey = `vmtx_${input.actionKind}_${borrowerId}_${input.ledgerMonth}_${amountPaise !== null ? amountPaise.toString() : "0"}_${nonce}`;
  const ledgerMonthMr = fmtYmMr(input.ledgerMonth);
  const amtText = amountPaise !== null ? formatPaiseInr(amountPaise, false, hideAmounts) : "";

  let summaryMr = "";
  if (input.actionKind === "collect_payment") {
    summaryMr =
      `जमा प्रिव्ह्यू: ${borrowerName} | रक्कम: ${amtText} | हिशोबाचा महिना: ${ledgerMonthMr} | प्रत्यक्ष तारीख: ${paymentDate}`;
  } else if (input.actionKind === "add_extra_principal") {
    summaryMr =
      `वाढीव उधारी/मुद्दल प्रिव्ह्यू: ${borrowerName} | रक्कम: ${amtText} | तारीख: ${paymentDate}`;
  } else if (input.actionKind === "full_settlement") {
    summaryMr =
      `खाते पूर्ण बंद (Settlement) प्रिव्ह्यू: ${borrowerName} | अंतिम रक्कम: ${amtText} | तारीख: ${paymentDate}`;
  } else {
    summaryMr =
      `वचन तारीख नोंद प्रिव्ह्यू: ${borrowerName} | तारीख: ${input.promiseDate || paymentDate}`;
  }

  const proposal: ActionProposal = {
    id,
    idempotencyKey,
    ownerId,
    actionKind: input.actionKind,
    borrowerId,
    borrowerName,
    expectedDocVersion: Number(borrower.docVersion || 0),
    openAccountFirst: Boolean(input.openAccountFirst),
    ledgerMonth: input.ledgerMonth,
    ledgerMonthMr,
    paymentDate,
    amountPaise,
    amountRupees,
    mode: String(input.mode || "Cash"),
    note: String(input.note || "").trim(),
    promiseDate: input.promiseDate ?? null,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + Math.max(10_000, ttlMs),
    state: "previewed",
    summaryMr,
    history: [
      { state: "proposed", atMs: nowMs, noteMr: "विनंती प्राप्त झाली" },
      { state: "validated", atMs: nowMs, noteMr: "स्कीमा व नियम तपासणी यशस्वी" },
      { state: "previewed", atMs: nowMs, noteMr: "वापरकर्त्याच्या कन्फर्मेशनसाठी प्रिव्ह्यू तयार" }
    ]
  };

  return { ok: true, proposal };
}

export function cancelActionProposal(proposal: ActionProposal, nowMs = Date.now()): ActionProposal {
  if (proposal.state === "previewed" || proposal.state === "proposed" || proposal.state === "validated") {
    pushState(proposal, "cancelled", nowMs, "वापरकर्त्याने कृती रद्द केली");
  }
  return proposal;
}

export async function confirmAndExecuteAction(
  proposal: ActionProposal,
  options: ExecuteActionOptions
): Promise<ExecuteActionResult> {
  const nowMs = options.nowMs ?? Date.now();
  const committedSet = options.idempotencyStore ?? globalCommittedKeys;

  if (proposal.state !== "previewed") {
    return {
      ok: false,
      state: proposal.state,
      idempotencyKey: proposal.idempotencyKey,
      messageMr: "हा प्रिव्ह्यू आधीच वापरलेला, रद्द केलेला किंवा कालबाह्य आहे. कृपया नवीन प्रिव्ह्यू तयार करा.",
      requiresFreshPreview: true
    };
  }

  if (nowMs > proposal.expiresAtMs) {
    pushState(proposal, "expired", nowMs, "प्रिव्ह्यूची वेळ (२ मिनिटे) संपली");
    return {
      ok: false,
      state: "expired",
      idempotencyKey: proposal.idempotencyKey,
      messageMr: "प्रिव्ह्यूची वेळ संपली आहे. सुरक्षेसाठी कृपया पुन्हा नवीन प्रिव्ह्यू तपासा.",
      requiresFreshPreview: true
    };
  }

  if (committedSet.has(proposal.idempotencyKey) || globalInFlightKeys.has(proposal.idempotencyKey)) {
    return {
      ok: false,
      state: "committed",
      idempotencyKey: proposal.idempotencyKey,
      messageMr: "ही नोंद आधीच प्रक्रिया किंवा जतन केली गेली आहे (डुप्लिकेट संरक्षण सक्रिय).",
      requiresFreshPreview: false
    };
  }

  if (options.isDemoSandbox) {
    return {
      ok: false,
      state: proposal.state,
      idempotencyKey: proposal.idempotencyKey,
      messageMr: "डेमो सँडबॉक्स मोडमध्ये खरा डेटा बदलता येत नाही.",
      requiresFreshPreview: false
    };
  }

  const liveOwnerId = String(options.liveOwnerId || "").trim();
  if (!liveOwnerId || liveOwnerId !== proposal.ownerId) {
    pushState(proposal, "failed", nowMs, "खाते मालक (Owner) जुळत नाही");
    return {
      ok: false,
      state: "failed",
      idempotencyKey: proposal.idempotencyKey,
      messageMr: "सुरक्षा त्रुटी: खाते मालक सत्र जुळत नाही. कृपया पुन्हा लॉगिन करून प्रयत्न करा.",
      requiresFreshPreview: true
    };
  }

  const liveBorrower = options.liveBorrower;
  if (!liveBorrower || liveBorrower.isDeleted || String(liveBorrower.id || "") !== proposal.borrowerId) {
    pushState(proposal, "failed", nowMs, "ग्राहक खाते सापडले नाही");
    return {
      ok: false,
      state: "failed",
      idempotencyKey: proposal.idempotencyKey,
      messageMr: "हे ग्राहक खाते आता उपलब्ध नाही किंवा हटवले गेले आहे.",
      requiresFreshPreview: true
    };
  }

  const liveDocVersion = Number(liveBorrower.docVersion || 0);
  if (liveDocVersion !== proposal.expectedDocVersion) {
    pushState(proposal, "failed", nowMs, "खात्यात दरम्यान इतर बदल झाला (docVersion conflict)");
    return {
      ok: false,
      state: "failed",
      idempotencyKey: proposal.idempotencyKey,
      messageMr: "या खात्यात दरम्यान दुसरा बदल झाला आहे. कृपया अद्ययावत रक्कम पाहून नवीन प्रिव्ह्यू तयार करा.",
      requiresFreshPreview: true
    };
  }

  if (proposal.actionKind !== "save_promise") {
    const freshLedger = computeBorrowerLedger(liveBorrower, proposal.ledgerMonth);
    if (freshLedger.isClosed) {
      pushState(proposal, "failed", nowMs, "खाते बंद आढळले");
      return {
        ok: false,
        state: "failed",
        idempotencyKey: proposal.idempotencyKey,
        messageMr: "हे खाते आधीच बंद झालेले आहे.",
        requiresFreshPreview: true
      };
    }
    if (freshLedger.isLocked && proposal.actionKind === "collect_payment") {
      pushState(proposal, "failed", nowMs, "महिना लॉक आढळला");
      return {
        ok: false,
        state: "failed",
        idempotencyKey: proposal.idempotencyKey,
        messageMr: `${proposal.ledgerMonthMr} हा महिना लॉक आहे.`,
        requiresFreshPreview: true
      };
    }
    if (options.isMonthClosed) {
      const closed = await options.isMonthClosed(proposal.ledgerMonth);
      if (closed) {
        pushState(proposal, "failed", nowMs, "महिना बंद (Archived) आहे");
        return {
          ok: false,
          state: "failed",
          idempotencyKey: proposal.idempotencyKey,
          messageMr: `${proposal.ledgerMonthMr} हा महिना बंद (Month Closed) आहे; त्यात नोंद करता येणार नाही.`,
          requiresFreshPreview: true
        };
      }
    }
  }

  if (options.verifyPin) {
    const pinOk = await options.verifyPin();
    if (!pinOk) {
      pushState(proposal, "cancelled", nowMs, "PIN पडताळणी रद्द किंवा अयशस्वी");
      return {
        ok: false,
        state: "cancelled",
        idempotencyKey: proposal.idempotencyKey,
        messageMr: "PIN पडताळणी पूर्ण झाली नाही. कोणताही बदल केलेला नाही.",
        requiresFreshPreview: false
      };
    }
  }

  pushState(proposal, "confirmed", nowMs, "वापरकर्त्याने कृतीला स्पष्ट मंजुरी दिली");
  pushState(proposal, "executing", nowMs, "प्रमाणित आर्थिक सेवेद्वारे नोंद सुरू");
  globalInFlightKeys.add(proposal.idempotencyKey);

  try {
    if (proposal.actionKind === "collect_payment") {
      if (proposal.amountPaise === null || proposal.amountRupees === null) {
        throw new Error("रक्कम उपलब्ध नाही");
      }
      await options.executor.collectMonthlyPayment({
        ownerId: liveOwnerId,
        borrower: liveBorrower,
        ym: proposal.ledgerMonth,
        amountRupees: proposal.amountRupees,
        amountPaise: proposal.amountPaise,
        paymentDate: proposal.paymentDate,
        mode: proposal.mode,
        idempotencyKey: proposal.idempotencyKey
      });
    } else if (proposal.actionKind === "add_extra_principal") {
      if (!options.executor.addExtraPrincipal || proposal.amountPaise === null || proposal.amountRupees === null) {
        throw new Error("वाढीव उधारी सेवा उपलब्ध नाही");
      }
      await options.executor.addExtraPrincipal({
        ownerId: liveOwnerId,
        borrower: liveBorrower,
        amountRupees: proposal.amountRupees,
        amountPaise: proposal.amountPaise,
        note: proposal.note || "व्याज मित्र AI वाढीव उधारी",
        idempotencyKey: proposal.idempotencyKey
      });
    } else if (proposal.actionKind === "full_settlement") {
      if (!options.executor.closeAccount || proposal.amountRupees === null) {
        throw new Error("खाते बंद सेवा उपलब्ध नाही");
      }
      await options.executor.closeAccount({
        ownerId: liveOwnerId,
        borrower: liveBorrower,
        settlementAmountRupees: proposal.amountRupees,
        paymentDate: proposal.paymentDate,
        note: proposal.note || "व्याज मित्र AI सेटलमेंट",
        idempotencyKey: proposal.idempotencyKey
      });
    } else if (proposal.actionKind === "save_promise") {
      if (!options.executor.savePromise || !proposal.promiseDate) {
        throw new Error("वचन तारीख सेवा उपलब्ध नाही");
      }
      await options.executor.savePromise({
        ownerId: liveOwnerId,
        borrower: liveBorrower,
        promiseDate: proposal.promiseDate,
        amountRupees: proposal.amountRupees,
        note: proposal.note || "व्याज मित्र AI वचन नोंद",
        idempotencyKey: proposal.idempotencyKey
      });
    }

    committedSet.add(proposal.idempotencyKey);
    pushState(proposal, "committed", Date.now(), "नोंद सुरक्षितपणे जतन झाली");
    return {
      ok: true,
      state: "committed",
      idempotencyKey: proposal.idempotencyKey,
      messageMr: `✅ यशस्वी! ${proposal.borrowerName} यांची नोंद सुरक्षितपणे जतन झाली.`,
      requiresFreshPreview: false
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err || "अज्ञात त्रुटी");
    pushState(proposal, "failed", Date.now(), errMsg);
    return {
      ok: false,
      state: "failed",
      idempotencyKey: proposal.idempotencyKey,
      messageMr: `नोंद जतन करताना अडचण आली: ${errMsg}`,
      requiresFreshPreview: true
    };
  } finally {
    globalInFlightKeys.delete(proposal.idempotencyKey);
  }
}

export function serializePendingProposal(proposal: ActionProposal): string {
  const payload: SerializedActionProposal = {
    version: 1,
    id: proposal.id,
    idempotencyKey: proposal.idempotencyKey,
    ownerId: proposal.ownerId,
    actionKind: proposal.actionKind,
    borrowerId: proposal.borrowerId,
    borrowerName: proposal.borrowerName,
    expectedDocVersion: proposal.expectedDocVersion,
    openAccountFirst: proposal.openAccountFirst,
    ledgerMonth: proposal.ledgerMonth,
    ledgerMonthMr: proposal.ledgerMonthMr,
    paymentDate: proposal.paymentDate,
    amountPaiseStr: proposal.amountPaise !== null ? proposal.amountPaise.toString() : null,
    amountRupees: proposal.amountRupees,
    mode: proposal.mode,
    note: proposal.note,
    promiseDate: proposal.promiseDate,
    createdAtMs: proposal.createdAtMs,
    expiresAtMs: proposal.expiresAtMs,
    state: proposal.state,
    summaryMr: proposal.summaryMr,
    history: proposal.history
  };
  return JSON.stringify(payload);
}

export function restorePendingProposal(rawJson: string, nowMs = Date.now()): ActionProposal | null {
  try {
    const parsed = JSON.parse(rawJson) as SerializedActionProposal;
    if (!parsed || parsed.version !== 1 || !parsed.idempotencyKey || !parsed.ownerId) {
      return null;
    }
    const restored: ActionProposal = {
      id: parsed.id,
      idempotencyKey: parsed.idempotencyKey,
      ownerId: parsed.ownerId,
      actionKind: parsed.actionKind,
      borrowerId: parsed.borrowerId,
      borrowerName: parsed.borrowerName,
      expectedDocVersion: parsed.expectedDocVersion,
      openAccountFirst: Boolean(parsed.openAccountFirst),
      ledgerMonth: parsed.ledgerMonth,
      ledgerMonthMr: parsed.ledgerMonthMr,
      paymentDate: parsed.paymentDate,
      amountPaise: parsed.amountPaiseStr !== null ? BigInt(parsed.amountPaiseStr) : null,
      amountRupees: parsed.amountRupees,
      mode: parsed.mode,
      note: parsed.note,
      promiseDate: parsed.promiseDate,
      createdAtMs: parsed.createdAtMs,
      expiresAtMs: parsed.expiresAtMs,
      state: parsed.state,
      summaryMr: parsed.summaryMr,
      history: Array.isArray(parsed.history) ? parsed.history : []
    };
    if (restored.state === "previewed" && nowMs > restored.expiresAtMs) {
      pushState(restored, "expired", nowMs, "अ‍ॅप पुन्हा सुरू झाल्यावर जुना प्रिव्ह्यू कालबाह्य ठरला");
    }
    return restored;
  } catch {
    return null;
  }
}