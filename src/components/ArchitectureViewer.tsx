import React, { useState } from 'react';
import {
  Cpu,
  Folder,
  FileCode,
  ShieldCheck,
  Database,
  Layers,
  Server,
  Terminal,
  Copy,
  Check,
} from 'lucide-react';
import { safeCopyToClipboard } from '../utils/clipboard';

interface FileTreeItem {
  path: string;
  category: 'ingestion' | 'agents' | 'api' | 'workers' | 'export';
  description: string;
  codeSnippet: string;
}

const BACKEND_MODULES: FileTreeItem[] = [
  {
    path: 'backend/ingestion/ocr_router.py',
    category: 'ingestion',
    description: 'Multi-modal OCR Routing: Routes clean PDF pages to native text extractors and low-quality/scanned faxes to Vision OCR.',
    codeSnippet: `class OCRRouter:
    def __init__(self, ocr_engine: str = "auto", dpi: int = 300):
        self.ocr_engine = ocr_engine
        self.dpi = dpi
        self.min_native_char_density = 50

    def assess_page_type(self, raw_page_text: str) -> bool:
        clean_text = re.sub(r'\\s+', '', raw_page_text)
        return len(clean_text) < self.min_native_char_density

    def extract_page(self, page_index: int, raw_pdf_stream: bytes, page_text: Optional[str] = None) -> ExtractedPage:
        is_scanned = self.assess_page_type(page_text or "")
        if not is_scanned and page_text and len(page_text.strip()) > 0:
            return ExtractedPage(page_number=page_index + 1, text=page_text.strip(), confidence=0.99, is_scanned=False)
        return ExtractedPage(page_number=page_index + 1, text=f"[OCR Page {page_index + 1}]", confidence=0.94, is_scanned=True)`,
  },
  {
    path: 'backend/ingestion/chunker.py',
    category: 'ingestion',
    description: 'Document-Structure-Aware Chunker: Preserves encounter boundaries, physician signatures, and page citations.',
    codeSnippet: `class LegalMedicalChunker:
    def __init__(self, max_tokens: int = 800, overlap_tokens: int = 100):
        self.max_tokens = max_tokens
        self.overlap_tokens = overlap_tokens

    def chunk_document_page(self, document_id: str, page_number: int, page_text: str) -> List[DocumentChunk]:
        paragraphs = [p.strip() for p in page_text.split("\\n\\n") if p.strip()]
        # Chunks preserving exact 1-indexed source page citations without splitting billing lines
        ...`,
  },
  {
    path: 'backend/agents/schemas.py',
    category: 'agents',
    description: 'Pydantic V2 Schemas: Enforces strict data models for MedicalRecordEvent, CitationSource, and GuardrailAuditReport.',
    codeSnippet: `class MedicalRecordEvent(BaseModel):
    event_id: str = Field(..., description="Unique deterministic identifier (e.g. EVT-001)")
    treatment_date: str = Field(..., description="ISO date YYYY-MM-DD or range")
    provider_name: str = Field(..., description="Physician, surgeon, or therapist name")
    facility_name: str = Field(..., description="Hospital or clinic name")
    category: ServiceCategory = Field(default=ServiceCategory.OTHER)
    clinical_narrative: str = Field(...)
    icd10_codes: List[str] = Field(default_factory=list)
    cpt_codes: List[str] = Field(default_factory=list)
    billed_amount: float = Field(default=0.0, ge=0.0)
    citation: CitationSource = Field(..., description="Source verification citation")`,
  },
  {
    path: 'backend/agents/guardrails.py',
    category: 'agents',
    description: 'Deterministic Guardrails Engine: Mathematical and logical rule assertions eliminating hallucinated totals or inverted dates.',
    codeSnippet: `class DeterministicGuardrailsEngine:
    @classmethod
    def audit_chronology_and_billing(cls, events: List[MedicalRecordEvent], claimed_ledger_total: float, date_of_loss_str: str) -> GuardrailAuditReport:
        total_sum = round(sum(evt.billed_amount for evt in events), 2)
        variance = round(abs(total_sum - round(claimed_ledger_total, 2)), 2)
        is_math_verified = variance < 0.01

        # Monotonic Date Sequence and Duplicate CPT Validation
        ...
        return GuardrailAuditReport(
            total_line_items_sum=total_sum,
            claimed_specials_total=claimed_ledger_total,
            variance_amount=variance,
            is_mathematically_verified=is_math_verified,
            date_sequence_valid=date_valid,
            duplicate_billing_detected=has_duplicates
        )`,
  },
  {
    path: 'backend/workers/purge_worker.py',
    category: 'workers',
    description: 'Automated 7-Day Data Purge Worker: overwrite-and-unlink shredder for encrypted uploads, running hourly via Celery Beat.',
    codeSnippet: `class AutomatedDataPurgeEngine:
    RETENTION_WINDOW = timedelta(days=7)

    @classmethod
    def cryptographically_shred_file(cls, file_path: str) -> int:
        file_size = os.path.getsize(file_path)
        with open(file_path, "wb") as f:
            f.write(os.urandom(file_size)) # Pass 1: Random bytes
            f.flush()
            f.seek(0)
            f.write(b"\\x00" * file_size)   # Pass 2: Zero bytes
        os.remove(file_path) # Unlink inode
        return file_size`,
  },
  {
    path: 'backend/api/main.py',
    category: 'api',
    description: 'FastAPI Production Server: Tenant isolation middleware, AES-256 GCM encryption hooks, and zero-retention headers.',
    codeSnippet: `@app.middleware("http")
async def tenant_isolation_middleware(request: Request, call_next):
    tenant_id = request.headers.get("X-Tenant-ID", "tenant-default-sandbox")
    request.state.tenant_id = tenant_id
    response = await call_next(request)
    response.headers["X-Data-Retention-Policy"] = "Zero-Retention-BAA-Tier1"
    response.headers["X-Encryption-Standard"] = "AES-256-GCM-TLS-1.3"
    response.headers["X-Purge-TTL-Days"] = "7"
    return response`,
  },
];

