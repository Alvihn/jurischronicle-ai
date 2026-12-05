import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateTotalSpecials,
  validateDateSequence,
  detectDuplicateBilling,
  runDeterministicAudit,
  roundCurrency,
  analyzeTreatmentContinuityGaps,
  filterEventsByProvider,
  getProviderBillingSummary,
  type MedicalRecordEvent,
} from './guardrails';

const sampleEvents: MedicalRecordEvent[] = [
  {
    eventId: 'EVT-001',
    treatmentDate: '2024-03-14',
    providerName: 'City Ambulance Paramedics',
    facilityName: 'Metro EMS Transport',
    category: 'Emergency Care',
    clinicalNarrative: 'Trauma dispatch to MV collision. C-spine collar applied, high-flow O2.',
    icd10Codes: ['S06.0X0A', 'M54.2'],
    cptCodes: ['A0427'],
    billedAmount: 1850.0,
    citation: {
      pageNumber: 3,
      documentName: 'EMS_Run_Report.pdf',
      lineOrParagraph: 'Run #44892',
      rawSourceQuote: 'Patient secured on backboard with cervical collar, severe headache and neck pain.',
    },
  },
  {
    eventId: 'EVT-002',
    treatmentDate: '2024-03-14',
    providerName: 'Dr. Gregory Vance, MD',
    facilityName: 'St. Jude Memorial Hospital Emergency Dept',
    category: 'Emergency Care',
    clinicalNarrative: 'Trauma level II activation. CT Head & Cervical Spine without contrast.',
    icd10Codes: ['S06.0X1A', 'S13.4XXA'],
    cptCodes: ['99285', '70450', '72125'],
    billedAmount: 14720.5,
    citation: {
      pageNumber: 8,
      documentName: 'St_Jude_Emergency_Records.pdf',
      lineOrParagraph: 'Physician Note Page 8',
      rawSourceQuote: 'Diagnosis: Acute Post-Concussive Syndrome, Traumatic Cervical Ligament Sprain.',
    },
  },
  {
    eventId: 'EVT-003',
    treatmentDate: '2024-03-22',
    providerName: 'Dr. Elena Rostova, MD (Orthopedic Spine)',
    facilityName: 'Advanced Spine Institute',
    category: 'Specialist Consultation',
    clinicalNarrative: 'Initial orthopedic consult. Severe radiculopathy radiating down left C6 dermatome.',
    icd10Codes: ['M50.22', 'M54.12'],
    cptCodes: ['99245'],
    billedAmount: 850.0,
    citation: {
      pageNumber: 15,
      documentName: 'Advanced_Spine_Consult.pdf',
      rawSourceQuote: 'Spurling maneuver positive on left side. Recommending cervical MRI.',
    },
  },
  {
    eventId: 'EVT-004',
    treatmentDate: '2024-04-05',
    providerName: 'Dr. Robert Blake, MD (Radiology)',
    facilityName: 'Precision Imaging Center',
    category: 'Diagnostic Imaging (MRI/CT/X-Ray)',
    clinicalNarrative: '1.5T MRI Cervical Spine: 3.5mm left paracentral disc extrusion at C5-C6 with nerve root impingement.',
    icd10Codes: ['M50.22'],
    cptCodes: ['72141'],
    billedAmount: 2450.0,
    citation: {
      pageNumber: 21,
      documentName: 'MRI_Radiology_Report.pdf',
      rawSourceQuote: 'Marked effacement of the thecal sac and left exiting C6 nerve root.',
    },
  },
  {
    eventId: 'EVT-005',
    treatmentDate: '2024-05-18',
    providerName: 'Dr. Marcus Vance, MD (Neurosurgeon)',
    facilityName: 'St. Jude Surgical Pavilion',
    category: 'Surgical Procedure',
    clinicalNarrative: 'Anterior Cervical Discectomy and Fusion (ACDF) C5-C6 with PEEK interbody cage.',
    icd10Codes: ['M50.22'],
    cptCodes: ['22551', '20930'],
    billedAmount: 34450.0,
    citation: {
      pageNumber: 34,
      documentName: 'Operative_Report_ACDF.pdf',
      rawSourceQuote: 'Extensive discectomy performed, canal decompressed, fluoroscopic verification satisfactory.',
    },
  },
];

test('calculateTotalSpecials correctly aggregates all medical billing lines without floating point error', () => {
  const total = calculateTotalSpecials(sampleEvents);
  // 1850 + 14720.5 + 850 + 2450 + 34450 = 54320.50
  assert.equal(total, 54320.5);
});

test('validateDateSequence passes on strictly chronological events', () => {
  const result = validateDateSequence(sampleEvents);
  assert.equal(result.isValid, true);
  assert.equal(result.inversions.length, 0);
});

