/**
 * Automatic Provider Type Classifier for Bulk Medical PDF Ingestion
 * Categorizes files by medical specialty, facility type, and legal record role.
 */

export type ProviderCategory =
  | 'EMS & Trauma Transport'
  | 'Emergency Dept & Hospital Inpatient'
  | 'Diagnostic Radiology / Imaging'
  | 'Surgical Specialist & Operative Pavilion'
  | 'Physical Therapy & Rehabilitation'
  | 'Insurance Liens & Subrogation Ledgers'
  | 'Law Enforcement & Collision Reports'
  | 'Specialist Consultation & General';

export interface IngestedProviderBundle {
  id: string;
  fileName: string;
  sizeBytes: number;
  estimatedPages: number;
  category: ProviderCategory;
  confidence: number;
  piiScrubbed: boolean;
  status: 'QUEUED' | 'INGESTING' | 'OCR_PROCESSING' | 'EXTRACTED' | 'VERIFIED';
}

/**
 * Classifies a PDF document based on file naming heuristics, OCR text hints, and facility headers.
 */
export function classifyProviderBundle(fileName: string, textSnippet: string = ''): {
  category: ProviderCategory;
  confidence: number;
} {
  const combined = `${fileName.toLowerCase()} ${textSnippet.toLowerCase()}`;

  // 1. Law Enforcement & Crash Reports
  if (
    combined.includes('police') ||
    combined.includes('chp') ||
    combined.includes('collision') ||
    combined.includes('traffic_report') ||
    combined.includes('accident_report') ||
    combined.includes('officer')
  ) {
    return { category: 'Law Enforcement & Collision Reports', confidence: 0.98 };
  }

  // 2. EMS & Ambulance
  if (
    combined.includes('ems') ||
    combined.includes('ambulance') ||
    combined.includes('paramedic') ||
    combined.includes('pcr_') ||
    combined.includes('pre-hospital') ||
    combined.includes('transport')
  ) {
    return { category: 'EMS & Trauma Transport', confidence: 0.96 };
  }

  // 3. Emergency Dept & Hospital
  if (
    combined.includes('emergency') ||
    combined.includes('trauma_center') ||
    combined.includes('ed_') ||
    combined.includes('er_') ||
    combined.includes('hospital') ||
    combined.includes('inpatient') ||
    combined.includes('icu')
  ) {
    return { category: 'Emergency Dept & Hospital Inpatient', confidence: 0.95 };
  }

  // 4. Radiology / Diagnostic Imaging
  if (
    combined.includes('mri') ||
    combined.includes('radiology') ||
    combined.includes('ct_') ||
    combined.includes('scan') ||
    combined.includes('x-ray') ||
    combined.includes('xray') ||
    combined.includes('imaging')
  ) {
    return { category: 'Diagnostic Radiology / Imaging', confidence: 0.97 };
  }

  // 5. Surgical & Operative Pavilion
  if (
    combined.includes('operative') ||
    combined.includes('surgery') ||
    combined.includes('surgical') ||
    combined.includes('acdf') ||
    combined.includes('discectomy') ||
    combined.includes('surgeon') ||
    combined.includes('post-op')
  ) {
    return { category: 'Surgical Specialist & Operative Pavilion', confidence: 0.95 };
  }

  // 6. Liens & Subrogation Ledgers
  if (
    combined.includes('lien') ||
    combined.includes('subrogation') ||
    combined.includes('ledger') ||
    combined.includes('billing_statement') ||
    combined.includes('health_insurance') ||
    combined.includes('blue_shield') ||
    combined.includes('cms_') ||
    combined.includes('medicare')
  ) {
    return { category: 'Insurance Liens & Subrogation Ledgers', confidence: 0.99 };
  }

  // 7. Physical Therapy & Rehab (avoid matching 'dept')
  if (
    combined.includes('physical_therapy') ||
    combined.includes('rehab') ||
    combined.includes('rehabilitation') ||
    combined.includes('sports_med') ||
    combined.includes('therapist') ||
    /\bpt\b|_pt_|^pt_/.test(combined)
  ) {
    return { category: 'Physical Therapy & Rehabilitation', confidence: 0.94 };
  }

  return { category: 'Specialist Consultation & General', confidence: 0.75 };
}
