import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeCsvCell,
  generateChronologyCsv,
  generateBillingLedgerCsv,
  generateProviderSummaryCsv,
} from './csvExport';
import { MedicalRecordEvent } from './guardrails';

const testEvents: MedicalRecordEvent[] = [
  {
    eventId: 'EVT-TEST-01',
    treatmentDate: '2024-03-14',
    providerName: 'Dr. Gregory Vance, MD',
    facilityName: 'St. Jude Memorial Hospital, Emergency Dept',
    category: 'Emergency Care',
    clinicalNarrative: 'Trauma ED examination: "Severe cervical strain, post-concussive syndrome".',
    icd10Codes: ['S06.0X1A', 'S13.4XXA'],
    cptCodes: ['99285', '70450'],
    billedAmount: 14720.5,
    citation: {
      pageNumber: 8,
      documentName: 'St_Jude_Emergency.pdf',
      rawSourceQuote: 'Patient arrived via ambulance, placed in cervical collar.',
    },
  },
  {
    eventId: 'EVT-TEST-02',
    treatmentDate: '2024-03-22',
    providerName: 'Dr. Elena Rostova, MD',
    facilityName: 'Advanced Spine Institute',
    category: 'Specialist Consultation',
    clinicalNarrative: 'Orthopedic consultation. Recommended cervical MRI.',
    icd10Codes: ['M50.22'],
    cptCodes: ['99245'],
    billedAmount: 850.0,
    citation: {
      pageNumber: 15,
      documentName: 'Advanced_Spine_Consult.pdf',
      rawSourceQuote: 'Spurling maneuver positive on left.',
    },
  },
];

test('escapeCsvCell correctly handles commas, quotes, and newlines per RFC 4180', () => {
  assert.equal(escapeCsvCell('Simple'), '"Simple"');
  assert.equal(escapeCsvCell('Hello, World'), '"Hello, World"');
  assert.equal(escapeCsvCell('He said "quote"'), '"He said ""quote"""');
  assert.equal(escapeCsvCell('Line 1\nLine 2'), '"Line 1\nLine 2"');
  assert.equal(escapeCsvCell(14720.5), '"14720.5"');
  assert.equal(escapeCsvCell(null), '""');
  assert.equal(escapeCsvCell(undefined), '""');
});

test('generateChronologyCsv formats events into standardized CSV header and rows', () => {
  const csv = generateChronologyCsv(testEvents);
  const lines = csv.split('\r\n');

  // Verify headers
  assert.ok(lines[0].includes('Encounter_ID'));
  assert.ok(lines[0].includes('Date_of_Service'));
  assert.ok(lines[0].includes('Provider_Name'));
  assert.ok(lines[0].includes('Billed_Specials_USD'));
  assert.ok(lines[0].includes('CPT_Codes'));

  // Verify record count
  assert.equal(lines.length, 3); // 1 header + 2 data rows

  // Verify escaping of quotes inside narrative
  assert.ok(lines[1].includes('EVT-TEST-01'));
  assert.ok(lines[1].includes('""Severe cervical strain'));
  assert.ok(lines[1].includes('"14720.50"'));
  assert.ok(lines[1].includes('99285; 70450'));
});

test('generateBillingLedgerCsv calculates totals and variance', () => {
  const csv = generateBillingLedgerCsv(testEvents, 15570.5);
  const lines = csv.split('\r\n');

  assert.ok(lines[0].includes('Facility_or_Provider_Name'));
  assert.ok(lines[0].includes('Total_Billed_Specials_USD'));

  // Should have header, 2 provider rows, total row, claimed row, variance row
  const totalRow = lines.find((l) => l.includes('TOTAL VERIFIED SPECIALS'));
  assert.ok(totalRow);
  assert.ok(totalRow.includes('15570.50'));

  const varianceRow = lines.find((l) => l.includes('MATHEMATICAL VARIANCE'));
  assert.ok(varianceRow);
  assert.ok(varianceRow.includes('0.00'));
});

test('generateProviderSummaryCsv generates RFC 4180 compliant provider metrics export', () => {
  const summaries = [
    {
      providerName: 'Dr. Gregory Vance, MD',
      facilityName: 'St. Jude Memorial Hospital',
      encounterCount: 2,
      totalBilledAmount: 14720.5,
      cptCodes: ['99285', '70450'],
      earliestDate: '2024-03-14',
      latestDate: '2024-03-14',
      hasDuplicateBilling: false,
      percentageOfTotal: 65.4,
    },
  ];

  const csv = generateProviderSummaryCsv(summaries);
  assert.ok(csv.includes('Provider_Name,Facility_Name,Service_Count,Total_Billed_USD,Percentage_Share'));
  assert.ok(csv.includes('"Dr. Gregory Vance, MD"'));
  assert.ok(csv.includes('"14720.50"'));
  assert.ok(csv.includes('"65.4%"'));
  assert.ok(csv.includes('VERIFIED_CLEAN'));
});

