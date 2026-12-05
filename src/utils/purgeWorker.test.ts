import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getRemainingPurgeTime,
  runPurgeCycle,
  generateVerificationHash,
  RETENTION_WINDOW_MS,
  type EphemeralArtifact,
} from './purgeWorker';

test('getRemainingPurgeTime calculates active countdown correctly', () => {
  const baseTime = Date.now();
  // Created 2 days ago (5 days remaining)
  const twoDaysAgo = new Date(baseTime - 2 * 24 * 60 * 60 * 1000).toISOString();
  const result = getRemainingPurgeTime(twoDaysAgo, baseTime);

  assert.equal(result.isExpired, false);
  assert.equal(result.remainingHours >= 119 && result.remainingHours <= 121, true);
  assert.match(result.formattedCountdown, /^4d 23h|^5d/);
});

test('getRemainingPurgeTime marks files older than 7 days as expired', () => {
  const baseTime = Date.now();
  // Created 8 days ago
  const eightDaysAgo = new Date(baseTime - 8 * 24 * 60 * 60 * 1000).toISOString();
  const result = getRemainingPurgeTime(eightDaysAgo, baseTime);

  assert.equal(result.isExpired, true);
  assert.equal(result.remainingHours, 0);
  assert.equal(result.formattedCountdown, 'EXPIRED (Pending Shredding)');
});

test('runPurgeCycle shreds expired artifacts and issues certificates of destruction', () => {
  const now = Date.now();
  const testArtifacts: EphemeralArtifact[] = [
    {
      id: 'art-recent-01',
      name: 'Dr_Blake_Cervical_MRI.pdf',
      type: 'raw_pdf',
      createdAt: new Date(now - 1 * 24 * 60 * 60 * 1000).toISOString(), // 1 day old
      sizeBytes: 8420000,
      tenantId: 'firm-apex-litigation',
      caseId: 'case-vance-apex',
    },
    {
      id: 'art-expired-02',
      name: 'St_Jude_Billing_Ledger_Old.pdf',
      type: 'raw_pdf',
      createdAt: new Date(now - 7.5 * 24 * 60 * 60 * 1000).toISOString(), // 7.5 days old (EXPIRED)
      sizeBytes: 4200150,
      tenantId: 'firm-apex-litigation',
      caseId: 'case-vance-apex',
    },
    {
      id: 'art-permanent-03',
      name: 'Case_Summary_Archived.json',
      type: 'chronology_json',
      createdAt: new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString(), // 10 days old, but permanent!
      sizeBytes: 45000,
      tenantId: 'firm-apex-litigation',
      caseId: 'case-vance-apex',
      isPermanentAccount: true,
    },
  ];

  const cycleResult = runPurgeCycle(testArtifacts, now);

  assert.equal(cycleResult.purgedCertificates.length, 1);
  assert.equal(cycleResult.survivingArtifacts.length, 2);

  const cert = cycleResult.purgedCertificates[0];
  assert.equal(cert.targetResourceId, 'art-expired-02');
  assert.match(cert.certificateId, /^CERT-HIPAA-SHRED/);
  assert.equal(cert.shredMethod.includes('AES-256-GCM'), true);
  assert.ok(cert.sha256VerificationHash.startsWith('sha256:'));
});

test('runPurgeCycle supports immediate manual shredding for emergency zero-retention', () => {
  const now = Date.now();
  const recentArtifact: EphemeralArtifact = {
    id: 'art-force-shred',
    name: 'Sensitive_Deposition_Transcript.pdf',
    type: 'raw_pdf',
    createdAt: new Date(now - 1000).toISOString(),
    sizeBytes: 1200000,
    tenantId: 'firm-apex-litigation',
    caseId: 'case-vance-apex',
  };

  const cycleResult = runPurgeCycle([recentArtifact], now, 'art-force-shred');
  assert.equal(cycleResult.purgedCertificates.length, 1);
  assert.equal(cycleResult.survivingArtifacts.length, 0);
  assert.equal(cycleResult.purgedCertificates[0].authorizedBy, 'Manual User Ephemeral Shred Action');
});

test('generateVerificationHash is a real SHA-256 digest', () => {
  // Known-answer vector: SHA-256("abc")
  assert.equal(
    generateVerificationHash('abc'),
    'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  );
});

test('certificates attest to the artifact content hash when it is known', () => {
  const now = Date.now();
  const contentHash = 'a'.repeat(64);
  const { purgedCertificates } = runPurgeCycle(
    [{ id: 'doc-1', name: 'x.pdf', type: 'raw_pdf', createdAt: new Date(now - 1000).toISOString(), sizeBytes: 10,
       tenantId: 't', caseId: 'c', sha256: contentHash }],
    now,
    'doc-1'
  );
  assert.equal(purgedCertificates[0].sha256VerificationHash, `sha256:${contentHash}`);
});
