import React, { useState } from 'react';
import {
  UploadCloud,
  FileText,
  CheckCircle2,
  AlertTriangle,
  Play,
  Layers,
  Cpu,
  ArrowRight,
  ShieldCheck,
  Check,
  Trash2,
  Tag,
  FileCheck2,
} from 'lucide-react';
import { LegalCase } from '../data/cases';
import { classifyProviderBundle, ProviderCategory } from '../utils/providerClassifier';
import { api, ApiDocument, CaseMeta } from '../api/client';

interface IntakePipelineProps {
  activeCase: LegalCase | null;
  documents: ApiDocument[]; // documents of the active case, kept fresh by the parent
  onCaseCreated: (caseId: string) => void;
  onDocumentsUploaded: () => void;
  onNavigateReviewer: () => void;
}

interface QueuedFile {
  id: string;
  file: File;
  category: ProviderCategory;
  confidence: number;
  error?: string;
}

const CATEGORY_OPTIONS: ProviderCategory[] = [
  'EMS & Trauma Transport',
  'Emergency Dept & Hospital Inpatient',
  'Diagnostic Radiology / Imaging',
  'Surgical Specialist & Operative Pavilion',
  'Physical Therapy & Rehabilitation',
  'Insurance Liens & Subrogation Ledgers',
  'Law Enforcement & Collision Reports',
  'Specialist Consultation & General',
];

// Must match backend/ingestion/image_converter.py; the server re-checks the actual file contents
const ACCEPTED_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.heic', '.heif', '.tif', '.tiff', '.webp', '.bmp', '.gif'];
const ACCEPT_ATTRIBUTE = [
  ...ACCEPTED_EXTENSIONS,
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/heic',
  'image/heif',
  'image/tiff',
  'image/webp',
  'image/bmp',
  'image/gif',
].join(',');

const isAcceptedFile = (f: File) => ACCEPTED_EXTENSIONS.some((ext) => f.name.toLowerCase().endsWith(ext));
const isImageFile = (f: File) => !f.name.toLowerCase().endsWith('.pdf');

const PIPELINE_STAGES = [
  { num: 1, title: 'Encrypted Upload', desc: 'AES-256-GCM at rest, 7-day TTL' },
  { num: 2, title: 'Text Layer / Local OCR', desc: 'Scanned pages OCR’d on this server' },
  { num: 3, title: 'PII Redaction', desc: 'Names, DOB, SSN, MRN, address, phone' },
  { num: 4, title: 'Entity Extraction', desc: 'Only redacted text reaches the model' },
  { num: 5, title: 'Source Verification', desc: 'Quotes and amounts checked against page' },
];

const EMPTY_META: CaseMeta = {
  caseCaption: '',
  courtDocket: '',
  plaintiff: { name: '', dob: '', age: null, occupation: '' },
  defendant: { name: '', carrier: '', claimNumber: '', policyLimit: null },
  dateOfLoss: '',
  claimedSpecialsTotal: null,
  liabilitySummary: '',
  narrativeSummary: '',
  enablePiiRedaction: true,
};

const inputClass =
  'w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-slate-900';

function stageForDocument(doc: ApiDocument): number {
  if (doc.status === 'COMPLETED') return 6;
  if (doc.status === 'QUEUED') return 1;
  if (doc.status === 'FAILED') return 0;
  return doc.progressPercent >= 90 ? 5 : 2;
}