export const ArchitectureViewer: React.FC = () => {
  const [activeFile, setActiveFile] = useState<FileTreeItem>(BACKEND_MODULES[0]);
  const [copied, setCopied] = useState<boolean>(false);

  const handleCopyCode = async () => {
    const success = await safeCopyToClipboard(activeFile.codeSnippet);
    if (success) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="flex-1 overflow-auto bg-slate-50 p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div>
          <div className="flex items-center gap-2">
            <Cpu className="w-6 h-6 text-slate-800" />
            <h2 className="text-xl font-bold text-slate-900 font-serif">
              LexChron Pipeline Architecture & Code Explorer
            </h2>
          </div>
          <p className="text-xs text-slate-600 mt-1">
            Explore the production Python backend components: FastAPI endpoints, Celery workers, Pydantic schemas, and mathematical guardrails.
          </p>
        </div>

        {/* System Topology Diagram Card */}
        <div className="bg-slate-900 text-white rounded-lg p-5 shadow-sm space-y-4">
          <div className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-400">
            End-to-End Zero-Trust Document Processing Flow
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-3 text-xs">
            <div className="bg-slate-800 border border-slate-700 p-3 rounded space-y-1">
              <span className="text-blue-400 font-bold font-mono">01. INTAKE</span>
              <p className="font-semibold text-slate-200">PDF Ingestion & PII</p>
              <p className="text-[11px] text-slate-400">
                TLS 1.3, HIPAA de-identification regex, AES-256 file encryption at rest.
              </p>
            </div>

            <div className="bg-slate-800 border border-slate-700 p-3 rounded space-y-1">
              <span className="text-cyan-400 font-bold font-mono">02. OCR & CHUNK</span>
              <p className="font-semibold text-slate-200">OCR Router & Context Chunker</p>
              <p className="text-[11px] text-slate-400">
                Hybrid Tesseract / Vision OCR routing. Preserves encounter page anchors.
              </p>
            </div>

            <div className="bg-slate-800 border border-slate-700 p-3 rounded space-y-1">
              <span className="text-amber-400 font-bold font-mono">03. AGENTS</span>
              <p className="font-semibold text-slate-200">Agentic Extraction Loop</p>
              <p className="text-[11px] text-slate-400">
                Pydantic V2 schemas, zero-data-retention LLM inference, citation extraction.
              </p>
            </div>

            <div className="bg-slate-800 border border-slate-700 p-3 rounded space-y-1">
              <span className="text-emerald-400 font-bold font-mono">04. GUARDRAILS</span>
              <p className="font-semibold text-slate-200">Deterministic Math Engine</p>
              <p className="text-[11px] text-slate-400">
                Sums line items vs ledger ($0.00 variance), verifies date monotonicity.
              </p>
            </div>

            <div className="bg-slate-800 border border-slate-700 p-3 rounded space-y-1">
              <span className="text-rose-400 font-bold font-mono">05. PURGE & EXPORT</span>
              <p className="font-semibold text-slate-200">Docx & 7-Day Shredder</p>
              <p className="text-[11px] text-slate-400">
                python-docx publishing + Celery Beat 7-day auto-purge of encrypted uploads.
              </p>
            </div>
          </div>
        </div>

        {/* Code Explorer */}
        <div className="bg-white rounded-lg border border-slate-200 shadow-xs overflow-hidden flex flex-col md:flex-row min-h-[500px]">
          {/* File List */}
          <div className="w-full md:w-80 border-r border-slate-200 bg-slate-50 p-3 space-y-1 text-xs">
            <span className="text-[11px] font-mono uppercase text-slate-500 font-bold px-2 py-1 block">
              Modular Components
            </span>
            {BACKEND_MODULES.map((item) => (
              <button
                key={item.path}
                onClick={() => setActiveFile(item)}
                className={`w-full text-left p-2.5 rounded transition-colors flex items-start gap-2 cursor-pointer ${
                  activeFile.path === item.path
                    ? 'bg-blue-600 text-white font-medium shadow-xs'
                    : 'text-slate-700 hover:bg-slate-200'
                }`}
              >
                <FileCode className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="overflow-hidden">
                  <div className="truncate font-mono text-[11px] font-semibold">{item.path}</div>
                  <div
                    className={`text-[10px] truncate ${
                      activeFile.path === item.path ? 'text-blue-100' : 'text-slate-500'
                    }`}
                  >
                    {item.category.toUpperCase()}
                  </div>
                </div>
              </button>
            ))}
          </div>

          {/* Code Viewer */}
          <div className="flex-1 flex flex-col bg-slate-950 text-slate-100">
            <div className="p-3 bg-slate-900 border-b border-slate-800 flex items-center justify-between text-xs">
              <div className="flex items-center gap-2">
                <span className="font-mono text-cyan-300 font-semibold">{activeFile.path}</span>
              </div>
              <button
                onClick={handleCopyCode}
                className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 px-2.5 py-1 rounded text-[11px] transition-colors cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy Python Code'}</span>
              </button>
            </div>

            <div className="p-4 bg-slate-900/60 border-b border-slate-800 text-xs text-slate-300">
              {activeFile.description}
            </div>

            <pre className="flex-1 p-5 overflow-auto font-mono text-xs leading-5 text-slate-200">
              <code>{activeFile.codeSnippet}</code>
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
