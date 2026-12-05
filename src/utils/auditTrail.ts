/**
 * LexChron Legal Audit Trail & Chain of Custody Engine
 * Tracks all manual amendments, edits, ledger reconciliations, and record deletions.
 *
 * Entries are SHA-256 hash-chained: each hash covers the entry's fields plus the previous
 * entry's hash, so altering or removing any entry breaks every hash after it. The server
 * (backend/security.py) issues the authoritative chain; this module mirrors its canonical
 * form exactly so the browser can verify it independently.
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

export type AuditActionType =
  | 'CASE_CREATED'
  | 'DOCUMENT_UPLOADED'
  | 'DOCUMENT_SHREDDED'
  | 'INITIAL_OCR_INGESTION'
  | 'MANUAL_EDIT'
  | 'MANUAL_DELETION'
  | 'MANUAL_ADDITION'
  | 'LEDGER_RECONCILIATION'
  | 'CHRONOLOGY_AUTO_SORT'
  | 'DUPLICATE_CONSOLIDATION';

export interface AuditTrailEntry {
  auditId: string;
  timestamp: string; // ISO 8601 UTC
  actionType: AuditActionType;
  actor: string;
  targetEntityId: string;
  targetDescription: string;
  summary: string;
  details?: {
    fieldName?: string;
    previousValue?: string | number;
    newValue?: string | number;
    diffSnippet?: string;
    legalRationale?: string;
  };
  previousHash?: string; // hex digest of the preceding entry (64 zeros for the first)
  integrityHash: string; // "sha256:<hex>"
}

export const GENESIS_HASH = '0'.repeat(64);

const HASHED_FIELDS = [
  'auditId',
  'timestamp',
  'actionType',
  'actor',
  'targetEntityId',
  'targetDescription',
  'summary',
] as const;
const HASHED_DETAIL_FIELDS = ['fieldName', 'previousValue', 'newValue', 'legalRationale'] as const;

/**
 * Canonical string hashed for the chain. Must match audit_canonical_string() in backend/security.py.
 */
export function auditCanonicalString(entry: Omit<AuditTrailEntry, 'integrityHash'>, previousHash: string): string {
  const details = entry.details || {};
  return [
    previousHash,
    ...HASHED_FIELDS.map((f) => String(entry[f] ?? '')),
    ...HASHED_DETAIL_FIELDS.map((f) => String(details[f] ?? '')),
  ].join('\n');
}

/**
 * SHA-256 integrity hash of an entry chained to the previous entry's hash
 */
export function computeAuditHash(entry: Omit<AuditTrailEntry, 'integrityHash'>, previousHash: string = GENESIS_HASH): string {
  return `sha256:${bytesToHex(sha256(utf8ToBytes(auditCanonicalString(entry, previousHash))))}`;
}

export interface AuditChainVerification {
  valid: boolean;
  brokenAt: number | null; // index (oldest first) of the first entry that fails verification
  verifiedIds: Set<string>;
}

/**
 * Recomputes the chain over entries in chronological order (oldest first).
 */
export function verifyAuditChain(entries: AuditTrailEntry[]): AuditChainVerification {
  let previous = GENESIS_HASH;
  const verifiedIds = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const expected = computeAuditHash(entry, previous);
    if (entry.previousHash !== previous || entry.integrityHash !== expected) {
      return { valid: false, brokenAt: i, verifiedIds };
    }
    verifiedIds.add(entry.auditId);
    previous = expected.slice('sha256:'.length);
  }
  return { valid: true, brokenAt: null, verifiedIds };
}

/**
 * Creates an audit log entry chained to `previousHash`. Entries sent to the server are
 * re-issued there (id, timestamp, actor, hash), so this is for drafting and offline use.
 */
export function createAuditEntry(
  actionType: AuditActionType,
  actor: string,
  targetEntityId: string,
  targetDescription: string,
  summary: string,
  details?: AuditTrailEntry['details'],
  customTimestamp?: string,
  previousHash: string = GENESIS_HASH
): AuditTrailEntry {
  const timestamp = customTimestamp || new Date().toISOString();
  const auditId = `AUD-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const draft = { auditId, timestamp, actionType, actor, targetEntityId, targetDescription, summary, details, previousHash };
  return { ...draft, integrityHash: computeAuditHash(draft, previousHash) };
}

/**
 * Serializes the audit log into RFC 4180 CSV for legal discovery disclosure
 */
export function generateAuditTrailCsv(entries: AuditTrailEntry[]): string {
  const headers = [
    'Audit_ID',
    'Timestamp_UTC',
    'Action_Type',
    'Authorized_Actor',
    'Target_Entity_ID',
    'Target_Description',
    'Summary',
    'Field_Modified',
    'Previous_Value',
    'New_Value',
    'Legal_Rationale',
    'Previous_Hash',
    'Cryptographic_Integrity_Hash',
  ];

  const escape = (val: string | number | undefined | null) => {
    if (val === null || val === undefined) return '""';
    const str = String(val);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return `"${str}"`;
  };

  const rows: string[] = [headers.join(',')];

  for (const entry of entries) {
    const row = [
      escape(entry.auditId),
      escape(entry.timestamp),
      escape(entry.actionType),
      escape(entry.actor),
      escape(entry.targetEntityId),
      escape(entry.targetDescription),
      escape(entry.summary),
      escape(entry.details?.fieldName || ''),
      escape(entry.details?.previousValue ?? ''),
      escape(entry.details?.newValue ?? ''),
      escape(entry.details?.legalRationale || ''),
      escape(entry.previousHash || ''),
      escape(entry.integrityHash),
    ];
    rows.push(row.join(','));
  }

  return rows.join('\r\n');
}
