import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, Clock, FileCheck, Download, Flame, RefreshCw, AlertTriangle } from 'lucide-react';
import { getRemainingPurgeTime } from '../utils/purgeWorker';
import { api, Certificate, RetentionArtifact } from '../api/client';

interface PurgeManagerProps {
  pipelineMode?: string;
  onCasesChanged?: () => void;
}

export const PurgeManager: React.FC<PurgeManagerProps> = ({ pipelineMode, onCasesChanged }) => {
  const [artifacts, setArtifacts] = useState<RetentionArtifact[]>([]);
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await api.retention();
      setArtifacts(data.artifacts);
      setCertificates([...data.certificates].reverse()); // newest first
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const handleShred = async (art: RetentionArtifact) => {
    const message =
      art.type === 'raw_pdf'
        ? `Shred the encrypted upload "${art.name}" now? Extracted events stay in the case.`
        : `Delete the entire case "${art.name}"? This shreds every upload and removes the chronology and audit trail. It cannot be undone.`;
    if (!window.confirm(message)) return;

    setBusyId(art.id);
    setNotice(null);
    try {
      if (art.type === 'raw_pdf') {
        await api.shredDocument(art.caseId, art.id);
      } else {
        await api.deleteCase(art.caseId);
      }
      onCasesChanged?.();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunPurge = async () => {
    setBusyId('__purge__');
    setNotice(null);
    try {
      const result = await api.runRetentionPurge();
      setNotice(
        `Retention purge complete: ${result.purged_count} expired upload(s) shredded, ${result.retained_count} retained.`
      );
      onCasesChanged?.();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDownloadCert = (cert: Certificate) => {
    const certBlob = new Blob([JSON.stringify(cert, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(certBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${cert.certificate_id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex-1 overflow-auto bg-slate-50 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Banner */}
        <div className="bg-slate-900 text-white rounded-lg p-6 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-6 h-6 text-emerald-400" />
                <h2 className="text-xl font-bold font-serif">Automated 7-Day Purge & Retention Engine</h2>
              </div>
              <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
                Uploaded PDFs are stored encrypted (AES-256-GCM) and shredded 168 hours after upload. Case records
                (chronology, page text, audit trail) expire from the store on the same 7-day TTL. Certificates of
                destruction record the SHA-256 of the destroyed content.
              </p>
            </div>

            <div className="bg-slate-800 p-3 rounded-md border border-slate-700 text-xs font-mono space-y-1">
              <div className="text-slate-400 text-[10px] uppercase tracking-wider">Purge Schedule</div>
              <div className="text-emerald-400 font-bold">
                {pipelineMode === 'celery' ? 'Celery Beat: hourly (run `npm run beat`)' : 'Manual / on demand'}
              </div>
              <button
                onClick={handleRunPurge}
                disabled={busyId !== null}
                className="mt-1 flex items-center gap-1.5 bg-slate-700 hover:bg-slate-600 disabled:opacity-50 px-2 py-1 rounded text-[11px] cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${busyId === '__purge__' ? 'animate-spin' : ''}`} />
                Run retention purge now
              </button>
            </div>
          </div>
        </div>

        {error && (
          <div className="flex items-center gap-2 bg-rose-50 border border-rose-200 text-rose-800 text-xs p-3 rounded">
            <AlertTriangle className="w-4 h-4" />
            <span>{error}</span>
          </div>
        )}
        {notice && <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs p-3 rounded">{notice}</div>}

        {/* Artifacts held for this tenant */}
        <div className="bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Clock className="w-4 h-4 text-blue-600" />
                Retained Artifacts ({artifacts.length} Pending Auto-Purge)
              </h3>
              <p className="text-xs text-slate-500">Encrypted uploads and case records currently held for this tenant.</p>
            </div>
            <button onClick={refresh} className="text-xs text-blue-700 hover:underline cursor-pointer">
              Refresh
            </button>
          </div>

          {loading ? (
            <div className="p-8 text-center text-slate-500 text-xs">Loading…</div>
          ) : artifacts.length === 0 ? (
            <div className="p-8 text-center text-slate-500 text-xs">No uploads or case records are retained.</div>
          ) : (
            <div className="divide-y divide-slate-200">
              {artifacts.map((art) => {
                const countdown = getRemainingPurgeTime(art.createdAt);
                return (
                  <div key={`${art.type}-${art.id}`} className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900 font-mono">{art.name}</span>
                        <span className="bg-slate-100 text-slate-600 px-1.5 py-0.2 rounded text-[10px] font-mono uppercase">
                          {art.type === 'raw_pdf' ? 'encrypted upload' : 'case record'}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-slate-500 text-[11px] font-mono">
                        <span>Size: {(art.sizeBytes / 1024).toFixed(1)} KB</span>
                        <span>·</span>
                        <span>Created: {art.createdAt.slice(0, 16).replace('T', ' ')} UTC</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <div className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">Purge Countdown</div>
                        <div className="font-mono font-bold text-blue-700 text-xs">{countdown.formattedCountdown}</div>
                      </div>

                      <button
                        onClick={() => handleShred(art)}
                        disabled={busyId !== null}
                        className="flex items-center gap-1.5 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 border border-rose-200 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer"
                        title={art.type === 'raw_pdf' ? 'Overwrite and delete the encrypted upload now' : 'Delete the case and all of its data now'}
                      >
                        <Flame className="w-3.5 h-3.5 text-rose-600" />
                        <span>{busyId === art.id ? 'Shredding…' : art.type === 'raw_pdf' ? 'Shred Now' : 'Delete Case'}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Certificates issued by the server */}
        <div className="bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FileCheck className="w-4 h-4 text-emerald-600" />
              Certificates of Destruction ({certificates.length})
            </h3>
          </div>

          {certificates.length === 0 ? (
            <div className="p-8 text-center text-slate-500 text-xs">No artifacts have been destroyed yet.</div>
          ) : (
            <div className="divide-y divide-slate-200">
              {certificates.map((cert) => (
                <div key={cert.certificate_id} className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-emerald-700 font-mono">{cert.certificate_id}</span>
                      <span className="bg-emerald-50 text-emerald-800 text-[10px] font-semibold px-2 py-0.5 rounded border border-emerald-200">
                        {cert.resource_type}
                      </span>
                    </div>
                    <p className="text-slate-700">
                      Target Resource: <span className="font-mono">{cert.resource_name || cert.target_resource_id}</span> (
                      {cert.target_resource_id})
                    </p>
                    <p className="font-mono text-[11px] text-slate-500 break-all">
                      Content SHA-256: <span className="text-slate-700">{cert.final_sha256_verification}</span>
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Purged at: {cert.purged_at} · {cert.cryptographic_shred_method} · Authorized: {cert.authorized_by}
                    </p>
                  </div>

                  <button
                    onClick={() => handleDownloadCert(cert)}
                    className="flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 px-3 py-1.5 rounded text-xs font-medium cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download Certificate</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