export const IntakePipeline: React.FC<IntakePipelineProps> = ({
  activeCase,
  documents: caseDocuments,
  onCaseCreated,
  onDocumentsUploaded,
  onNavigateReviewer,
}) => {
  const [target, setTarget] = useState<'new' | 'active'>(activeCase ? 'active' : 'new');
  const [meta, setMeta] = useState<CaseMeta>(EMPTY_META);
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveTarget = activeCase ? target : 'new';
  // A new case has nothing processed yet; only show the active case's documents when adding to it
  const pipelineCase = effectiveTarget === 'active' ? activeCase : null;
  const documents = pipelineCase ? caseDocuments : [];
  const totalSizeMb = (queue.reduce((sum, q) => sum + q.file.size, 0) / 1024 / 1024).toFixed(1);

  const updateMeta = (patch: Partial<CaseMeta>) => setMeta((prev) => ({ ...prev, ...patch }));
  const updatePlaintiff = (patch: Partial<CaseMeta['plaintiff']>) =>
    setMeta((prev) => ({ ...prev, plaintiff: { ...prev.plaintiff, ...patch } }));
  const updateDefendant = (patch: Partial<CaseMeta['defendant']>) =>
    setMeta((prev) => ({ ...prev, defendant: { ...prev.defendant, ...patch } }));

  const handleAddFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const added = Array.from(files)
      .filter(isAcceptedFile)
      .map((file, idx) => {
        const { category, confidence } = classifyProviderBundle(file.name);
        return { id: `${Date.now()}-${idx}-${file.name}`, file, category, confidence };
      });
    if (added.length < files.length) {
      const skipped = Array.from(files).filter((f) => !isAcceptedFile(f)).map((f) => f.name);
      setError(
        `Skipped ${skipped.join(', ')}: only PDF and image files (PNG, JPEG, HEIC, TIFF, WebP, BMP, GIF) are accepted.`
      );
    }
    setQueue((prev) => [...prev, ...added]);
  };

  const handleSubmit = async () => {
    if (queue.length === 0) return;
    if (
      effectiveTarget === 'new' &&
      (!meta.caseCaption.trim() || !meta.plaintiff.name.trim() || !meta.defendant.name.trim() || !meta.dateOfLoss)
    ) {
      setError('Case caption, plaintiff, defendant and date of loss are required. The plaintiff name is also used to redact the patient name.');
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      const caseId =
        effectiveTarget === 'active' && activeCase ? activeCase.id : (await api.createCase(meta)).id;

      // Upload sequentially so bundle page numbering follows queue order
      const failed: QueuedFile[] = [];
      for (const item of queue) {
        try {
          await api.uploadDocument(caseId, item.file);
        } catch (err) {
          failed.push({ ...item, error: err instanceof Error ? err.message : String(err) });
        }
      }
      setQueue(failed);
      if (failed.length) setError(`${failed.length} file(s) were rejected; see the queue below.`);

      if (effectiveTarget === 'new') {
        setMeta(EMPTY_META);
        setTarget('active');
        onCaseCreated(caseId);
      } else {
        onDocumentsUploaded();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const processing = documents.filter((d) => d.status === 'QUEUED' || d.status === 'PROCESSING');
  const pipelineStage = processing.length
    ? Math.min(...processing.map(stageForDocument))
    : documents.length
    ? 6
    : 0;

  return (
    <div className="flex-1 overflow-auto bg-slate-50 p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div>
          <div className="flex items-center gap-2">
            <Layers className="w-6 h-6 text-blue-600" />
            <h2 className="text-xl font-bold text-slate-900 font-serif">Medical Record Intake</h2>
          </div>
          <p className="text-xs text-slate-600 mt-1">
            Upload provider records as PDFs or images. Each file is encrypted on arrival, scans and photos are OCR'd on this server, and
            all text is redacted before any extraction model sees it.
          </p>
        </div>

        {/* Target case */}
        <div className="bg-white rounded-lg border border-slate-200 p-5 space-y-4 shadow-xs">
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <span className="font-bold text-slate-900">Add records to:</span>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="radio"
                checked={effectiveTarget === 'new'}
                onChange={() => setTarget('new')}
              />
              New case
            </label>
            <label className={`flex items-center gap-1.5 ${activeCase ? 'cursor-pointer' : 'opacity-40'}`}>
              <input
                type="radio"
                disabled={!activeCase}
                checked={effectiveTarget === 'active'}
                onChange={() => setTarget('active')}
              />
              Active case{activeCase ? `: ${activeCase.caseCaption}` : ''}
            </label>
          </div>

          {effectiveTarget === 'new' && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <label className="space-y-1 md:col-span-2">
                <span className="text-slate-600 font-medium">Case caption *</span>
                <input className={inputClass} value={meta.caseCaption} placeholder="Doe v. Roe Logistics"
                  onChange={(e) => updateMeta({ caseCaption: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600 font-medium">Court docket</span>
                <input className={inputClass} value={meta.courtDocket}
                  onChange={(e) => updateMeta({ courtDocket: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600 font-medium">Plaintiff name *</span>
                <input className={inputClass} value={meta.plaintiff.name}
                  onChange={(e) => updatePlaintiff({ name: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600 font-medium">Plaintiff DOB</span>
                <input type="date" className={inputClass} value={meta.plaintiff.dob}
                  onChange={(e) => updatePlaintiff({ dob: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600 font-medium">Occupation</span>
                <input className={inputClass} value={meta.plaintiff.occupation}
                  onChange={(e) => updatePlaintiff({ occupation: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600 font-medium">Defendant *</span>
                <input className={inputClass} value={meta.defendant.name}
                  onChange={(e) => updateDefendant({ name: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600 font-medium">Carrier</span>
                <input className={inputClass} value={meta.defendant.carrier}
                  onChange={(e) => updateDefendant({ carrier: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600 font-medium">Claim number</span>
                <input className={inputClass} value={meta.defendant.claimNumber}
                  onChange={(e) => updateDefendant({ claimNumber: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600 font-medium">Policy limit ($)</span>
                <input type="number" min={0} className={inputClass} value={meta.defendant.policyLimit ?? ''}
                  onChange={(e) => updateDefendant({ policyLimit: e.target.value === '' ? null : Number(e.target.value) })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600 font-medium">Date of loss *</span>
                <input type="date" className={inputClass} value={meta.dateOfLoss}
                  onChange={(e) => updateMeta({ dateOfLoss: e.target.value })} />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600 font-medium">Claimed specials ($, optional)</span>
                <input type="number" min={0} step="0.01" className={inputClass} value={meta.claimedSpecialsTotal ?? ''}
                  placeholder="Defaults to the extracted total"
                  onChange={(e) => updateMeta({ claimedSpecialsTotal: e.target.value === '' ? null : Number(e.target.value) })} />
              </label>
              <label className="space-y-1 md:col-span-3">
                <span className="text-slate-600 font-medium">Liability summary</span>
                <textarea rows={2} className={inputClass} value={meta.liabilitySummary}
                  onChange={(e) => updateMeta({ liabilitySummary: e.target.value })} />
              </label>
              <label className="space-y-1 md:col-span-3">
                <span className="text-slate-600 font-medium">Narrative summary</span>
                <textarea rows={2} className={inputClass} value={meta.narrativeSummary}
                  onChange={(e) => updateMeta({ narrativeSummary: e.target.value })} />
              </label>
              <label className="flex items-center gap-2 md:col-span-3 cursor-pointer">
                <input type="checkbox" checked={meta.enablePiiRedaction}
                  onChange={(e) => updateMeta({ enablePiiRedaction: e.target.checked })} />
                <span className="text-slate-700">
                  Redact PII before extraction (strongly recommended when an external LLM provider is configured)
                </span>
              </label>
            </div>
          )}
        </div>

        {/* Drag & Drop Area */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            handleAddFiles(e.dataTransfer.files);
          }}
          className={`p-8 rounded-lg border-2 border-dashed transition-all text-center space-y-3 ${
            isDragOver ? 'border-blue-600 bg-blue-50/60 shadow-md' : 'border-slate-300 bg-white hover:border-slate-400'
          }`}
        >
          <div className="w-12 h-12 bg-blue-50 text-blue-600 rounded-full flex items-center justify-center mx-auto">
            <UploadCloud className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Drag & Drop Provider Records (PDF or Images)</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Digital or scanned PDFs, and images: PNG, JPEG, HEIC (iPhone), TIFF (multi-page), WebP, BMP, GIF. Each image frame becomes one page.
            </p>
          </div>
          <label className="inline-block bg-slate-900 hover:bg-slate-800 text-white px-4 py-2 rounded text-xs font-semibold cursor-pointer transition-colors shadow-xs">
            <span>Choose Files</span>
            <input
              type="file"
              multiple
              accept={ACCEPT_ATTRIBUTE}
              className="hidden"
              onChange={(e) => {
                handleAddFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {error && (
          <div className="flex items-center gap-2 bg-rose-50 border border-rose-200 text-rose-800 text-xs p-3 rounded">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Upload queue */}
        <div className="bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-slate-800 flex items-center gap-2">
              <FileCheck2 className="w-4 h-4 text-blue-600" />
              Upload Queue ({queue.length} file{queue.length === 1 ? '' : 's'}, {totalSizeMb} MB)
            </span>
            <div className="flex items-center gap-2">
              <button onClick={() => setQueue([])} className="text-slate-500 hover:text-slate-900 underline cursor-pointer">
                Clear Queue
              </button>
              <button
                disabled={isSubmitting || queue.length === 0}
                onClick={handleSubmit}
                className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white px-4 py-2 rounded text-xs font-semibold shadow-xs cursor-pointer transition-colors"
              >
                <Play className="w-3.5 h-3.5" />
                <span>
                  {isSubmitting ? 'Uploading…' : effectiveTarget === 'new' ? 'Create Case & Process' : 'Upload & Process'}
                </span>
              </button>
            </div>
          </div>

          {queue.length === 0 ? (
            <div className="p-6 text-center text-slate-400 text-xs">No files queued.</div>
          ) : (
            <div className="divide-y divide-slate-200 text-xs">
              {queue.map((item) => (
                <div key={item.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-[260px] flex-1">
                    <div className="w-9 h-9 rounded bg-blue-50 text-blue-700 flex items-center justify-center shrink-0">
                      <FileText className="w-5 h-5" />
                    </div>
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-semibold text-slate-900 truncate max-w-sm" title={item.file.name}>
                        {item.file.name}
                      </div>
                      <div className="text-slate-500 text-[11px] font-mono">
                        {(item.file.size / 1024 / 1024).toFixed(2)} MB
                        {isImageFile(item.file) && <span className="ml-2 text-blue-700 font-sans">image → OCR</span>}
                      </div>
                      {item.error && <div className="text-rose-700 text-[11px]">Rejected: {item.error}</div>}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5">
                        <Tag className="w-3 h-3 text-slate-400" />
                        <span className="text-[10px] text-slate-500 uppercase tracking-wider font-semibold">
                          Specialty guess from file name ({Math.round(item.confidence * 100)}%)
                        </span>
                      </div>
                      <select
                        value={item.category}
                        onChange={(e) =>
                          setQueue((prev) =>
                            prev.map((q) =>
                              q.id === item.id ? { ...q, category: e.target.value as ProviderCategory, confidence: 1 } : q
                            )
                          )
                        }
                        className="bg-slate-100 hover:bg-slate-200 text-slate-900 border border-slate-300 rounded px-2.5 py-1 text-xs font-semibold cursor-pointer"
                      >
                        {CATEGORY_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      onClick={() => setQueue((prev) => prev.filter((q) => q.id !== item.id))}
                      className="text-slate-400 hover:text-rose-600 p-1 cursor-pointer"
                      title="Remove from queue"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Server-side processing status */}
        <div className="bg-white rounded-lg border border-slate-200 p-6 space-y-4 shadow-xs">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Cpu className="w-4 h-4 text-slate-700" />
              Processing Pipeline{pipelineCase ? `: ${pipelineCase.caseCaption}` : ': new case'}
            </h3>
            <span className="text-xs font-mono text-slate-500">
              {processing.length ? `${processing.length} document(s) in progress` : `${documents.length} document(s)`}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
            {PIPELINE_STAGES.map((step) => {
              const isPast = pipelineStage > step.num;
              const isCurrent = processing.length > 0 && pipelineStage === step.num;
              return (
                <div
                  key={step.num}
                  className={`p-3 rounded border text-xs transition-all ${
                    isCurrent
                      ? 'bg-blue-50 border-blue-400 shadow-xs'
                      : isPast
                      ? 'bg-emerald-50/60 border-emerald-300 text-slate-700'
                      : 'bg-slate-50 border-slate-200 text-slate-400'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-[10px] mb-1">
                    <span>STAGE 0{step.num}</span>
                    {isPast ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : isCurrent ? (
                      <div className="w-3 h-3 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
                    ) : null}
                  </div>
                  <div className="font-bold text-slate-900">{step.title}</div>
                  <div className="text-[10px] text-slate-500 mt-0.5 leading-snug">{step.desc}</div>
                </div>
              );
            })}
          </div>

          {documents.length === 0 && (
            <div className="text-center text-slate-400 text-xs border border-dashed border-slate-300 rounded p-4">
              {pipelineCase
                ? 'No documents uploaded to this case yet.'
                : 'Nothing processed yet. Queue files above and click "Create Case & Process".'}
            </div>
          )}

          {documents.length > 0 && (
            <div className="divide-y divide-slate-200 border border-slate-200 rounded text-xs">
              {documents.map((doc) => (
                <div key={doc.docId} className="p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 font-mono truncate max-w-md" title={doc.fileName}>
                      {doc.fileName}
                    </span>
                    <span className="font-mono text-[11px]">
                      {doc.status === 'COMPLETED' && (
                        <span className="text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded font-bold inline-flex items-center gap-1">
                          <Check className="w-3 h-3" /> COMPLETED
                        </span>
                      )}
                      {doc.status === 'FAILED' && (
                        <span className="text-rose-700 bg-rose-50 px-2 py-0.5 rounded font-bold">FAILED</span>
                      )}
                      {(doc.status === 'QUEUED' || doc.status === 'PROCESSING') && (
                        <span className="text-blue-700 bg-blue-50 px-2 py-0.5 rounded font-bold animate-pulse">
                          {doc.status} {doc.progressPercent}%
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 font-mono flex flex-wrap gap-x-3">
                    <span>
                      Bundle pages {doc.pageOffset + 1}–{doc.pageOffset + doc.pageCount}
                    </span>
                    {doc.sourceFormat === 'image' && (
                      <span title={doc.originalSha256 ? `Original image SHA-256: ${doc.originalSha256}` : undefined}>
                        from image
                      </span>
                    )}
                    {doc.shreddedAt ? <span className="text-rose-600">upload shredded</span> : <span>encrypted at rest</span>}
                    {doc.stats && (
                      <>
                        <span>{doc.stats.ocr_pages} page(s) OCR'd locally</span>
                        <span className="text-emerald-700 inline-flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3" /> {doc.stats.pii_redactions} PII redaction(s)
                        </span>
                      </>
                    )}
                    {doc.extractionEngine && <span>engine: {doc.extractionEngine}</span>}
                    {doc.status !== 'COMPLETED' && <span>{doc.currentStage}</span>}
                  </div>
                  {(doc.status === 'QUEUED' || doc.status === 'PROCESSING') && (
                    <div className="h-1.5 bg-slate-100 rounded overflow-hidden">
                      <div className="h-full bg-blue-600 transition-all" style={{ width: `${doc.progressPercent}%` }} />
                    </div>
                  )}
                  {doc.error && <div className="text-rose-700 text-[11px]">{doc.error}</div>}
                  {doc.warnings.map((w) => (
                    <div key={w} className="text-amber-800 text-[11px] flex items-start gap-1">
                      <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" /> {w}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}

          {documents.length > 0 && processing.length === 0 && (
            <div className="pt-3 border-t border-slate-200 flex items-center justify-between">
              <div className="text-xs text-emerald-800 font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>
                  {pipelineCase?.events.length ?? 0} event(s) extracted from {documents.length} document(s).
                </span>
              </div>
              <button
                onClick={onNavigateReviewer}
                className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2 rounded-md text-xs font-semibold shadow-xs transition-colors cursor-pointer"
              >
                <span>Review Chronology in Split Viewer</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
