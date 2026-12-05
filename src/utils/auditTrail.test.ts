import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAuditEntry,
  computeAuditHash,
  verifyAuditChain,
  generateAuditTrailCsv,
  GENESIS_HASH,
  type AuditTrailEntry,
} from './auditTrail';

const REFERENCE_ENTRY = {
  auditId: 'AUD-1',
  timestamp: '2026-10-28T09:00:00Z',
  actionType: 'MANUAL_EDIT' as const,
  actor: 'Counsel',
  targetEntityId: 'EVT-002',
  targetDescription: 'ED visit',
  summary: 'Amended billed amount',
  details: { fieldName: 'billedAmount', previousValue: '14720.5', newValue: '15100', legalRationale: 'Lien audit' },
};

function buildChain(count: number): AuditTrailEntry[] {
  const chain: AuditTrailEntry[] = [];
  let previous = GENESIS_HASH;
  for (let i = 0; i < count; i++) {
    const entry = createAuditEntry('MANUAL_EDIT', 'Counsel', `EVT-00${i}`, 'Event', `Edit ${i}`, undefined,
      `2026-10-28T09:0${i}:00Z`, previous);
    chain.push(entry);
    previous = entry.integrityHash.slice('sha256:'.length);
  }
  return chain;
}

test('computeAuditHash matches the server implementation (backend/security.py)', () => {
  // Vector produced by backend.security.audit_entry_hash(REFERENCE_ENTRY, GENESIS_HASH)
  assert.equal(
    computeAuditHash(REFERENCE_ENTRY, GENESIS_HASH),
    'sha256:302a79ff3d87595f4818f9679d2ce3869941581b604a94d93437bf1ade33351c'
  );
});

test('computeAuditHash depends on content and on the previous hash', () => {
  const base = computeAuditHash(REFERENCE_ENTRY, GENESIS_HASH);
  assert.notEqual(computeAuditHash({ ...REFERENCE_ENTRY, summary: 'Different' }, GENESIS_HASH), base);
  assert.notEqual(computeAuditHash(REFERENCE_ENTRY, 'f'.repeat(64)), base);
});

test('createAuditEntry produces a well-formed, self-verifying entry', () => {
  const entry = createAuditEntry('MANUAL_EDIT', 'Counsel', 'EVT-002', 'ED visit', 'Amended billed amount', {
    fieldName: 'billedAmount',
    previousValue: 14720.5,
    newValue: 15100.0,
  });

  assert.ok(entry.auditId.startsWith('AUD-'));
  assert.equal(entry.previousHash, GENESIS_HASH);
  assert.match(entry.integrityHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(entry.integrityHash, computeAuditHash(entry, GENESIS_HASH));
});

test('verifyAuditChain accepts an intact chain and pinpoints tampering', () => {
  const chain = buildChain(3);
  assert.deepEqual(verifyAuditChain(chain).valid, true);

  const edited = chain.map((e) => ({ ...e }));
  edited[1].summary = 'Rewritten history';
  const result = verifyAuditChain(edited);
  assert.equal(result.valid, false);
  assert.equal(result.brokenAt, 1);
  assert.ok(result.verifiedIds.has(chain[0].auditId));

  const removed = [chain[0], chain[2]];
  assert.equal(verifyAuditChain(removed).brokenAt, 1);
});

test('generateAuditTrailCsv formats audit trail records into compliant RFC 4180 CSV', () => {
  const trail = buildChain(2);
  const csv = generateAuditTrailCsv(trail);
  const lines = csv.split('\r\n');

  assert.ok(lines[0].includes('Audit_ID'));
  assert.ok(lines[0].includes('Previous_Hash'));
  assert.ok(lines[0].includes('Cryptographic_Integrity_Hash'));
  assert.equal(lines.length, 3); // Header + 2 rows
});
