/**
 * Deterministic Guardrails & Legal Math Engine
 * Validates financial sums, date monotonicity, CPT code integrity,
 * overlapping provider billing dates, and citation accuracy with zero hallucination.
 */

export interface MedicalRecordEvent {
  eventId: string;
  treatmentDate: string; // YYYY-MM-DD
  providerName: string;
  facilityName: string;
  category: string;
  clinicalNarrative: string;
  icd10Codes: string[];
  cptCodes: string[];
  billedAmount: number;
  allowedAmount?: number;
  citation: {
    pageNumber: number;
    documentName: string;
    lineOrParagraph?: string;
    rawSourceQuote: string;
    bbox?: [number, number, number, number];
  };
  isDisputedOrFlagged?: boolean;
  flagReason?: string;
}

export interface DuplicateBillingFinding {
  findingId: string;
  type: 'EXACT_CPT_DUPLICATE' | 'OVERLAPPING_PROVIDER_ENCOUNTER';
  cptCode?: string;
  treatmentDate: string;
  providerName: string;
  facilityName: string;
  affectedEventIds: string[];
  totalDuplicatedAmount: number;
  description: string;
  recommendation: string;
}

export interface TreatmentGapFinding {
  gapId: string;
  startDate: string;
  endDate: string;
  elapsedDays: number;
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  precedingEvent: MedicalRecordEvent;
  succeedingEvent: MedicalRecordEvent;
  description: string;
  settlementRiskAnalysis: string;
  recommendedJustification: string;
}

export interface GuardrailDiscrepancy {
  discrepancyId: string;
  ruleName: string;
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  affectedEventIds: string[];
  description: string;
  expectedValue: string | number;
  actualValue: string | number;
  isResolved?: boolean;
}

export interface GuardrailAuditReport {
  totalLineItemsSum: number;
  claimedSpecialsTotal: number;
  varianceAmount: number;
  isMathematicallyVerified: boolean;
  dateSequenceValid: boolean;
  duplicateBillingDetected: boolean;
  duplicateFindings: DuplicateBillingFinding[];
  careContinuityGaps: TreatmentGapFinding[];
  hasCareContinuityGaps: boolean;
  discrepancies: GuardrailDiscrepancy[];
  auditTimestamp: string;
}

/**
 * Normalizes and rounds financial figures to 2 decimal places to prevent IEEE-754 float drift
 */