test('validateDateSequence flags date inversions', () => {
  const invertedEvents: MedicalRecordEvent[] = [
    sampleEvents[0], // 2024-03-14
    sampleEvents[2], // 2024-03-22
    sampleEvents[1], // 2024-03-14 (inverted!)
  ];
  const result = validateDateSequence(invertedEvents);
  assert.equal(result.isValid, false);
  assert.equal(result.inversions.length, 1);
  assert.equal(result.inversions[0].prevId, 'EVT-003');
  assert.equal(result.inversions[0].currentId, 'EVT-002');
});

test('detectDuplicateBilling catches identical CPT codes billed by same provider on same date', () => {
  const duplicateEvents: MedicalRecordEvent[] = [
    sampleEvents[1], // 99285
    {
      ...sampleEvents[1],
      eventId: 'EVT-DUP',
      billedAmount: 500.0,
    },
  ];
  const duplicates = detectDuplicateBilling(duplicateEvents);
  assert.equal(duplicates.length > 0, true);
  assert.equal(duplicates[0].cpt, '99285');
});

test('runDeterministicAudit validates matching ledger totals and catches discrepancy if ledger changes', () => {
  // Matching audit with 60-day gap threshold (sampleEvents has max gap of 43 days)
  const cleanAudit = runDeterministicAudit(sampleEvents, 54320.5, '2024-03-14', 60);
  assert.equal(cleanAudit.isMathematicallyVerified, true);
  assert.equal(cleanAudit.varianceAmount, 0);
  assert.equal(cleanAudit.discrepancies.length, 0);
  assert.equal(cleanAudit.hasCareContinuityGaps, false);

  // Mismatched ledger audit (e.g. attorney claimed 60,000 but documents only show 54,320.50)
  const mismatchAudit = runDeterministicAudit(sampleEvents, 60000.0, '2024-03-14', 60);
  assert.equal(mismatchAudit.isMathematicallyVerified, false);
  assert.equal(mismatchAudit.varianceAmount, 5679.5);
  const finDiscrepancy = mismatchAudit.discrepancies.find((d) => d.discrepancyId === 'DISC-FIN-001');
  assert.ok(finDiscrepancy);
  assert.equal(finDiscrepancy?.severity, 'CRITICAL');
});

test('runDeterministicAudit detects pre-loss treatment dates', () => {
  const preLossEvents: MedicalRecordEvent[] = [
    {
      ...sampleEvents[0],
      treatmentDate: '2024-01-10', // 2 months before accident
    },
    sampleEvents[1],
  ];
  const audit = runDeterministicAudit(preLossEvents, 16570.5, '2024-03-14');
  const preLossDisc = audit.discrepancies.find((d) => d.ruleName === 'Pre-Loss Incident Date');
  assert.ok(preLossDisc);
});

test('detectDuplicateAndOverlappingBilling detects exact CPT duplication and calculates duplicate amount', () => {
  const duplicateEvents: MedicalRecordEvent[] = [
    sampleEvents[1], // 2024-03-14 Dr. Gregory Vance CPT 99285 $14,720.50
    {
      ...sampleEvents[1],
      eventId: 'EVT-DUP-01',
      billedAmount: 4850.0,
      cptCodes: ['99285'],
    },
  ];
  const audit = runDeterministicAudit(duplicateEvents, 19570.5, '2024-03-14');
  assert.equal(audit.duplicateBillingDetected, true);
  assert.equal(audit.duplicateFindings.length >= 1, true);
  assert.equal(audit.duplicateFindings[0].type, 'EXACT_CPT_DUPLICATE');
  assert.equal(audit.duplicateFindings[0].cptCode, '99285');
  assert.equal(audit.duplicateFindings[0].totalDuplicatedAmount, 4850.0);
});

test('detectDuplicateAndOverlappingBilling detects overlapping multiple encounters for same provider', () => {
  const overlappingEvents: MedicalRecordEvent[] = [
    sampleEvents[2], // 2024-03-22 Dr. Elena Rostova $850.00 CPT 99245
    {
      ...sampleEvents[2],
      eventId: 'EVT-OVERLAP-02',
      cptCodes: ['99213'], // Different CPT, but same provider & same date
      billedAmount: 320.0,
    },
  ];
  const audit = runDeterministicAudit(overlappingEvents, 1170.0, '2024-03-14');
  assert.equal(audit.duplicateBillingDetected, true);
  const overlapFinding = audit.duplicateFindings.find((f) => f.type === 'OVERLAPPING_PROVIDER_ENCOUNTER');
  assert.ok(overlapFinding);
  assert.equal(overlapFinding?.totalDuplicatedAmount, 320.0);
});

