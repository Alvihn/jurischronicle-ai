import { MedicalRecordEvent } from '../utils/guardrails';

export interface DocumentPage {
  pageNumber: number; // bundle page number, unique across every document in the case
  title: string;
  documentType: string;
  date: string;
  facility: string;
  provider: string;
  rawContent: string; // redacted page text from the backend
  ocrBoundingBoxes: Array<{
    id: string;
    text: string;
    cpt?: string;
    cost?: number;
    box: [number, number, number, number]; // [top%, left%, width%, height%]
  }>;
  documentName?: string;
  documentPage?: number;
  sourceLayer?: string;
  sha256?: string;
}

export interface LegalCase {
  id: string;
  caseCaption: string;
  courtDocket: string;
  plaintiff: {
    name: string;
    dob: string;
    age: number;
    occupation: string;
  };
  defendant: {
    name: string;
    carrier: string;
    claimNumber: string;
    policyLimit: number;
  };
  dateOfLoss: string;
  claimedSpecialsTotal: number;
  liabilitySummary: string;
  narrativeSummary: string;
  pages: DocumentPage[];
  events: MedicalRecordEvent[];
  createdAt?: string;
  expiresAt?: string;
}