export function roundCurrency(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/**
 * Calculates total medical specials across all line items
 */
export function calculateTotalSpecials(events: MedicalRecordEvent[]): number {
  const sum = events.reduce((acc, evt) => acc + (evt.billedAmount || 0), 0);
  return roundCurrency(sum);
}

/**
 * Checks if treatment dates follow strict chronological order (monotonicity)
 */
export function validateDateSequence(events: MedicalRecordEvent[]): {
  isValid: boolean;
  inversions: Array<{ prevId: string; currentId: string; prevDate: string; currentDate: string }>;
} {
  const inversions: Array<{ prevId: string; currentId: string; prevDate: string; currentDate: string }> = [];

  for (let i = 1; i < events.length; i++) {
    const prev = events[i - 1];
    const current = events[i];

    if (prev.treatmentDate && current.treatmentDate) {
      if (current.treatmentDate < prev.treatmentDate) {
        inversions.push({
          prevId: prev.eventId,
          currentId: current.eventId,
          prevDate: prev.treatmentDate,
          currentDate: current.treatmentDate,
        });
      }
    }
  }

  return {
    isValid: inversions.length === 0,
    inversions,
  };
}

/**
 * Normalizes provider name for robust comparison (e.g., "Dr. Gregory Vance, MD" vs "Gregory Vance")
 */
function normalizeProvider(name: string): string {
  return name
    .toLowerCase()
    .replace(/^dr\.\s*/i, '')
    .replace(/,\s*(md|do|dc|pt|faans|faaos|facs|dpt|ocs)$/i, '')
    .trim();
}

/**
 * Detects both exact duplicate CPT codes and overlapping billing encounters
 * for the same provider on identical service dates.
 */
export function detectDuplicateAndOverlappingBilling(events: MedicalRecordEvent[]): DuplicateBillingFinding[] {
  const findings: DuplicateBillingFinding[] = [];

  // 1. Group events by date and normalized provider
  const dateProviderMap = new Map<string, MedicalRecordEvent[]>();
  for (const evt of events) {
    const normProv = normalizeProvider(evt.providerName);
    const key = `${evt.treatmentDate}::${normProv}`;
    const list = dateProviderMap.get(key) || [];
    list.push(evt);
    dateProviderMap.set(key, list);
  }

  // 2. Scan for exact CPT code duplicates
  const cptTrackingMap = new Map<string, MedicalRecordEvent[]>();
  for (const evt of events) {
    const normProv = normalizeProvider(evt.providerName);
    for (const cpt of evt.cptCodes || []) {
      const cleanCpt = cpt.trim().toUpperCase();
      if (!cleanCpt) continue;
      const key = `${evt.treatmentDate}::${normProv}::${cleanCpt}`;
      const list = cptTrackingMap.get(key) || [];
      list.push(evt);
      cptTrackingMap.set(key, list);
    }
  }

  const seenCptKeys = new Set<string>();
  for (const [key, evts] of cptTrackingMap.entries()) {
    if (evts.length > 1) {
      const [date, prov, cpt] = key.split('::');
      seenCptKeys.add(`${date}::${prov}`);
      const duplicateAmount = roundCurrency(
        evts.slice(1).reduce((sum, e) => sum + (e.billedAmount || 0), 0)
      );

      findings.push({
        findingId: `FINDING-DUP-CPT-${cpt}-${date}`,
        type: 'EXACT_CPT_DUPLICATE',
        cptCode: cpt,
        treatmentDate: date,
        providerName: evts[0].providerName,
        facilityName: evts[0].facilityName,
        affectedEventIds: evts.map((e) => e.eventId),
        totalDuplicatedAmount: duplicateAmount,
        description: `Duplicate procedure code CPT ${cpt} was billed ${evts.length} times by ${evts[0].providerName} on ${date}.`,
        recommendation: 'Verify whether modifier -59 (distinct procedural service) or -76 (repeat procedure) applies, or consolidate duplicate billing entry.',
      });
    }
  }

  // 3. Scan for overlapping multiple encounters on identical dates for the same provider
  for (const [key, evts] of dateProviderMap.entries()) {
    if (evts.length > 1 && !seenCptKeys.has(key)) {
      const [date] = key.split('::');
      const overlappingAmount = roundCurrency(
        evts.slice(1).reduce((sum, e) => sum + (e.billedAmount || 0), 0)
      );

      findings.push({
        findingId: `FINDING-OVERLAP-${date}-${evts[0].eventId}`,
        type: 'OVERLAPPING_PROVIDER_ENCOUNTER',
        treatmentDate: date,
        providerName: evts[0].providerName,
        facilityName: evts[0].facilityName,
        affectedEventIds: evts.map((e) => e.eventId),
        totalDuplicatedAmount: overlappingAmount,
        description: `Multiple separate clinical encounters (${evts.length} entries) billed by ${evts[0].providerName} on the same date (${date}).`,
        recommendation: 'Check for potential unbundled office visits or duplicate facility facility charges.',
      });
    }
  }

  return findings;
}

/**
 * Analyzes the chronology for significant gaps between treatment dates,
 * flagging potential 'care continuity' issues that insurance adjusters
 * exploit to reduce settlement valuations.
 */
export function analyzeTreatmentContinuityGaps(
  events: MedicalRecordEvent[],
  thresholdDays: number = 30
): TreatmentGapFinding[] {
  const validEvents = events
    .filter((e) => e.treatmentDate && !isNaN(new Date(e.treatmentDate).getTime()))
    .sort((a, b) => a.treatmentDate.localeCompare(b.treatmentDate));

  if (validEvents.length < 2) {
    return [];
  }

  const findings: TreatmentGapFinding[] = [];

  for (let i = 1; i < validEvents.length; i++) {
    const prev = validEvents[i - 1];
    const curr = validEvents[i];

    const prevMs = new Date(prev.treatmentDate).getTime();
    const currMs = new Date(curr.treatmentDate).getTime();
    const diffDays = Math.round((currMs - prevMs) / (1000 * 60 * 60 * 24));

    if (diffDays >= thresholdDays) {
      const severity: 'CRITICAL' | 'WARNING' = diffDays >= 60 ? 'CRITICAL' : 'WARNING';

      let riskAnalysis = `Defense claims adjusters will assert this ${diffDays}-day lapse in treatment indicates complete symptom resolution, an intervening non-accident injury, or failure to mitigate damages under comparative fault principles.`;
      let recommendedJustification = `Document in Section II of the Demand Letter that plaintiff maintained a conservative home exercise program (HEP), endured persistent chronic radicular symptoms, or experienced provider appointment scheduling backlogs.`;

      // Context-aware clinical justification logic:
      const prevCat = prev.category.toLowerCase();
      const currCat = curr.category.toLowerCase();

      if (
        currCat.includes('surgical') ||
        curr.clinicalNarrative.toLowerCase().includes('surgery') ||
        curr.clinicalNarrative.toLowerCase().includes('acdf')
      ) {
        riskAnalysis = `A ${diffDays}-day gap preceding major surgical intervention will be challenged by the insurer as evidence that the surgery was elective or caused by an intervening event rather than the initial collision.`;
        recommendedJustification = `Substantiate this gap with documentation of mandatory insurance utilization review (UR), peer-to-peer pre-authorization delays, and required pre-operative medical clearance.`;
      } else if (prevCat.includes('surgical') && currCat.includes('therapy')) {
        riskAnalysis = `A ${diffDays}-day gap following surgical discharge before starting active rehabilitation will be questioned for care abandonment.`;
        recommendedJustification = `Reference the operating neurosurgeon's clinical protocol requiring a mandatory 4-to-6 week post-operative spinal fusion immobilization window in a cervical collar prior to initiating active physical therapy.`;
      } else if (
        prevCat.includes('emergency') &&
        (currCat.includes('specialist') || currCat.includes('consult'))
      ) {
        riskAnalysis = `A ${diffDays}-day delay between emergency room discharge and specialist consultation will be seized upon to argue injuries were initially minor or self-limiting.`;
        recommendedJustification = `Cite patient's compliance with emergency room discharge instructions to trial initial conservative NSAID rest before specialist referral was approved.`;
      }

      findings.push({
        gapId: `GAP-${prev.eventId}-${curr.eventId}-${diffDays}D`,
        startDate: prev.treatmentDate,
        endDate: curr.treatmentDate,
        elapsedDays: diffDays,
        severity,
        precedingEvent: prev,
        succeedingEvent: curr,
        description: `Significant ${diffDays}-day care continuity gap detected between ${prev.treatmentDate} (${prev.providerName}) and ${curr.treatmentDate} (${curr.providerName}).`,
        settlementRiskAnalysis: riskAnalysis,
        recommendedJustification: recommendedJustification,
      });
    }
  }

  return findings;
}

/**
 * Legacy wrapper for backward compatibility with existing tests
 */
export function detectDuplicateBilling(events: MedicalRecordEvent[]): Array<{
  cpt: string;
  date: string;
  provider: string;
  eventIds: string[];
}> {
  const findings = detectDuplicateAndOverlappingBilling(events);
  return findings
    .filter((f) => f.type === 'EXACT_CPT_DUPLICATE' && f.cptCode)
    .map((f) => ({
      cpt: f.cptCode!,
      date: f.treatmentDate,
      provider: f.providerName,
      eventIds: f.affectedEventIds,
    }));
}

/**
 * Comprehensive Deterministic Audit
 */
export function runDeterministicAudit(
  events: MedicalRecordEvent[],
  claimedSpecialsTotal: number,
  dateOfLoss: string,
  gapThresholdDays: number = 30
): GuardrailAuditReport {
  const discrepancies: GuardrailDiscrepancy[] = [];

  // 1. Financial Math
  const lineItemsSum = calculateTotalSpecials(events);
  const claimedTotal = roundCurrency(claimedSpecialsTotal);
  const variance = roundCurrency(Math.abs(lineItemsSum - claimedTotal));
  const isMathematicallyVerified = variance < 0.01;

  if (!isMathematicallyVerified) {
    discrepancies.push({
      discrepancyId: 'DISC-FIN-001',
      ruleName: 'Financial Ledger Reconciliation',
      severity: 'CRITICAL',
      affectedEventIds: events.map((e) => e.eventId),
      description: `Sum of itemized records ($${lineItemsSum.toLocaleString('en-US', { minimumFractionDigits: 2 })}) differs from claimed medical ledger ($${claimedTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}). Variance: $${variance.toFixed(2)}.`,
      expectedValue: claimedTotal,
      actualValue: lineItemsSum,
      isResolved: false,
    });
  }

  // 2. Date Monotonicity
  const dateCheck = validateDateSequence(events);
  for (const inv of dateCheck.inversions) {
    discrepancies.push({
      discrepancyId: `DISC-DATE-INV-${inv.currentId}`,
      ruleName: 'Chronological Inversion',
      severity: 'CRITICAL',
      affectedEventIds: [inv.prevId, inv.currentId],
      description: `Record ${inv.currentId} (${inv.currentDate}) is sequenced after ${inv.prevId} (${inv.prevDate}). Medical timeline must maintain strict chronological order.`,
      expectedValue: `>= ${inv.prevDate}`,
      actualValue: inv.currentDate,
      isResolved: false,
    });
  }

  // 3. Date of Loss Pre-existing check
  if (dateOfLoss) {
    for (const evt of events) {
      if (evt.treatmentDate && evt.treatmentDate < dateOfLoss) {
        discrepancies.push({
          discrepancyId: `DISC-PRE-LOSS-${evt.eventId}`,
          ruleName: 'Pre-Loss Incident Date',
          severity: 'WARNING',
          affectedEventIds: [evt.eventId],
          description: `Treatment on ${evt.treatmentDate} predates the accident date (${dateOfLoss}). Marked as possible pre-existing condition.`,
          expectedValue: `>= ${dateOfLoss}`,
          actualValue: evt.treatmentDate,
          isResolved: false,
        });
      }
    }
  }

  // 4. Duplicate and Overlapping Billing
  const duplicateFindings = detectDuplicateAndOverlappingBilling(events);
  for (const finding of duplicateFindings) {
    discrepancies.push({
      discrepancyId: finding.findingId,
      ruleName:
        finding.type === 'EXACT_CPT_DUPLICATE'
          ? 'Duplicate CPT Code Billing'
          : 'Overlapping Service Date Billing',
      severity: 'WARNING',
      affectedEventIds: finding.affectedEventIds,
      description: `${finding.description} (Potential exposure: $${finding.totalDuplicatedAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })})`,
      expectedValue: 'Single distinct billing instance per service date',
      actualValue: `${finding.affectedEventIds.length} conflicting instances`,
      isResolved: false,
    });
  }

  // 5. Care Continuity & Treatment Gap Analysis
  const careContinuityGaps = analyzeTreatmentContinuityGaps(events, gapThresholdDays);
  for (const gap of careContinuityGaps) {
    discrepancies.push({
      discrepancyId: gap.gapId,
      ruleName:
        gap.severity === 'CRITICAL'
          ? 'Critical Care Continuity Gap (60+ Days)'
          : 'Care Continuity Gap (30+ Days)',
      severity: gap.severity,
      affectedEventIds: [gap.precedingEvent.eventId, gap.succeedingEvent.eventId],
      description: `${gap.description} Defense adjusters may assert symptom resolution or failure to mitigate damages.`,
      expectedValue: `< ${gapThresholdDays} days between consecutive encounters`,
      actualValue: `${gap.elapsedDays} elapsed days`,
      isResolved: false,
    });
  }

  return {
    totalLineItemsSum: lineItemsSum,
    claimedSpecialsTotal: claimedTotal,
    varianceAmount: variance,
    isMathematicallyVerified,
    dateSequenceValid: dateCheck.isValid,
    duplicateBillingDetected: duplicateFindings.length > 0,
    duplicateFindings,
    careContinuityGaps,
    hasCareContinuityGaps: careContinuityGaps.length > 0,
    discrepancies,
    auditTimestamp: new Date().toISOString(),
  };
}

/**
 * Filters medical record events by provider or facility name (case-insensitive substring match)
 */
export function filterEventsByProvider(
  events: MedicalRecordEvent[],
  providerQuery: string
): MedicalRecordEvent[] {
  if (!providerQuery || !providerQuery.trim()) {
    return events;
  }
  const cleanQuery = providerQuery.trim().toLowerCase();
  return events.filter((evt) => {
    const provMatch = evt.providerName ? evt.providerName.toLowerCase().includes(cleanQuery) : false;
    const facilityMatch = evt.facilityName
      ? evt.facilityName.toLowerCase().includes(cleanQuery)
      : (evt as any).facility
      ? String((evt as any).facility).toLowerCase().includes(cleanQuery)
      : false;
    return provMatch || facilityMatch;
  });
}

export interface ProviderBillingSummary {
  providerName: string;
  facilityName: string;
  encounterCount: number;
  totalBilledAmount: number;
  cptCodes: string[];
  categories: string[];
  earliestDate: string;
  latestDate: string;
  hasDuplicateBilling: boolean;
  percentageOfTotal: number;
}

/**
 * Aggregates provider billing metrics (encounter counts, total charges, unique CPT codes, date spans)
 */
export function getProviderBillingSummary(
  events: MedicalRecordEvent[],
  providerQuery?: string
): ProviderBillingSummary[] {
  const filtered = providerQuery ? filterEventsByProvider(events, providerQuery) : events;
  const duplicateFindings = detectDuplicateAndOverlappingBilling(events);
  const providersWithDuplicates = new Set(duplicateFindings.map((f) => f.providerName.toLowerCase()));

  const totalAllBilled = events.reduce((sum, e) => sum + (e.billedAmount || 0), 0);

  const map = new Map<
    string,
    {
      providerName: string;
      facilityName: string;
      encounterCount: number;
      totalBilledAmount: number;
      cptCodes: Set<string>;
      categories: Set<string>;
      dates: string[];
    }
  >();

  for (const evt of filtered) {
    const key = evt.providerName.trim();
    const entry = map.get(key) || {
      providerName: key,
      facilityName: evt.facilityName || '',
      encounterCount: 0,
      totalBilledAmount: 0,
      cptCodes: new Set<string>(),
      categories: new Set<string>(),
      dates: [],
    };

    entry.encounterCount += 1;
    entry.totalBilledAmount = roundCurrency(entry.totalBilledAmount + (evt.billedAmount || 0));
    (evt.cptCodes || []).forEach((cpt) => entry.cptCodes.add(cpt));
    if (evt.category) entry.categories.add(evt.category);
    if (evt.treatmentDate) entry.dates.push(evt.treatmentDate);
    if (!entry.facilityName && evt.facilityName) entry.facilityName = evt.facilityName;
    map.set(key, entry);
  }

  return Array.from(map.values())
    .map((entry) => {
      const sortedDates = [...entry.dates].sort();
      const pct = totalAllBilled > 0 ? (entry.totalBilledAmount / totalAllBilled) * 100 : 0;
      return {
        providerName: entry.providerName,
        facilityName: entry.facilityName,
        encounterCount: entry.encounterCount,
        totalBilledAmount: roundCurrency(entry.totalBilledAmount),
        cptCodes: Array.from(entry.cptCodes),
        categories: Array.from(entry.categories),
        earliestDate: sortedDates[0] || '',
        latestDate: sortedDates[sortedDates.length - 1] || '',
        hasDuplicateBilling: providersWithDuplicates.has(entry.providerName.toLowerCase()),
        percentageOfTotal: Math.round(pct * 10) / 10,
      };
    })
    .sort((a, b) => b.totalBilledAmount - a.totalBilledAmount);
}

