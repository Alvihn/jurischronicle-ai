import React, { useState, useMemo } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle,
  XCircle,
  Calculator,
  Calendar,
  Layers,
  FileCheck,
  RefreshCw,
  Download,
  ArrowRight,
  Copy,
  Plus,
  Trash2,
  Check,
  Stethoscope,
  Info,
  Clock,
  AlertCircle,
  Sparkles,
  Search,
  X,
  Building,
  CheckCircle2,
  FileSpreadsheet,
  History,
  FileSignature,
  Fingerprint,
  UserCheck,
  ShieldAlert,
  ArrowRightLeft,
  MessageSquare,
} from 'lucide-react';
import {
  MedicalRecordEvent,
  GuardrailAuditReport,
  runDeterministicAudit,
  DuplicateBillingFinding,
  TreatmentGapFinding,
  analyzeTreatmentContinuityGaps,
  filterEventsByProvider,
  getProviderBillingSummary,
  ProviderBillingSummary,
} from '../utils/guardrails';
import { safeCopyToClipboard } from '../utils/clipboard';
import {
  generateChronologyCsv,
  generateBillingLedgerCsv,
  generateProviderSummaryCsv,
  downloadCsvFile,
} from '../utils/csvExport';
import { AuditTrailEntry, generateAuditTrailCsv, verifyAuditChain } from '../utils/auditTrail';
import { AuditPayload } from '../api/client';

/**
 * Analyzes the medical chronology for significant gaps between treatment dates,
 * flagging care continuity issues that could impact demand letter settlement value.
 */
export function analyzeChronologyGaps(
  events: MedicalRecordEvent[],
  thresholdDays: number = 30
): TreatmentGapFinding[] {
  return analyzeTreatmentContinuityGaps(events, thresholdDays);
}

interface GuardrailsInspectorProps {
  events: MedicalRecordEvent[];
  claimedSpecialsTotal: number;
  dateOfLoss: string;
  onAutoSortEvents: () => void;
  onReconcileLedger: (newTotal: number) => void;
  onInjectDuplicateCharge?: () => void;
  onResolveDuplicateFinding: (eventIds: string[]) => void;
  auditTrail?: AuditTrailEntry[]; // newest first
  onAddAuditEntry?: (payload: AuditPayload) => void;
}

