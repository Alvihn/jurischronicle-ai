/**
 * JurisChronicle API client.
 * Requests go to /api/v1 and are authenticated by the dev proxy (vite.config.ts), which attaches
 * the API key server-side so it never ships in the browser bundle.
 */

import { MedicalRecordEvent } from '../utils/guardrails';
import { AuditTrailEntry } from '../utils/auditTrail';
import { DocumentPage, LegalCase } from '../data/cases';

const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  const response = await fetch(`${BASE}${path}`, { ...init, headers });
  if (!response.ok) {
    let detail = response.statusText;
    try {
      const body = await response.json();
      detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
    } catch {
      // non-JSON error body
    }
    throw new ApiError(response.status, detail || `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

// --- Wire types (backend JSON) -------------------------------------------------

export interface ApiEvent {
  event_id: string;
  treatment_date: string;
  provider_name: string;
  facility_name: string;
  category: string;
  clinical_narrative: string;
  icd10_codes: string[];
  cpt_codes: string[];
  billed_amount: number;
  allowed_amount?: number | null;
  citation: {
    page_number: number;
    document_name: string;
    line_or_paragraph?: string | null;
    raw_source_quote: string;
    bounding_box?: number[] | null;
  };
  is_disputed_or_flagged?: boolean;
  flag_reason?: string | null;
}

export interface ApiPage {
  page_number: number;
  document_page: number;
  document_name: string;
  text: string;
  source_layer: string | null;
  ocr_confidence: number;
  sha256: string;
}

export interface ApiDocument {
  docId: string;
  fileName: string;
  status: 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  progressPercent: number;
  currentStage: string;
  error: string | null;
  pageOffset: number;
  pageCount: number;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  expiresAt: string;
  shreddedAt: string | null;
  stats: { total_pages: number; ocr_pages: number; pii_redactions: number; blank_pages: number[] } | null;
  warnings: string[];
  extractionEngine: string | null;
  sourceFormat: 'pdf' | 'image';
  originalSha256: string | null; // hash of the uploaded image when it was converted to PDF
}

export interface CaseMeta {
  caseCaption: string;
  courtDocket: string;
  plaintiff: { name: string; dob: string; age?: number | null; occupation: string };
  defendant: { name: string; carrier: string; claimNumber: string; policyLimit?: number | null };
  dateOfLoss: string;
  claimedSpecialsTotal: number | null;
  liabilitySummary: string;
  narrativeSummary: string;
  enablePiiRedaction: boolean;
}

export interface ApiCaseView {
  id: string;
  createdAt: string;
  expiresAt: string;
  meta: CaseMeta;
  events: ApiEvent[];
  pages: ApiPage[];
  documents: ApiDocument[];
  auditTrail: AuditTrailEntry[];
  auditVerification: { valid: boolean; entries: number; broken_at: number | null };
}

export interface CaseSummary {
  id: string;
  caseCaption: string;
  createdAt: string;
  expiresAt: string;
  documentCount: number;
  processingCount: number;
  eventCount: number;
}

export interface Me {
  tenantId: string;
  actor: string;
  pipelineMode: string;
}

export interface AuditPayload {
  actionType: string;
  targetEntityId?: string;
  targetDescription?: string;
  summary: string;
  details?: Record<string, string | number | undefined>;
}

export interface Certificate {
  certificate_id: string;
  tenant_id: string;
  target_resource_id: string;
  resource_type: string;
  resource_name?: string;
  case_id?: string;
  created_at: string;
  purged_at: string;
  ttl_hours: number;
  cryptographic_shred_method: string;
  shredded_file_size_bytes: number;
  final_sha256_verification: string;
  authorized_by: string;
}

export interface RetentionArtifact {
  id: string;
  caseId: string;
  name: string;
  type: 'raw_pdf' | 'chronology_json';
  createdAt: string;
  expiresAt: string;
  sizeBytes: number;
  tenantId: string;
}

export interface LlmSettings {
  source: 'tenant' | 'server';
  provider: string | null;
  model: string | null;
  baseUrl: string | null;
  hasKey: boolean;
  keyHint: string | null; // last four characters only; the key itself is never returned
  updatedAt: string | null;
  updatedBy: string | null;
  serverDefault: { provider: string | null; model: string | null; mode: string; error?: string };
  byokEnabled: boolean;
  customBaseUrlEnabled: boolean;
  providers: string[];
  defaultModels: Record<string, string>;
}

export interface LlmSettingsInput {
  provider: string;
  apiKey?: string; // omit to keep the stored key
  model?: string;
  baseUrl?: string;
}

export interface FirmAttorney {
  id: string;
  name: string;
  title: string;
  barNumber: string;
  email: string;
}

export interface FirmProfile {
  firmName: string;
  tagline: string;
  address: string; // multi-line
  phone: string;
  email: string;
  website: string;
  attorneys: FirmAttorney[];
  defaultAttorneyId: string | null;
  signatureRole: string;
  defaultEnclosures: string;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

// --- Mapping to the UI model ---------------------------------------------------

export function fromApiEvent(e: ApiEvent): MedicalRecordEvent {
  return {
    eventId: e.event_id,
    treatmentDate: e.treatment_date,
    providerName: e.provider_name,
    facilityName: e.facility_name,
    category: e.category,
    clinicalNarrative: e.clinical_narrative,
    icd10Codes: e.icd10_codes,
    cptCodes: e.cpt_codes,
    billedAmount: e.billed_amount,
    allowedAmount: e.allowed_amount ?? undefined,
    citation: {
      pageNumber: e.citation.page_number,
      documentName: e.citation.document_name,
      lineOrParagraph: e.citation.line_or_paragraph ?? undefined,
      rawSourceQuote: e.citation.raw_source_quote,
    },
    isDisputedOrFlagged: e.is_disputed_or_flagged ?? false,
    flagReason: e.flag_reason ?? undefined,
  };
}

const API_CATEGORIES = [
  'Emergency Care', 'Hospital Inpatient', 'Surgical Procedure', 'Diagnostic Imaging (MRI/CT/X-Ray)',
  'Physical Therapy & Rehab', 'Specialist Consultation', 'Interventional Pain Management',
  'Pharmacy & Medical Devices', 'Other',
];

function toApiCategory(category: string): string {
  const lowered = category.toLowerCase();
  return API_CATEGORIES.find((c) => c.toLowerCase() === lowered || c.toLowerCase().startsWith(lowered)) ?? 'Other';
}

export function toApiEvent(e: MedicalRecordEvent): ApiEvent {
  return {
    event_id: e.eventId,
    treatment_date: e.treatmentDate,
    provider_name: e.providerName,
    facility_name: e.facilityName,
    category: toApiCategory(e.category),
    clinical_narrative: e.clinicalNarrative,
    icd10_codes: e.icd10Codes,
    cpt_codes: e.cptCodes,
    billed_amount: Number(e.billedAmount) || 0,
    allowed_amount: e.allowedAmount ?? null,
    citation: {
      page_number: e.citation.pageNumber,
      document_name: e.citation.documentName,
      line_or_paragraph: e.citation.lineOrParagraph ?? null,
      raw_source_quote: e.citation.rawSourceQuote,
    },
    is_disputed_or_flagged: e.isDisputedOrFlagged ?? false,
    flag_reason: e.flagReason ?? null,
  };
}

function toDocumentPage(page: ApiPage, events: MedicalRecordEvent[]): DocumentPage {
  const onPage = events.find((e) => e.citation.pageNumber === page.page_number);
  const firstLine = page.text.split('\n').map((l) => l.trim()).find(Boolean);
  return {
    pageNumber: page.page_number,
    title: (firstLine || `${page.document_name} p.${page.document_page} (blank)`).slice(0, 90),
    documentType: page.source_layer === 'local_ocr' ? 'Scanned (local OCR)' : 'Digital PDF',
    date: onPage?.treatmentDate ?? '',
    facility: onPage?.facilityName ?? page.document_name,
    provider: onPage?.providerName ?? `${page.document_name}, page ${page.document_page}`,
    rawContent: page.text,
    ocrBoundingBoxes: [],
    documentName: page.document_name,
    documentPage: page.document_page,
    sourceLayer: page.source_layer ?? undefined,
    sha256: page.sha256,
  };
}

export function toLegalCase(view: ApiCaseView): LegalCase {
  const events = view.events.map(fromApiEvent);
  const { meta } = view;
  const extractedTotal = Math.round(events.reduce((sum, e) => sum + e.billedAmount, 0) * 100) / 100;
  return {
    id: view.id,
    caseCaption: meta.caseCaption,
    courtDocket: meta.courtDocket,
    plaintiff: {
      name: meta.plaintiff.name,
      dob: meta.plaintiff.dob,
      age: meta.plaintiff.age ?? 0,
      occupation: meta.plaintiff.occupation,
    },
    defendant: {
      name: meta.defendant.name,
      carrier: meta.defendant.carrier,
      claimNumber: meta.defendant.claimNumber,
      policyLimit: meta.defendant.policyLimit ?? 0,
    },
    dateOfLoss: meta.dateOfLoss,
    claimedSpecialsTotal: meta.claimedSpecialsTotal ?? extractedTotal,
    liabilitySummary: meta.liabilitySummary,
    narrativeSummary: meta.narrativeSummary,
    pages: view.pages.map((p) => toDocumentPage(p, events)),
    events,
    createdAt: view.createdAt,
    expiresAt: view.expiresAt,
  };
}

// --- Endpoints -----------------------------------------------------------------

export const api = {
  me: () => request<Me>('/me'),
  listCases: () => request<CaseSummary[]>('/cases'),
  getCase: (caseId: string) => request<ApiCaseView>(`/cases/${encodeURIComponent(caseId)}`),
  createCase: (meta: CaseMeta) => request<ApiCaseView>('/cases', { method: 'POST', body: JSON.stringify(meta) }),
  updateCase: (
    caseId: string,
    body: { events?: MedicalRecordEvent[]; claimedSpecialsTotal?: number; audit: AuditPayload }
  ) =>
    request<ApiCaseView>(`/cases/${encodeURIComponent(caseId)}`, {
      method: 'PUT',
      body: JSON.stringify({
        ...(body.events ? { events: body.events.map(toApiEvent) } : {}),
        ...(body.claimedSpecialsTotal !== undefined ? { claimedSpecialsTotal: body.claimedSpecialsTotal } : {}),
        audit: body.audit,
      }),
    }),
  addAudit: (caseId: string, audit: AuditPayload) =>
    request<AuditTrailEntry>(`/cases/${encodeURIComponent(caseId)}/audit`, { method: 'POST', body: JSON.stringify(audit) }),
  deleteCase: (caseId: string) =>
    request<{ certificates: Certificate[] }>(`/cases/${encodeURIComponent(caseId)}`, { method: 'DELETE' }),
  uploadDocument: (caseId: string, file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return request<ApiDocument>(`/cases/${encodeURIComponent(caseId)}/documents`, { method: 'POST', body: form });
  },
  getDocument: (caseId: string, docId: string) =>
    request<ApiDocument>(`/cases/${encodeURIComponent(caseId)}/documents/${encodeURIComponent(docId)}`),
  shredDocument: (caseId: string, docId: string) =>
    request<Certificate>(`/cases/${encodeURIComponent(caseId)}/documents/${encodeURIComponent(docId)}/shred`, {
      method: 'POST',
    }),
  llmSettings: () => request<LlmSettings>('/settings/llm'),
  saveLlmSettings: (input: LlmSettingsInput) =>
    request<LlmSettings>('/settings/llm', { method: 'PUT', body: JSON.stringify(input) }),
  clearLlmSettings: () => request<LlmSettings>('/settings/llm', { method: 'DELETE' }),
  firmProfile: () => request<FirmProfile>('/settings/firm'),
  saveFirmProfile: ({ updatedAt, updatedBy, ...profile }: FirmProfile) =>
    request<FirmProfile>('/settings/firm', { method: 'PUT', body: JSON.stringify(profile) }),
  retention: () => request<{ artifacts: RetentionArtifact[]; certificates: Certificate[] }>('/retention'),
  runRetentionPurge: () =>
    request<{ purged_count: number; retained_count: number; certificates: Certificate[] }>('/retention/purge', {
      method: 'POST',
    }),
};
