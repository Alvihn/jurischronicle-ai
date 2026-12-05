/**
 * LexChron CSV Export Utility for Legal Case Management Software
 * Compatible with Clio, Filevine, Smokeball, Litify, MyCase, and Casepeer.
 */

import { MedicalRecordEvent } from './guardrails';

/**
 * Escapes a cell value conforming to RFC 4180 CSV specifications.
 */
export function escapeCsvCell(value: string | number | undefined | null): string {
  if (value === null || value === undefined) {
    return '""';
  }
  const str = String(value);
  // If the cell contains quotes, commas, or newlines, wrap in quotes and double internal quotes
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return `"${str}"`;
}

/**
 * Serializes the full medical chronology events into a standardized RFC 4180 CSV format.
 */
export function generateChronologyCsv(
  events: MedicalRecordEvent[],
  caseInfo?: { clientName?: string; caseNumber?: string; dateOfLoss?: string }
): string {
  const headers = [
    'Encounter_ID',
    'Date_of_Service',
    'Provider_Name',
    'Facility_Name',
    'Clinical_Category',
    'Billed_Specials_USD',
    'CPT_Codes',
    'ICD10_Diagnosis_Codes',
    'Citation_Document',
    'Citation_Page',
    'Clinical_Narrative',
    'Source_Document_Quote',
    'Billing_Integrity_Flag',
  ];

  const rows: string[] = [headers.join(',')];

  for (const evt of events) {
    const row = [
      escapeCsvCell(evt.eventId),
      escapeCsvCell(evt.treatmentDate),
      escapeCsvCell(evt.providerName),
      escapeCsvCell(evt.facilityName || ''),
      escapeCsvCell(evt.category),
      escapeCsvCell(evt.billedAmount ? evt.billedAmount.toFixed(2) : '0.00'),
      escapeCsvCell((evt.cptCodes || []).join('; ')),
      escapeCsvCell((evt.icd10Codes || []).join('; ')),
      escapeCsvCell(evt.citation?.documentName || ''),
      escapeCsvCell(evt.citation?.pageNumber ? String(evt.citation.pageNumber) : ''),
      escapeCsvCell(evt.clinicalNarrative || ''),
      escapeCsvCell(evt.citation?.rawSourceQuote || ''),
      escapeCsvCell(evt.isDisputedOrFlagged ? `FLAGGED: ${evt.flagReason || 'Audit anomaly'}` : 'VERIFIED'),
    ];
    rows.push(row.join(','));
  }

  return rows.join('\r\n');
}

/**
 * Serializes the provider billing ledger into a financial specials summary CSV.
 */
export function generateBillingLedgerCsv(
  events: MedicalRecordEvent[],
  claimedSpecialsTotal?: number
): string {
  const headers = [
    'Facility_or_Provider_Name',
    'Encounter_Count',
    'Earliest_Service_Date',
    'Latest_Service_Date',
    'Itemized_CPT_Codes',
    'Total_Billed_Specials_USD',
  ];

  // Group by provider
  const map = new Map<
    string,
    { count: number; total: number; cpts: Set<string>; dates: string[] }
  >();

  for (const evt of events) {
    const name = evt.providerName.trim();
    const entry = map.get(name) || {
      count: 0,
      total: 0,
      cpts: new Set<string>(),
      dates: [],
    };
    entry.count += 1;
    entry.total += evt.billedAmount || 0;
    (evt.cptCodes || []).forEach((c) => entry.cpts.add(c));
    if (evt.treatmentDate) entry.dates.push(evt.treatmentDate);
    map.set(name, entry);
  }

  const rows: string[] = [headers.join(',')];
  let grandTotal = 0;

  for (const [providerName, data] of map.entries()) {
    grandTotal += data.total;
    const sortedDates = [...data.dates].sort();
    const row = [
      escapeCsvCell(providerName),
      escapeCsvCell(data.count),
      escapeCsvCell(sortedDates[0] || ''),
      escapeCsvCell(sortedDates[sortedDates.length - 1] || ''),
      escapeCsvCell(Array.from(data.cpts).join('; ')),
      escapeCsvCell(data.total.toFixed(2)),
    ];
    rows.push(row.join(','));
  }

  // Summary Ledger Row
  rows.push([
    escapeCsvCell('TOTAL VERIFIED SPECIALS'),
    escapeCsvCell(events.length),
    escapeCsvCell(''),
    escapeCsvCell(''),
    escapeCsvCell(''),
    escapeCsvCell(grandTotal.toFixed(2)),
  ].join(','));

  if (claimedSpecialsTotal !== undefined) {
    const variance = Math.abs(grandTotal - claimedSpecialsTotal);
    rows.push([
      escapeCsvCell('CLAIMED LEDGER SPECIALS'),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(claimedSpecialsTotal.toFixed(2)),
    ].join(','));

    rows.push([
      escapeCsvCell('MATHEMATICAL VARIANCE'),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(''),
      escapeCsvCell(variance.toFixed(2)),
    ].join(','));
  }

  return rows.join('\r\n');
}

/**
 * Serializes provider billing summaries into CSV format.
 */
export function generateProviderSummaryCsv(
  summaries: Array<{
    providerName: string;
    facilityName?: string;
    encounterCount: number;
    totalBilledAmount: number;
    cptCodes: string[];
    earliestDate: string;
    latestDate: string;
    hasDuplicateBilling: boolean;
    percentageOfTotal?: number;
  }>
): string {
  const headers = [
    'Provider_Name',
    'Facility_Name',
    'Service_Count',
    'Total_Billed_USD',
    'Percentage_Share',
    'CPT_Codes',
    'Date_Range',
    'Billing_Audit_Status',
  ];
  const rows: string[] = [headers.join(',')];
  for (const s of summaries) {
    rows.push(
      [
        escapeCsvCell(s.providerName),
        escapeCsvCell(s.facilityName || ''),
        escapeCsvCell(s.encounterCount),
        escapeCsvCell(s.totalBilledAmount.toFixed(2)),
        escapeCsvCell(s.percentageOfTotal !== undefined ? `${s.percentageOfTotal}%` : ''),
        escapeCsvCell(s.cptCodes.join('; ')),
        escapeCsvCell(s.earliestDate === s.latestDate ? s.earliestDate : `${s.earliestDate} to ${s.latestDate}`),
        escapeCsvCell(s.hasDuplicateBilling ? 'DUPLICATE/OVERLAP_DETECTED' : 'VERIFIED_CLEAN'),
      ].join(',')
    );
  }
  return rows.join('\r\n');
}

/**
 * Triggers an iframe-safe file download for CSV content using Blob and ObjectURL.
 */
export function downloadCsvFile(content: string, filename: string): boolean {
  try {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename.endsWith('.csv') ? filename : `${filename}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return true;
  } catch (error) {
    console.error('Failed to download CSV:', error);
    return false;
  }
}