export const GuardrailsInspector: React.FC<GuardrailsInspectorProps> = ({
  events,
  claimedSpecialsTotal,
  dateOfLoss,
  onAutoSortEvents,
  onReconcileLedger,
  onInjectDuplicateCharge,
  onResolveDuplicateFinding,
  auditTrail = [],
  onAddAuditEntry,
}) => {
  const [gapThreshold, setGapThreshold] = useState<number>(30);
  const [copiedGapId, setCopiedGapId] = useState<string | null>(null);
  const [providerFilter, setProviderFilter] = useState<string>('');

  // Audit Trail filtering & manual note state
  const [auditSearchQuery, setAuditSearchQuery] = useState<string>('');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('ALL');
  const [isAddNoteModalOpen, setIsAddNoteModalOpen] = useState<boolean>(false);
  const [noteTarget, setNoteTarget] = useState<string>(events[0]?.eventId || 'EVT-001');
  const [noteText, setNoteText] = useState<string>('');
  const [noteRationale, setNoteRationale] = useState<string>('Evidentiary clarification per attorney review');

  const activeTrail = auditTrail;

  // Recompute the SHA-256 hash chain in the browser (oldest first) rather than trusting the server's verdict
  const chainVerification = useMemo(() => verifyAuditChain([...auditTrail].reverse()), [auditTrail]);

  const filteredAuditTrail = useMemo(() => {
    return activeTrail.filter((entry) => {
      const matchesAction = auditActionFilter === 'ALL' || entry.actionType === auditActionFilter;
      if (!matchesAction) return false;
      if (!auditSearchQuery.trim()) return true;
      const q = auditSearchQuery.toLowerCase().trim();
      return (
        entry.summary.toLowerCase().includes(q) ||
        entry.actor.toLowerCase().includes(q) ||
        entry.targetEntityId.toLowerCase().includes(q) ||
        entry.targetDescription.toLowerCase().includes(q) ||
        (entry.details?.legalRationale && entry.details.legalRationale.toLowerCase().includes(q))
      );
    });
  }, [activeTrail, auditActionFilter, auditSearchQuery]);

  const handleCreateManualAuditNote = (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteText.trim()) return;
    const targetEvt = events.find((evt) => evt.eventId === noteTarget);
    const targetDesc = targetEvt
      ? `${targetEvt.providerName} (${targetEvt.treatmentDate})`
      : `Record ${noteTarget}`;
    // The server stamps the actor, timestamp and chained hash
    onAddAuditEntry?.({
      actionType: 'MANUAL_EDIT',
      targetEntityId: noteTarget,
      targetDescription: targetDesc,
      summary: noteText.trim(),
      details: {
        fieldName: 'AttorneyEvidentiaryAnnotation',
        previousValue: 'Unannotated',
        newValue: noteText.trim(),
        legalRationale: noteRationale.trim() || 'Evidentiary clarification for demand disclosure',
      },
    });
    setNoteText('');
    setIsAddNoteModalOpen(false);
  };

  const providerSummaries = useMemo(() => getProviderBillingSummary(events), [events]);
  const totalAllBilled = useMemo(
    () => events.reduce((sum, e) => sum + (e.billedAmount || 0), 0),
    [events]
  );
  const filteredEvents = useMemo(() => filterEventsByProvider(events, providerFilter), [events, providerFilter]);
  const filteredTotalBilled = useMemo(
    () => filteredEvents.reduce((sum, e) => sum + (e.billedAmount || 0), 0),
    [filteredEvents]
  );
  const activeProviderSummary = useMemo(() => {
    if (!providerFilter.trim()) return null;
    const summaries = getProviderBillingSummary(events, providerFilter);
    return summaries.length === 1 ? summaries[0] : null;
  }, [events, providerFilter]);

  const auditReport: GuardrailAuditReport = runDeterministicAudit(
    events,
    claimedSpecialsTotal,
    dateOfLoss,
    gapThreshold
  );

  const duplicateFindings = auditReport.duplicateFindings || [];
  const totalDuplicateExposure = duplicateFindings.reduce(
    (sum, f) => sum + (f.totalDuplicatedAmount || 0),
    0
  );

  const careGaps: TreatmentGapFinding[] = auditReport.careContinuityGaps || [];
  const criticalGapsCount = careGaps.filter((g) => g.severity === 'CRITICAL').length;

  const handleCopyJustification = async (gap: TreatmentGapFinding) => {
    const textToCopy = `[CARE CONTINUITY JUSTIFICATION FOR DEMAND LETTER: ${gap.startDate} to ${gap.endDate} (${gap.elapsedDays} Days)]\n\nClinical Timeline Context: Following ${gap.precedingEvent.category} at ${gap.precedingEvent.providerName} on ${gap.startDate}, the claimant's subsequent encounter on ${gap.endDate} at ${gap.succeedingEvent.providerName} represented medically necessary treatment rather than an interruption or cessation of symptoms.\n\nDefense Rebuttal: ${gap.recommendedJustification}\n\nClinical Fact Verification: ${gap.precedingEvent.clinicalNarrative} -> ${gap.succeedingEvent.clinicalNarrative}`;
    await safeCopyToClipboard(textToCopy);
    setCopiedGapId(gap.gapId);
    setTimeout(() => setCopiedGapId(null), 2500);
  };

  return (
    <div className="flex-1 overflow-auto bg-slate-50 p-6 space-y-6">
      {/* Title & Introduction */}
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-6 h-6 text-emerald-600" />
              <h2 className="text-xl font-bold text-slate-900 font-serif">
                LexChron Deterministic Guardrails & Mathematical Verification Engine
              </h2>
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Zero-Hallucination rule-based validator enforcing financial ledger reconciliation, date sequence monotonicity, and duplicate CPT/overlapping billing integrity.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {onInjectDuplicateCharge && (
              <button
                onClick={onInjectDuplicateCharge}
                className="flex items-center gap-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer"
                title="Inject a duplicate charge to test real-time detection"
              >
                <Plus className="w-3.5 h-3.5 text-amber-700" />
                <span>Simulate Duplicate CPT Charge</span>
              </button>
            )}

            <button
              onClick={() => {
                const csv = generateChronologyCsv(events);
                const filename = `LexChron_Verified_Chronology_${new Date().toISOString().slice(0, 10)}.csv`;
                downloadCsvFile(csv, filename);
              }}
              className="flex items-center gap-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer"
              title="Export complete chronological encounters to CSV for case management software (Clio, Filevine, Smokeball)"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
              <span>Export Chronology CSV</span>
            </button>

            <button
              onClick={() => {
                const csv = generateBillingLedgerCsv(events, claimedSpecialsTotal);
                const filename = `LexChron_Billing_Ledger_${new Date().toISOString().slice(0, 10)}.csv`;
                downloadCsvFile(csv, filename);
              }}
              className="flex items-center gap-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer"
              title="Export verified provider billing ledger and mathematical reconciliation to CSV"
            >
              <Download className="w-3.5 h-3.5 text-blue-600" />
              <span>Export Ledger CSV</span>
            </button>

            <button
              onClick={() => {
                const reportBlob = new Blob([JSON.stringify(auditReport, null, 2)], {
                  type: 'application/json',
                });
                const url = URL.createObjectURL(reportBlob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `LexChron_Audit_Certificate_${Date.now()}.json`;
                a.click();
                URL.revokeObjectURL(url);
              }}
              className="flex items-center gap-1.5 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-slate-500" />
              <span>Audit JSON</span>
            </button>
          </div>
        </div>

        {/* Audit Metric Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* 1. Financial Reconciliation */}
          <div
            className={`p-5 rounded-lg border shadow-xs ${
              auditReport.isMathematicallyVerified
                ? 'bg-white border-emerald-300'
                : 'bg-rose-50 border-rose-300'
            }`}
          >
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Calculator className="w-4 h-4 text-slate-700" />
                Ledger Reconciliation
              </span>
              {auditReport.isMathematicallyVerified ? (
                <span className="bg-emerald-100 text-emerald-800 text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                  <CheckCircle className="w-3 h-3 text-emerald-600" /> Verified 0.00
                </span>
              ) : (
                <span className="bg-rose-100 text-rose-800 text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                  <XCircle className="w-3 h-3 text-rose-600" /> Variance: ${auditReport.varianceAmount.toFixed(2)}
                </span>
              )}
            </div>

            <div className="space-y-1 font-mono">
              <div className="flex justify-between text-xs text-slate-600">
                <span>Sum of Line Items:</span>
                <span className="font-semibold text-slate-900">
                  ${auditReport.totalLineItemsSum.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                </span>
              </div>
              <div className="flex justify-between text-xs text-slate-600">
                <span>Claimed Ledger:</span>
                <span className="font-semibold text-slate-900">
                  ${auditReport.claimedSpecialsTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                </span>
              </div>
              <div className="pt-2 border-t border-slate-200 flex justify-between text-xs font-bold">
                <span>Delta:</span>
                <span className={auditReport.isMathematicallyVerified ? 'text-emerald-700' : 'text-rose-700'}>
                  ${auditReport.varianceAmount.toFixed(2)}
                </span>
              </div>
            </div>

            {!auditReport.isMathematicallyVerified && (
              <button
                onClick={() => onReconcileLedger(auditReport.totalLineItemsSum)}
                className="mt-3 w-full bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium py-1.5 rounded transition-colors cursor-pointer"
              >
                Auto-Reconcile Ledger
              </button>
            )}
          </div>

          {/* 2. Chronological Sequence */}
          <div
            className={`p-5 rounded-lg border shadow-xs ${
              auditReport.dateSequenceValid
                ? 'bg-white border-emerald-300'
                : 'bg-amber-50 border-amber-300'
            }`}
          >
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-slate-700" />
                Date Monotonicity
              </span>
              {auditReport.dateSequenceValid ? (
                <span className="bg-emerald-100 text-emerald-800 text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                  <CheckCircle className="w-3 h-3 text-emerald-600" /> Monotonic Order
                </span>
              ) : (
                <span className="bg-amber-100 text-amber-800 text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3 text-amber-600" /> Inversion
                </span>
              )}
            </div>

            <p className="text-xs text-slate-600 leading-relaxed mb-3">
              Verifies encounters proceed chronologically post-date of loss ({dateOfLoss}) without backward date jumps.
            </p>

            {!auditReport.dateSequenceValid && (
              <button
                onClick={onAutoSortEvents}
                className="w-full bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium py-1.5 rounded transition-colors cursor-pointer flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Auto-Sort Timeline</span>
              </button>
            )}
          </div>

          {/* 3. Duplicate Billing & CPT Integrity */}
          <div
            className={`p-5 rounded-lg border shadow-xs ${
              !auditReport.duplicateBillingDetected
                ? 'bg-white border-emerald-300'
                : 'bg-amber-50 border-amber-400'
            }`}
          >
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-slate-700" />
                CPT & Date Overlaps
              </span>
              {!auditReport.duplicateBillingDetected ? (
                <span className="bg-emerald-100 text-emerald-800 text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                  <CheckCircle className="w-3 h-3 text-emerald-600" /> 0 Duplicates
                </span>
              ) : (
                <span className="bg-amber-100 text-amber-900 text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3 text-amber-700" /> {duplicateFindings.length} Conflicting
                </span>
              )}
            </div>

            <div className="space-y-1 text-xs text-slate-600">
              <div className="flex justify-between">
                <span>Duplicate CPT Findings:</span>
                <span className="font-bold text-slate-900">{duplicateFindings.length}</span>
              </div>
              <div className="flex justify-between">
                <span>Excess Exposure:</span>
                <span className="font-bold font-mono text-amber-900">
                  ${totalDuplicateExposure.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                </span>
              </div>
            </div>

            <p className="text-[11px] text-slate-500 mt-2">
              Audits identical provider codes on same service dates.
            </p>
          </div>

          {/* 4. Care Continuity & Treatment Gaps */}
          <div
            className={`p-5 rounded-lg border shadow-xs ${
              careGaps.length === 0
                ? 'bg-white border-emerald-300'
                : criticalGapsCount > 0
                ? 'bg-rose-50 border-rose-400'
                : 'bg-amber-50 border-amber-400'
            }`}
          >
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-slate-700" />
                Care Continuity
              </span>
              {careGaps.length === 0 ? (
                <span className="bg-emerald-100 text-emerald-800 text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                  <CheckCircle className="w-3 h-3 text-emerald-600" /> Continuous Care
                </span>
              ) : criticalGapsCount > 0 ? (
                <span className="bg-rose-100 text-rose-900 text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                  <AlertCircle className="w-3 h-3 text-rose-700" /> {criticalGapsCount} Critical Gap(s)
                </span>
              ) : (
                <span className="bg-amber-100 text-amber-900 text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3 text-amber-700" /> {careGaps.length} Gap(s) &gt;{gapThreshold}d
                </span>
              )}
            </div>

            <div className="space-y-1 text-xs text-slate-600">
              <div className="flex justify-between">
                <span>Treatment Gaps Flagged:</span>
                <span className="font-bold text-slate-900">{careGaps.length}</span>
              </div>
              <div className="flex justify-between">
                <span>Max Elapsed Days:</span>
                <span className="font-bold font-mono text-slate-900">
                  {careGaps.length > 0 ? `${Math.max(...careGaps.map((g) => g.elapsedDays))} days` : '0 days'}
                </span>
              </div>
            </div>

            <p className="text-[11px] text-slate-500 mt-2">
              Flags treatment lapses exploited by insurance defense to reduce settlement value.
            </p>
          </div>
        </div>

        {/* ================= DYNAMIC PROVIDER BILLING & SERVICE VOLUME SUMMARY CARD ================= */}
        <div className="bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center shadow-2xs">
                <Building className="w-5 h-5 text-blue-600" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900 font-serif">
                    Provider Billing & Service Breakdown
                  </h3>
                  <span className="bg-emerald-100 text-emerald-800 text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" /> Dynamic Live State
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Displays total billed amount and count of services per individual provider, calculated dynamically from current chronology records.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const csv = generateProviderSummaryCsv(providerSummaries);
                  const filename = `LexChron_Provider_Billing_Summary_${new Date().toISOString().slice(0, 10)}.csv`;
                  downloadCsvFile(csv, filename);
                }}
                className="flex items-center gap-1.5 text-xs text-blue-700 hover:text-blue-900 bg-white border border-blue-200 hover:border-blue-300 px-3 py-1.5 rounded-md font-medium transition-colors cursor-pointer shadow-2xs"
                title="Export provider billing totals and service counts to CSV"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-blue-600" />
                <span>Export Provider Breakdown CSV</span>
              </button>
            </div>
          </div>

          {/* Aggregate Overview Metrics Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-y sm:divide-y-0 divide-slate-100 bg-slate-50/50 border-b border-slate-200 text-xs">
            <div className="p-3.5">
              <span className="text-[11px] text-slate-500 font-medium block">Treating Providers:</span>
              <span className="text-sm font-bold text-slate-900 font-mono">
                {providerSummaries.length} Facilities / Physicians
              </span>
            </div>
            <div className="p-3.5">
              <span className="text-[11px] text-slate-500 font-medium block">Total Billed Specials:</span>
              <span className="text-sm font-bold text-blue-900 font-mono">
                ${totalAllBilled.toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </span>
            </div>
            <div className="p-3.5">
              <span className="text-[11px] text-slate-500 font-medium block">Total Service Encounters:</span>
              <span className="text-sm font-bold text-slate-900 font-mono">
                {events.length} Services Billed
              </span>
            </div>
            <div className="p-3.5">
              <span className="text-[11px] text-slate-500 font-medium block">Avg Cost / Service:</span>
              <span className="text-sm font-bold text-slate-900 font-mono">
                ${(events.length > 0 ? totalAllBilled / events.length : 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </span>
            </div>
          </div>

          {/* Dynamic Grid of Individual Provider Cards */}
          <div className="p-5">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {providerSummaries.map((summary) => {
                const isSelected = providerFilter.trim().toLowerCase() === summary.providerName.toLowerCase();
                return (
                  <div
                    key={summary.providerName}
                    onClick={() => setProviderFilter(isSelected ? '' : summary.providerName)}
                    className={`rounded-lg border p-4 transition-all cursor-pointer relative group flex flex-col justify-between ${
                      isSelected
                        ? 'border-blue-500 ring-2 ring-blue-500/20 bg-blue-50/40 shadow-xs'
                        : 'border-slate-200 bg-white hover:border-blue-300 hover:shadow-xs'
                    }`}
                  >
                    <div>
                      {/* Top Header of Provider Card */}
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <div className="space-y-0.5">
                          <h4 className="text-xs font-bold text-slate-900 group-hover:text-blue-700 transition-colors line-clamp-1">
                            {summary.providerName}
                          </h4>
                          {summary.facilityName && (
                            <p className="text-[11px] text-slate-500 line-clamp-1">
                              {summary.facilityName}
                            </p>
                          )}
                        </div>

                        {summary.hasDuplicateBilling ? (
                          <span
                            className="bg-amber-100 text-amber-900 text-[10px] font-bold px-1.5 py-0.5 rounded flex items-center gap-0.5 shrink-0"
                            title="Duplicate CPT code or overlapping billing date detected"
                          >
                            <AlertTriangle className="w-3 h-3 text-amber-700" /> Flagged
                          </span>
                        ) : (
                          <span
                            className="bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold px-1.5 py-0.5 rounded flex items-center gap-0.5 shrink-0"
                            title="Deterministic billing integrity verified"
                          >
                            <Check className="w-3 h-3 text-emerald-600" /> Clean
                          </span>
                        )}
                      </div>

                      {/* Primary Metrics: Total Billed Amount & Count of Services */}
                      <div className="bg-slate-50 rounded-md p-2.5 my-2.5 border border-slate-100 space-y-1.5">
                        <div className="flex items-baseline justify-between">
                          <span className="text-[11px] text-slate-500 font-medium">Total Billed:</span>
                          <div className="text-right">
                            <span className="text-sm font-bold font-mono text-slate-900">
                              ${summary.totalBilledAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </span>
                            <span className="ml-1.5 text-[10px] font-mono text-blue-700 bg-blue-100/60 px-1 py-0.2 rounded font-semibold">
                              {summary.percentageOfTotal}%
                            </span>
                          </div>
                        </div>

                        <div className="flex items-baseline justify-between">
                          <span className="text-[11px] text-slate-500 font-medium">Count of Services:</span>
                          <span className="text-xs font-bold font-mono text-slate-800 bg-white px-2 py-0.5 rounded border border-slate-200">
                            {summary.encounterCount} {summary.encounterCount === 1 ? 'service' : 'services'}
                          </span>
                        </div>

                        {/* Progress Bar Showing Share of Total Case Billed Amount */}
                        <div className="pt-1">
                          <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                            <div
                              className="bg-blue-600 h-1.5 rounded-full transition-all duration-300"
                              style={{ width: `${Math.min(100, summary.percentageOfTotal)}%` }}
                            />
                          </div>
                        </div>
                      </div>

                      {/* Categories & CPT Codes */}
                      <div className="space-y-1 text-[11px]">
                        {summary.categories && summary.categories.length > 0 && (
                          <div className="flex flex-wrap gap-1 mb-1">
                            {summary.categories.map((cat) => (
                              <span
                                key={cat}
                                className="bg-slate-100 text-slate-700 text-[10px] px-1.5 py-0.5 rounded font-medium"
                              >
                                {cat}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="flex items-center gap-1 text-slate-500 text-[10px] overflow-hidden text-ellipsis whitespace-nowrap">
                          <span className="font-semibold text-slate-600">CPTs:</span>
                          <span className="font-mono text-blue-700">
                            {summary.cptCodes.join(', ') || 'N/A'}
                          </span>
                        </div>

                        <div className="flex items-center gap-1 text-slate-500 text-[10px]">
                          <span className="font-semibold text-slate-600">Dates:</span>
                          <span className="font-mono text-slate-700">
                            {summary.earliestDate === summary.latestDate
                              ? summary.earliestDate
                              : `${summary.earliestDate} to ${summary.latestDate}`}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Card Footer Button */}
                    <div className="pt-3 mt-2 border-t border-slate-100 flex items-center justify-between">
                      <span className="text-[10px] text-slate-400">
                        Avg: ${(summary.totalBilledAmount / (summary.encounterCount || 1)).toLocaleString('en-US', { maximumFractionDigits: 0 })}/svc
                      </span>
                      <span
                        className={`text-[11px] font-semibold transition-colors flex items-center gap-1 ${
                          isSelected ? 'text-blue-700' : 'text-slate-500 group-hover:text-blue-600'
                        }`}
                      >
                        {isSelected ? '✓ Filter Active' : 'Filter Encounters →'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* ================= PROVIDER NAME FILTER & BILLING PATTERN INSPECTOR ================= */}
        <div className="bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Building className="w-4 h-4 text-blue-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  Provider & Facility Billing Filter
                </h3>
                {providerFilter.trim() ? (
                  <span className="bg-blue-100 text-blue-800 text-[11px] font-bold px-2 py-0.5 rounded-full">
                    {filteredEvents.length} of {events.length} Events Matching
                  </span>
                ) : (
                  <span className="bg-slate-200 text-slate-700 text-[11px] font-medium px-2 py-0.5 rounded-full">
                    {events.length} Total Encounters Across {providerSummaries.length} Facilities
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Quickly locate, isolate, and verify billing integrity, CPT code patterns, and fee schedules for specific treatment facilities.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const csv = generateChronologyCsv(filteredEvents);
                  const cleanName = providerFilter.trim()
                    ? providerFilter.trim().replace(/[^a-zA-Z0-9]/g, '_')
                    : 'All_Providers';
                  const filename = `LexChron_${cleanName}_Encounters_${new Date().toISOString().slice(0, 10)}.csv`;
                  downloadCsvFile(csv, filename);
                }}
                className="flex items-center gap-1.5 text-xs text-blue-700 hover:text-blue-900 bg-white border border-blue-200 hover:border-blue-300 px-2.5 py-1 rounded transition-colors cursor-pointer"
                title="Export matching facility events as CSV"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Export {providerFilter.trim() ? 'Filtered' : 'Facility'} CSV</span>
              </button>

              {providerFilter.trim() && (
                <button
                  type="button"
                  onClick={() => setProviderFilter('')}
                  className="flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900 bg-white border border-slate-300 px-2.5 py-1 rounded transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Reset Provider Filter</span>
                </button>
              )}
            </div>
          </div>

          <div className="p-4 space-y-3.5">
            {/* Text Input with Search Icon and Clear Button */}
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <Search className="w-4 h-4 text-slate-400" />
              </div>
              <input
                type="text"
                value={providerFilter}
                onChange={(e) => setProviderFilter(e.target.value)}
                placeholder="Filter events by provider or facility name (e.g. St. Jude, Dr. Vance, Blake, Oakland PT)..."
                className="w-full pl-9 pr-9 py-2 bg-white border border-slate-300 rounded-md text-xs placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all font-sans"
              />
              {providerFilter && (
                <button
                  type="button"
                  onClick={() => setProviderFilter('')}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-slate-400 hover:text-slate-600 cursor-pointer"
                  title="Clear filter"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Quick Provider Chips */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                Quick Facility Filter:
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setProviderFilter('')}
                  className={`text-xs px-2.5 py-1 rounded-full border transition-all cursor-pointer font-medium ${
                    !providerFilter.trim()
                      ? 'bg-blue-600 text-white border-blue-600 shadow-2xs font-semibold'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border-slate-200'
                  }`}
                >
                  All Facilities ({events.length})
                </button>
                {providerSummaries.map((summary) => {
                  const isSelected = providerFilter.trim().toLowerCase() === summary.providerName.toLowerCase();
                  return (
                    <button
                      key={summary.providerName}
                      type="button"
                      onClick={() => setProviderFilter(isSelected ? '' : summary.providerName)}
                      className={`text-xs px-2.5 py-1 rounded-full border transition-all cursor-pointer flex items-center gap-1.5 ${
                        isSelected
                          ? 'bg-blue-600 text-white border-blue-600 shadow-2xs font-semibold'
                          : 'bg-white hover:bg-slate-100 text-slate-700 border-slate-300'
                      }`}
                    >
                      <span>{summary.providerName}</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${
                          isSelected ? 'bg-blue-800 text-blue-100' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {summary.encounterCount} · ${summary.totalBilledAmount.toLocaleString()}
                      </span>
                      {summary.hasDuplicateBilling && (
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500" title="Duplicate billing detected" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Facility Billing Pattern Deep-Dive & Filtered Summary Banner */}
            {providerFilter.trim() && (
              <div className="rounded-md border border-blue-200 bg-blue-50/50 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Building className="w-4 h-4 text-blue-700" />
                    <span className="text-xs font-bold text-slate-900">
                      Active Facility Filter: &ldquo;{providerFilter}&rdquo;
                    </span>
                    <span className="text-[11px] font-mono text-slate-600">
                      ({filteredEvents.length} encounter{filteredEvents.length > 1 ? 's' : ''})
                    </span>
                  </div>

                  <div className="flex items-center gap-3 font-mono text-xs">
                    <span className="text-slate-600">Filtered Facility Specials:</span>
                    <span className="font-bold text-blue-900 bg-white px-2 py-0.5 rounded border border-blue-200">
                      ${filteredTotalBilled.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                </div>

                {/* Billing pattern verification highlights for this facility */}
                {activeProviderSummary ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-blue-200/60 text-xs">
                    <div className="bg-white p-2.5 rounded border border-blue-100">
                      <span className="text-[11px] text-slate-500 block">Service Date Span:</span>
                      <span className="font-semibold text-slate-800 font-mono">
                        {activeProviderSummary.earliestDate === activeProviderSummary.latestDate
                          ? activeProviderSummary.earliestDate
                          : `${activeProviderSummary.earliestDate} to ${activeProviderSummary.latestDate}`}
                      </span>
                    </div>

                    <div className="bg-white p-2.5 rounded border border-blue-100">
                      <span className="text-[11px] text-slate-500 block">Itemized CPT Codes:</span>
                      <span className="font-semibold text-slate-800 font-mono">
                        {activeProviderSummary.cptCodes.join(', ') || 'None itemized'}
                      </span>
                    </div>

                    <div className="bg-white p-2.5 rounded border border-blue-100">
                      <span className="text-[11px] text-slate-500 block">Billing Pattern Audit:</span>
                      {activeProviderSummary.hasDuplicateBilling ? (
                        <span className="text-amber-800 font-bold flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600" /> Duplicate/Overlap Flagged
                        </span>
                      ) : (
                        <span className="text-emerald-700 font-bold flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Verified Clean Pattern
                        </span>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            )}

            {/* Filtered Events Billing Pattern Table */}
            <div className="border border-slate-200 rounded-md overflow-hidden">
              <div className="bg-slate-100 px-3 py-2 border-b border-slate-200 flex justify-between items-center text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                <span>
                  {providerFilter.trim() ? `Filtered Encounters (${filteredEvents.length})` : 'All Medical Facility Encounters'}
                </span>
                <span className="font-mono text-slate-500">
                  Subtotal: ${filteredTotalBilled.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                </span>
              </div>

              {filteredEvents.length === 0 ? (
                <div className="p-6 text-center space-y-1">
                  <p className="text-xs text-slate-600 font-medium">
                    No medical events match &ldquo;{providerFilter}&rdquo;.
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Try typing a different doctor, clinic, hospital name, or click &ldquo;All Facilities&rdquo;.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-200 max-h-72 overflow-auto text-xs">
                  {filteredEvents.map((evt) => {
                    const hasDup = duplicateFindings.some(
                      (d) => d.affectedEventIds.includes(evt.eventId)
                    );

                    return (
                      <div
                        key={evt.eventId}
                        className={`p-3 transition-colors ${
                          hasDup ? 'bg-amber-50/50 hover:bg-amber-50' : 'bg-white hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-slate-900">{evt.providerName}</span>
                              <span className="text-[10px] bg-slate-100 text-slate-700 font-medium px-1.5 py-0.2 rounded">
                                {evt.category}
                              </span>
                              {hasDup && (
                                <span className="text-[10px] bg-amber-100 text-amber-900 font-bold px-1.5 py-0.2 rounded flex items-center gap-1">
                                  <AlertTriangle className="w-3 h-3 text-amber-700" /> Duplicate CPT / Overlap
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 flex items-center gap-2">
                              <span>Facility: {evt.facilityName}</span>
                              <span>·</span>
                              <span>Date: {evt.treatmentDate}</span>
                              <span>·</span>
                              <span className="text-blue-700 font-mono">CPT: {evt.cptCodes.join(', ') || 'N/A'}</span>
                            </div>
                          </div>

                          <div className="text-right font-mono">
                            <span className="font-bold text-slate-900 text-xs">
                              ${evt.billedAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </span>
                            <div className="text-[10px] text-slate-400">
                              Citation: Page {evt.citation.pageNumber}
                            </div>
                          </div>
                        </div>

                        <p className="text-[11px] text-slate-600 mt-1 line-clamp-1 italic">
                          &ldquo;{evt.clinicalNarrative}&rdquo;
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ================= DEDICATED DUPLICATE CPT & OVERLAPPING BILLING PANEL ================= */}
        <div className="bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Layers className="w-4 h-4 text-blue-600" />
                Duplicate CPT Code & Overlapping Billing Dates Inspector
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Identifies duplicate procedure billing, repeat evaluations without modifiers, and overlapping same-day service encounters.
              </p>
            </div>

            {duplicateFindings.length > 0 && (
              <span className="bg-amber-100 text-amber-900 font-mono text-xs font-bold px-2.5 py-1 rounded">
                Risk Exposure: ${totalDuplicateExposure.toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </span>
            )}
          </div>

          {duplicateFindings.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
                <Check className="w-5 h-5" />
              </div>
              <h4 className="text-sm font-bold text-slate-900">No Duplicate CPT Codes or Overlapping Dates Detected</h4>
              <p className="text-xs text-slate-500 max-w-lg mx-auto">
                {(() => {
                  const codes = Array.from(new Set(events.flatMap((e) => e.cptCodes)));
                  return codes.length
                    ? `All procedure codes (CPT ${codes.join(', ')}) are billed with unique service dates and proper provider separation.`
                    : 'No CPT-coded charges have been extracted for this case yet.';
                })()}
              </p>
              {onInjectDuplicateCharge && (
                <div className="pt-2">
                  <button
                    onClick={onInjectDuplicateCharge}
                    className="inline-flex items-center gap-1.5 text-xs text-blue-600 hover:text-blue-800 font-semibold underline cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Click here to simulate a duplicate charge</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {duplicateFindings.map((finding) => {
                const conflictingEvents = events.filter((e) =>
                  finding.affectedEventIds.includes(e.eventId)
                );

                return (
                  <div key={finding.findingId} className="p-5 space-y-3 bg-amber-50/40">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-xs text-slate-900">
                            {finding.type === 'EXACT_CPT_DUPLICATE'
                              ? `Exact Duplicate CPT ${finding.cptCode}`
                              : 'Overlapping Provider Encounter Date'}
                          </span>
                          <span className="bg-amber-200 text-amber-950 text-[10px] font-bold px-1.5 py-0.2 rounded font-mono">
                            POTENTIAL ERROR
                          </span>
                          <span className="text-xs font-mono text-slate-600">
                            Date of Service: <span className="font-bold">{finding.treatmentDate}</span>
                          </span>
                        </div>
                        <div className="text-xs text-slate-700">
                          Provider: <span className="font-semibold text-slate-900">{finding.providerName}</span> · Facility: {finding.facilityName}
                        </div>
                        <p className="text-xs text-slate-600 leading-relaxed max-w-3xl">
                          {finding.description}
                        </p>
                      </div>

                      <div className="text-right">
                        <div className="text-[10px] text-slate-500 uppercase tracking-wider font-semibold">
                          Duplicate Exposure
                        </div>
                        <div className="font-mono font-bold text-sm text-rose-700">
                          +${finding.totalDuplicatedAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </div>
                        <button
                          onClick={() => onResolveDuplicateFinding(finding.affectedEventIds)}
                          className="mt-2 flex items-center gap-1 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold px-3 py-1 rounded shadow-xs transition-colors cursor-pointer"
                          title="Removes duplicate entry and balances ledger"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>Auto-Resolve: Consolidate Bill</span>
                        </button>
                      </div>
                    </div>

                    {/* Breakdown of conflicting records */}
                    <div className="bg-white rounded border border-amber-200 p-3 space-y-2">
                      <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider block">
                        Conflicting Chronology Records:
                      </span>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                        {conflictingEvents.map((evt, idx) => (
                          <div key={evt.eventId} className="p-2.5 rounded bg-slate-50 border border-slate-200 space-y-1">
                            <div className="flex justify-between items-center font-mono">
                              <span className="font-bold text-slate-900">
                                #{idx + 1}: {evt.eventId}
                              </span>
                              <span className="font-bold text-emerald-800">
                                ${evt.billedAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                              </span>
                            </div>
                            <p className="text-slate-600 text-[11px] line-clamp-2">{evt.clinicalNarrative}</p>
                            <div className="text-[10px] text-blue-700 font-mono">
                              CPT: {evt.cptCodes.join(', ')} · Source: Page {evt.citation.pageNumber}
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="text-[11px] text-amber-900 flex items-start gap-1.5 pt-1">
                        <Info className="w-3.5 h-3.5 shrink-0 text-amber-700 mt-0.5" />
                        <span>
                          <strong className="font-semibold">Legal Tech Recommendation: </strong>
                          {finding.recommendation}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* ================= DEDICATED CARE CONTINUITY & TREATMENT GAP ANALYZER ================= */}
        <div className="bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-indigo-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  Care Continuity & Treatment Gap Analyzer
                </h3>
                {careGaps.length > 0 ? (
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                      criticalGapsCount > 0
                        ? 'bg-rose-100 text-rose-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {careGaps.length} Gap{careGaps.length > 1 ? 's' : ''} Flagged (&gt;{gapThreshold}d)
                  </span>
                ) : (
                  <span className="bg-emerald-100 text-emerald-800 text-[11px] font-bold px-2 py-0.5 rounded-full">
                    Continuous Care Verified (&le;{gapThreshold}d)
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Evaluates treatment intervals to preempt insurer arguments of symptom cessation, intervening causation, or failure to mitigate damages.
              </p>
            </div>

            {/* Threshold Selector Tabs */}
            <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-md border border-slate-200 text-xs">
              <span className="text-[11px] font-medium text-slate-500 px-1.5">Threshold:</span>
              <button
                type="button"
                onClick={() => setGapThreshold(30)}
                className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                  gapThreshold === 30
                    ? 'bg-white text-indigo-900 shadow-xs border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                30 Days (Standard)
              </button>
              <button
                type="button"
                onClick={() => setGapThreshold(45)}
                className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                  gapThreshold === 45
                    ? 'bg-white text-indigo-900 shadow-xs border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                45 Days
              </button>
              <button
                type="button"
                onClick={() => setGapThreshold(60)}
                className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors cursor-pointer ${
                  gapThreshold === 60
                    ? 'bg-white text-indigo-900 shadow-xs border border-slate-200'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                60 Days (Strict)
              </button>
            </div>
          </div>

          {careGaps.length === 0 ? (
            <div className="p-8 text-center bg-emerald-50/40">
              <CheckCircle className="w-9 h-9 text-emerald-600 mx-auto mb-2" />
              <h4 className="text-sm font-bold text-slate-900">
                No Treatment Continuity Lapses Found Exceeding {gapThreshold} Days
              </h4>
              <p className="text-xs text-slate-600 max-w-xl mx-auto mt-1">
                All clinical encounters across EMS, Emergency Inpatient, Specialist Consultations, Surgical Interventions, and Physical Therapy maintain continuous cadence. Insurance defense cannot assert symptom resolution based on care interruption.
              </p>
            </div>
          ) : (
            <div className="p-5 space-y-4">
              <div className="text-xs text-slate-600 bg-amber-50/70 border border-amber-200 p-3 rounded-md flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong className="font-semibold text-amber-950">
                    Why Care Continuity Gaps Impact Settlement Value:
                  </strong>{' '}
                  Insurance claim software (e.g. Colossus, ClaimIQ) automatically de-values bodily injury claims when lapses in medical treatment exceed 30 days, asserting that injuries resolved and subsequent treatments stem from unrelated intervening accidents. LexChron flags these gaps and generates specific clinical rebuttals to preempt defense discount algorithms.
                </div>
              </div>

              {careGaps.map((gap) => {
                const isCopied = copiedGapId === gap.gapId;
                const isCritical = gap.severity === 'CRITICAL';

                return (
                  <div
                    key={gap.gapId}
                    className={`rounded-lg border p-4 space-y-3.5 transition-shadow shadow-xs ${
                      isCritical
                        ? 'border-rose-300 bg-rose-50/20'
                        : 'border-amber-300 bg-amber-50/20'
                    }`}
                  >
                    {/* Top Row: Severity & Days */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 pb-3">
                      <div className="flex items-center gap-2">
                        <span
                          className={`text-[11px] font-bold px-2 py-0.5 rounded font-mono uppercase tracking-wide ${
                            isCritical
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {gap.severity} GAP ({gap.elapsedDays} DAYS)
                        </span>
                        <span className="text-xs font-semibold text-slate-900">
                          {gap.startDate} &rarr; {gap.endDate}
                        </span>
                      </div>

                      <button
                        onClick={() => handleCopyJustification(gap)}
                        className={`flex items-center gap-1.5 px-3 py-1 rounded text-xs font-medium border transition-colors cursor-pointer ${
                          isCopied
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-300 font-semibold'
                            : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-300'
                        }`}
                      >
                        {isCopied ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Rebuttal Copied to Clipboard</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>Copy Demand Letter Rebuttal</span>
                          </>
                        )}
                      </button>
                    </div>

                    {/* Timeline Sequence Connector */}
                    <div className="grid grid-cols-1 md:grid-cols-7 gap-2 items-center">
                      {/* Preceding Encounter */}
                      <div className="md:col-span-3 bg-white p-3 rounded-md border border-slate-200 shadow-2xs space-y-1">
                        <div className="flex justify-between items-center text-xs">
                          <span className="font-bold text-slate-900 truncate">
                            {gap.precedingEvent.providerName}
                          </span>
                          <span className="font-mono text-slate-500 text-[11px]">
                            {gap.precedingEvent.treatmentDate}
                          </span>
                        </div>
                        <div className="inline-block bg-slate-100 text-slate-700 text-[10px] font-medium px-1.5 py-0.2 rounded">
                          {gap.precedingEvent.category}
                        </div>
                        <p className="text-[11px] text-slate-600 line-clamp-2">
                          {gap.precedingEvent.clinicalNarrative}
                        </p>
                        <div className="text-[10px] text-blue-700 font-mono">
                          Source: Page {gap.precedingEvent.citation.pageNumber} · ${gap.precedingEvent.billedAmount.toLocaleString()}
                        </div>
                      </div>

                      {/* Bridge Arrow */}
                      <div className="md:col-span-1 flex flex-col items-center justify-center py-2 text-center">
                        <span
                          className={`text-xs font-extrabold font-mono px-2 py-0.5 rounded-full ${
                            isCritical
                              ? 'bg-rose-200 text-rose-900'
                              : 'bg-amber-200 text-amber-900'
                          }`}
                        >
                          +{gap.elapsedDays} Days
                        </span>
                        <div className="hidden md:flex items-center text-slate-400 mt-1">
                          <ArrowRight className="w-5 h-5 text-slate-400" />
                        </div>
                      </div>

                      {/* Succeeding Encounter */}
                      <div className="md:col-span-3 bg-white p-3 rounded-md border border-slate-200 shadow-2xs space-y-1">
                        <div className="flex justify-between items-center text-xs">
                          <span className="font-bold text-slate-900 truncate">
                            {gap.succeedingEvent.providerName}
                          </span>
                          <span className="font-mono text-slate-500 text-[11px]">
                            {gap.succeedingEvent.treatmentDate}
                          </span>
                        </div>
                        <div className="inline-block bg-slate-100 text-slate-700 text-[10px] font-medium px-1.5 py-0.2 rounded">
                          {gap.succeedingEvent.category}
                        </div>
                        <p className="text-[11px] text-slate-600 line-clamp-2">
                          {gap.succeedingEvent.clinicalNarrative}
                        </p>
                        <div className="text-[10px] text-blue-700 font-mono">
                          Source: Page {gap.succeedingEvent.citation.pageNumber} · ${gap.succeedingEvent.billedAmount.toLocaleString()}
                        </div>
                      </div>
                    </div>

                    {/* Defense Settlement Risk Box */}
                    <div className="bg-rose-50/70 border border-rose-200 rounded-md p-3 space-y-1">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-rose-950">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                        <span>Insurance Defense Settlement Valuation Risk:</span>
                      </div>
                      <p className="text-xs text-rose-900 leading-relaxed">
                        {gap.settlementRiskAnalysis}
                      </p>
                    </div>

                    {/* Recommended Justification Box */}
                    <div className="bg-indigo-50/60 border border-indigo-200 rounded-md p-3 space-y-1">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-indigo-950">
                        <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                        <span>Demand Letter Strategic Rebuttal (Evidence-Based Justification):</span>
                      </div>
                      <p className="text-xs text-indigo-950 leading-relaxed font-serif italic">
                        &ldquo;{gap.recommendedJustification}&rdquo;
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* ================= HIGH-COMPLIANCE LEGAL AUDIT TRAIL & CHAIN OF CUSTODY ================= */}
        <div className="bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-emerald-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  Legal Audit Trail & Chain of Custody (FRE 901/902 Record-Keeping)
                </h3>
                <span className="bg-emerald-100 text-emerald-800 text-[11px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                  <Fingerprint className="w-3 h-3 text-emerald-700" />
                  {activeTrail.length} Recorded Actions
                </span>
                <span
                  className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                    chainVerification.valid ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                  }`}
                  title="SHA-256 hash chain recomputed in this browser"
                >
                  {chainVerification.valid
                    ? 'Hash chain verified'
                    : `Hash chain BROKEN at entry #${(chainVerification.brokenAt ?? 0) + 1}`}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                High-compliance immutable audit log recording all manual chronology edits, deletions, additions, and ledger reconciliations with cryptographic verification hashes.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const csv = generateAuditTrailCsv(activeTrail);
                  const filename = `LexChron_Chain_Of_Custody_Audit_Trail_${new Date().toISOString().slice(0, 10)}.csv`;
                  downloadCsvFile(csv, filename);
                }}
                className="flex items-center gap-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer shadow-2xs"
                title="Export complete chronological audit log to CSV for legal discovery disclosure"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                <span>Export Audit Log (CSV)</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const blob = new Blob([JSON.stringify(activeTrail, null, 2)], {
                    type: 'application/json',
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `LexChron_Legal_Audit_Certificate_${Date.now()}.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="flex items-center gap-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer shadow-2xs"
                title="Export cryptographically signed legal audit JSON certificate"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                <span>Certificate (JSON)</span>
              </button>

              <button
                type="button"
                onClick={() => setIsAddNoteModalOpen(true)}
                className="flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer shadow-xs"
              >
                <FileSignature className="w-3.5 h-3.5 text-emerald-400" />
                <span>Record Legal Notation</span>
              </button>
            </div>
          </div>

          {/* Filter Bar & Search */}
          <div className="p-4 border-b border-slate-200 bg-slate-50/50 flex flex-wrap items-center justify-between gap-3 text-xs">
            {/* Action Type Filters */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mr-1">Filter:</span>
              {[
                { id: 'ALL', label: 'All Records' },
                { id: 'MANUAL_EDIT', label: 'Manual Edits' },
                { id: 'LEDGER_RECONCILIATION', label: 'Ledger Reconciliations' },
                { id: 'MANUAL_DELETION', label: 'Deletions' },
                { id: 'MANUAL_ADDITION', label: 'Additions' },
                { id: 'CHRONOLOGY_AUTO_SORT', label: 'Auto-Sorts' },
                { id: 'DUPLICATE_CONSOLIDATION', label: 'Duplicate Consolidations' },
                { id: 'INITIAL_OCR_INGESTION', label: 'OCR Ingestion' },
              ].map((filter) => (
                <button
                  key={filter.id}
                  type="button"
                  onClick={() => setAuditActionFilter(filter.id)}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer border ${
                    auditActionFilter === filter.id
                      ? 'bg-slate-900 text-white border-slate-900 shadow-2xs'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {filter.label}
                </button>
              ))}
            </div>

            {/* Audit Search Box */}
            <div className="relative min-w-[240px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
              <input
                type="text"
                value={auditSearchQuery}
                onChange={(e) => setAuditSearchQuery(e.target.value)}
                placeholder="Search audit trail by actor, entity, or rationale..."
                className="w-full pl-8 pr-7 py-1.5 bg-white border border-slate-300 rounded-md text-xs placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-slate-900"
              />
              {auditSearchQuery && (
                <button
                  type="button"
                  onClick={() => setAuditSearchQuery('')}
                  className="absolute right-2 top-2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Audit Entries List */}
          <div className="divide-y divide-slate-200">
            {filteredAuditTrail.length === 0 ? (
              <div className="p-8 text-center space-y-1">
                <p className="text-xs text-slate-600 font-medium">No audit entries match your active filter.</p>
                <p className="text-[11px] text-slate-400">Clear your search query or reset the filter to view all chain-of-custody records.</p>
              </div>
            ) : (
              filteredAuditTrail.map((entry) => {
                const getActionBadge = (type: string) => {
                  switch (type) {
                    case 'MANUAL_EDIT':
                      return { label: 'MANUAL EDIT', color: 'bg-blue-100 text-blue-800 border-blue-200' };
                    case 'MANUAL_DELETION':
                      return { label: 'DELETION', color: 'bg-rose-100 text-rose-800 border-rose-200' };
                    case 'MANUAL_ADDITION':
                      return { label: 'ADDITION', color: 'bg-purple-100 text-purple-800 border-purple-200' };
                    case 'LEDGER_RECONCILIATION':
                      return { label: 'LEDGER RECONCILIATION', color: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
                    case 'CHRONOLOGY_AUTO_SORT':
                      return { label: 'DATE AUTO-SORT', color: 'bg-amber-100 text-amber-900 border-amber-200' };
                    case 'DUPLICATE_CONSOLIDATION':
                      return { label: 'DUPLICATE CONSOLIDATION', color: 'bg-amber-100 text-amber-900 border-amber-200' };
                    case 'INITIAL_OCR_INGESTION':
                    default:
                      return { label: 'OCR INGESTION', color: 'bg-slate-100 text-slate-800 border-slate-200' };
                  }
                };

                const badge = getActionBadge(entry.actionType);

                return (
                  <div key={entry.auditId} className="p-4.5 hover:bg-slate-50/80 transition-colors space-y-2.5 text-xs">
                    {/* Top Row: Action Badge, Target Entity, Timestamp */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded font-mono uppercase tracking-wide border ${badge.color}`}>
                          {badge.label}
                        </span>
                        <span className="font-mono font-semibold text-slate-800 bg-slate-100 px-1.5 py-0.5 rounded text-[11px]">
                          Target: {entry.targetEntityId}
                        </span>
                        <span className="text-slate-500 font-medium truncate max-w-sm">
                          {entry.targetDescription}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 text-slate-500 font-mono text-[11px]">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        <span>{new Date(entry.timestamp).toISOString().replace('T', ' ').slice(0, 19)} UTC</span>
                      </div>
                    </div>

                    {/* Change Summary */}
                    <p className="text-slate-800 font-medium leading-relaxed">
                      {entry.summary}
                    </p>

                    {/* Evidentiary Diff Box */}
                    {entry.details && (entry.details.previousValue !== undefined || entry.details.legalRationale) && (
                      <div className="bg-slate-50 border border-slate-200/90 rounded p-2.5 space-y-1.5 text-[11px]">
                        {entry.details.previousValue !== undefined && entry.details.newValue !== undefined && (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-slate-500 font-mono">Field Modified: <strong className="text-slate-700">{entry.details.fieldName}</strong></span>
                            <span className="text-slate-300">|</span>
                            <div className="flex items-center gap-1.5 font-mono">
                              <span className="text-rose-700 bg-rose-50 px-1.5 py-0.2 rounded line-through">
                                {String(entry.details.previousValue)}
                              </span>
                              <ArrowRight className="w-3 h-3 text-slate-400" />
                              <span className="text-emerald-800 bg-emerald-50 px-1.5 py-0.2 rounded font-bold">
                                {String(entry.details.newValue)}
                              </span>
                            </div>
                          </div>
                        )}

                        {entry.details.legalRationale && (
                          <div className="text-slate-600 flex items-start gap-1.5 pt-0.5">
                            <span className="text-slate-500 font-semibold shrink-0">Legal Rationale:</span>
                            <span className="italic">&ldquo;{entry.details.legalRationale}&rdquo;</span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Footer Row: Authorized Actor & Cryptographic Hash */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 text-[11px] text-slate-500">
                      <div className="flex items-center gap-1.5">
                        <UserCheck className="w-3.5 h-3.5 text-blue-600" />
                        <span>Authorized Actor: <strong className="text-slate-700 font-semibold">{entry.actor}</strong></span>
                      </div>

                      <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-500 bg-slate-100/80 px-2 py-0.5 rounded border border-slate-200">
                        <Fingerprint className="w-3 h-3 text-slate-600" />
                        <span title={entry.integrityHash}>{entry.integrityHash.slice(0, 23)}…</span>
                        {chainVerification.verifiedIds.has(entry.auditId) ? (
                          <span className="text-emerald-700 font-bold ml-1">✓ VERIFIED</span>
                        ) : (
                          <span className="text-rose-700 font-bold ml-1">✗ UNVERIFIED</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Modal: Record Manual Attorney Annotation */}
        {isAddNoteModalOpen && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="bg-white rounded-lg border border-slate-300 shadow-2xl max-w-lg w-full overflow-hidden animate-in fade-in zoom-in-95 duration-150">
              <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FileSignature className="w-4 h-4 text-emerald-600" />
                  <h4 className="font-bold text-slate-900 text-sm">
                    Record Legal Evidentiary Notation in Chain of Custody
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAddNoteModalOpen(false)}
                  className="text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleCreateManualAuditNote} className="p-5 space-y-4 text-xs">
                <div>
                  <label className="block text-slate-700 font-semibold mb-1">
                    Target Medical Event or Ledger Item
                  </label>
                  <select
                    value={noteTarget}
                    onChange={(e) => setNoteTarget(e.target.value)}
                    className="w-full border border-slate-300 rounded p-2 text-xs bg-white focus:ring-1 focus:ring-slate-900 font-mono"
                  >
                    <option value="CLAIMED_SPECIALS_LEDGER">CLAIMED_SPECIALS_LEDGER (Financial Summary)</option>
                    <option value="TIMELINE_SEQUENCE">TIMELINE_SEQUENCE (Date Monotonicity)</option>
                    {events.map((evt) => (
                      <option key={evt.eventId} value={evt.eventId}>
                        {evt.eventId}: {evt.treatmentDate} - {evt.providerName} (${evt.billedAmount.toLocaleString()})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-700 font-semibold mb-1">
                    Audited Evidentiary Notation / Amendment Description
                  </label>
                  <textarea
                    rows={3}
                    required
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    placeholder="e.g., Confirmed with billing department that CPT 99285 represents non-duplicated professional fees; hospital facility fee billed separately under CMS Form 1500."
                    className="w-full border border-slate-300 rounded p-2 text-xs focus:ring-1 focus:ring-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-slate-700 font-semibold mb-1">
                    Legal Rationale / Rule of Evidence
                  </label>
                  <input
                    type="text"
                    value={noteRationale}
                    onChange={(e) => setNoteRationale(e.target.value)}
                    placeholder="e.g., FRE 901(b)(9) System Process Accuracy or Lien Subrogation Verification"
                    className="w-full border border-slate-300 rounded p-2 text-xs focus:ring-1 focus:ring-slate-900"
                  />
                </div>

                <div className="pt-2 border-t border-slate-200 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setIsAddNoteModalOpen(false)}
                    className="px-3 py-1.5 rounded border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer shadow-xs flex items-center gap-1.5"
                  >
                    <Fingerprint className="w-3.5 h-3.5" />
                    <span>Cryptographically Sign & Record Entry</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        <div className="bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FileCheck className="w-4 h-4 text-blue-600" />
              Complete Guardrail Invariant Proof ({auditReport.discrepancies.length} Issues Flagged)
            </h3>
            <span className="text-xs font-mono text-slate-500">
              Audit Timestamp: {auditReport.auditTimestamp.slice(0, 19)}Z
            </span>
          </div>

          <div className="divide-y divide-slate-200 text-xs">
            {auditReport.discrepancies.map((disc) => (
              <div key={disc.discrepancyId} className="p-4 flex items-start gap-3">
                {disc.severity === 'CRITICAL' ? (
                  <XCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                )}

                <div className="flex-1 space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900">{disc.ruleName}</span>
                    <span
                      className={`text-[10px] font-bold px-1.5 py-0.2 rounded font-mono ${
                        disc.severity === 'CRITICAL'
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {disc.severity}
                    </span>
                  </div>
                  <p className="text-slate-700">{disc.description}</p>
                  <div className="flex items-center gap-4 text-[11px] text-slate-500 font-mono">
                    <span>Expected: {String(disc.expectedValue)}</span>
                    <span>·</span>
                    <span>Actual: {String(disc.actualValue)}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
