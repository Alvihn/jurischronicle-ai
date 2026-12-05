/**
 * Zero-Retention 7-Day Automated Purge Worker Engine
 * Enforces ephemeral storage minimization and cryptographically certified shredding
 * exactly 168 hours (7 days) post-creation.
 *
 * The server (backend/workers/purge_worker.py) performs the real shredding and issues the
 * authoritative certificates; this module mirrors its rules for countdowns and previews.
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

export interface EphemeralArtifact {
  id: string;
  name: string;
  type: 'raw_pdf' | 'ocr_stream' | 'chronology_json' | 'demand_docx';
  createdAt: string; // ISO string
  sizeBytes: number;
  tenantId: string;
  caseId: string;
  isPermanentAccount?: boolean;
  sha256?: string; // hex digest of the artifact's content, when known
}

export interface DestructionCertificate {
  certificateId: string;
  tenantId: string;
  targetResourceId: string;
  resourceName: string;
  resourceType: string;
  createdAt: string;
  purgedAt: string;
  ttlHours: number;
  shredMethod: string;
  fileSizeBytes: number;
  sha256VerificationHash: string;
  authorizedBy: string;
}

export const RETENTION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days in milliseconds

/**
 * Calculates remaining time until auto-purge in hours and minutes
 */
export function getRemainingPurgeTime(createdAtIso: string, referenceTimeMs: number = Date.now()): {
  isExpired: boolean;
  remainingMs: number;
  remainingHours: number;
  remainingMinutes: number;
  formattedCountdown: string;
} {
  const createdMs = new Date(createdAtIso).getTime();
  const expiresAtMs = createdMs + RETENTION_WINDOW_MS;
  const diffMs = expiresAtMs - referenceTimeMs;

  if (diffMs <= 0) {
    return {
      isExpired: true,
      remainingMs: 0,
      remainingHours: 0,
      remainingMinutes: 0,
      formattedCountdown: 'EXPIRED (Pending Shredding)',
    };
  }

  const days = Math.floor(diffMs / (24 * 60 * 60 * 1000));
  const hours = Math.floor((diffMs % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
  const minutes = Math.floor((diffMs % (60 * 60 * 1000)) / (60 * 1000));

  return {
    isExpired: false,
    remainingMs: diffMs,
    remainingHours: Math.floor(diffMs / (60 * 60 * 1000)),
    remainingMinutes: minutes,
    formattedCountdown: `${days}d ${hours}h ${minutes}m`,
  };
}

export const SHRED_METHOD = 'Overwrite (random + zero) and unlink of AES-256-GCM encrypted file';

/**
 * SHA-256 digest of a string, formatted as "sha256:<hex>"
 */
export function generateVerificationHash(input: string): string {
  return `sha256:${bytesToHex(sha256(utf8ToBytes(input)))}`;
}

/**
 * Executes a purge cycle over an array of ephemeral artifacts
 */
export function runPurgeCycle(
  artifacts: EphemeralArtifact[],
  currentDateMs: number = Date.now(),
  forceImmediateShredId?: string
): {
  purgedCertificates: DestructionCertificate[];
  survivingArtifacts: EphemeralArtifact[];
} {
  const purgedCertificates: DestructionCertificate[] = [];
  const survivingArtifacts: EphemeralArtifact[] = [];

  for (const artifact of artifacts) {
    if (artifact.isPermanentAccount) {
      survivingArtifacts.push(artifact);
      continue;
    }

    const { isExpired } = getRemainingPurgeTime(artifact.createdAt, currentDateMs);
    const isForced = forceImmediateShredId && artifact.id === forceImmediateShredId;

    if (isExpired || isForced) {
      const purgeDate = new Date(currentDateMs).toISOString();
      purgedCertificates.push({
        certificateId: `CERT-HIPAA-SHRED-${artifact.id.toUpperCase()}-${Math.floor(currentDateMs / 1000)}`,
        tenantId: artifact.tenantId,
        targetResourceId: artifact.id,
        resourceName: artifact.name,
        resourceType: artifact.type,
        createdAt: artifact.createdAt,
        purgedAt: purgeDate,
        ttlHours: Math.round(((currentDateMs - new Date(artifact.createdAt).getTime()) / 3600000) * 100) / 100,
        shredMethod: SHRED_METHOD,
        fileSizeBytes: artifact.sizeBytes,
        // The certificate attests to the content that was destroyed, not to the certificate itself
        sha256VerificationHash: artifact.sha256
          ? `sha256:${artifact.sha256}`
          : generateVerificationHash(`${artifact.id}:${artifact.createdAt}:${artifact.sizeBytes}`),
        authorizedBy: isForced ? 'Manual User Ephemeral Shred Action' : 'Automated 7-Day Celery Purge Daemon',
      });
    } else {
      survivingArtifacts.push(artifact);
    }
  }

  return { purgedCertificates, survivingArtifacts };
}