test('analyzeTreatmentContinuityGaps flags gaps exceeding 30-day threshold', () => {
  // sampleEvents: 2024-03-14, 2024-03-14, 2024-03-22 (8d), 2024-04-05 (14d), 2024-05-18 (43d)
  const gaps = analyzeTreatmentContinuityGaps(sampleEvents, 30);
  assert.equal(gaps.length >= 1, true);
  const surgeryGap = gaps.find((g) => g.succeedingEvent.eventId === 'EVT-005');
  assert.ok(surgeryGap);
  assert.equal(surgeryGap?.elapsedDays, 43); // 2024-04-05 to 2024-05-18 is 43 days
  assert.equal(surgeryGap?.severity, 'WARNING');
  assert.ok(surgeryGap?.recommendedJustification.includes('utilization review'));
});

test('analyzeTreatmentContinuityGaps flags critical gaps of 60+ days', () => {
  const customEvents: MedicalRecordEvent[] = [
    sampleEvents[0], // 2024-03-14
    {
      ...sampleEvents[4],
      treatmentDate: '2024-06-25', // 103 days gap!
    },
  ];
  const gaps = analyzeTreatmentContinuityGaps(customEvents, 30);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].elapsedDays, 103);
  assert.equal(gaps[0].severity, 'CRITICAL');
});

test('analyzeTreatmentContinuityGaps returns empty array when all encounters occur within threshold', () => {
  const continuousEvents: MedicalRecordEvent[] = [
    sampleEvents[0], // 2024-03-14
    sampleEvents[2], // 2024-03-22 (8d)
    sampleEvents[3], // 2024-04-05 (14d)
  ];
  const gaps = analyzeTreatmentContinuityGaps(continuousEvents, 30);
  assert.equal(gaps.length, 0);
});

test('filterEventsByProvider accurately filters events by provider name substring', () => {
  // Total sampleEvents = 5
  // Matches EVT-002 (Dr. Gregory Vance), EVT-005 (Dr. Marcus Vance), and EVT-003 ('Advanced Spine Institute' facility)
  const vanceEvents = filterEventsByProvider(sampleEvents, 'Vance');
  assert.equal(vanceEvents.length, 3);

  // Exact doctor name match
  const gregoryEvents = filterEventsByProvider(sampleEvents, 'Gregory Vance');
  assert.equal(gregoryEvents.length, 1);
  assert.equal(gregoryEvents[0].providerName, 'Dr. Gregory Vance, MD');

  // Case-insensitive check
  const vanceLower = filterEventsByProvider(sampleEvents, 'dr. gregory');
  assert.equal(vanceLower.length, 1);

  // Partial match for Elena Rostova
  const orthoEvents = filterEventsByProvider(sampleEvents, 'Rostova');
  assert.equal(orthoEvents.length, 1);
  assert.equal(orthoEvents[0].cptCodes.includes('99245'), true);

  // Facility name matching
  const emsEvents = filterEventsByProvider(sampleEvents, 'Metro EMS');
  assert.equal(emsEvents.length, 1);

  // Empty string returns all events
  const allEvents = filterEventsByProvider(sampleEvents, '');
  assert.equal(allEvents.length, sampleEvents.length);

  // Non-matching query returns empty array
  const noMatch = filterEventsByProvider(sampleEvents, 'NonExistent Clinic');
  assert.equal(noMatch.length, 0);
});

test('getProviderBillingSummary correctly aggregates facility billing patterns', () => {
  const summary = getProviderBillingSummary(sampleEvents);
  assert.equal(summary.length, 5);

  const gregorySummary = summary.find((s) => s.providerName.includes('Gregory'));
  assert.ok(gregorySummary);
  assert.equal(gregorySummary?.encounterCount, 1);
  assert.equal(gregorySummary?.totalBilledAmount, 14720.5);
  assert.equal(gregorySummary?.cptCodes.includes('99285'), true);
  assert.equal(gregorySummary?.facilityName, 'St. Jude Memorial Hospital Emergency Dept');
  assert.equal(typeof gregorySummary?.percentageOfTotal, 'number');

  const marcusSummary = summary.find((s) => s.providerName.includes('Marcus'));
  assert.ok(marcusSummary);
  assert.equal(marcusSummary?.totalBilledAmount, 34450.0);
  assert.equal(marcusSummary?.cptCodes.includes('22551'), true);

  // Dynamic state change: adding another service to Gregory Vance increases count to 2 and billed amount
  const modifiedEvents: MedicalRecordEvent[] = [
    ...sampleEvents,
    {
      ...sampleEvents[1],
      eventId: 'EVT-NEW-SERVICE',
      treatmentDate: '2024-03-20',
      billedAmount: 2500.0,
      cptCodes: ['99214'],
    },
  ];
  const dynamicSummary = getProviderBillingSummary(modifiedEvents);
  const updatedGregory = dynamicSummary.find((s) => s.providerName.includes('Gregory'));
  assert.ok(updatedGregory);
  assert.equal(updatedGregory?.encounterCount, 2);
  assert.equal(updatedGregory?.totalBilledAmount, 17220.5);
});



