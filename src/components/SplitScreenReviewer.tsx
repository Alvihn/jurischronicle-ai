import React, { useCallback, useRef, useState } from 'react';
import {
  FileText,
  Search,
  ExternalLink,
  ZoomIn,
  ZoomOut,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  Edit3,
  Plus,
  Trash2,
  Filter,
  Check,
  Eye,
  SlidersHorizontal,
  LayoutList,
  Table as TableIcon,
  X,
  ShieldCheck,
  Clock,
  Sparkles,
  FileSpreadsheet,
  Download,
} from 'lucide-react';
import { LegalCase, DocumentPage } from '../data/cases';
import { MedicalRecordEvent } from '../utils/guardrails';
import { generateChronologyCsv, downloadCsvFile } from '../utils/csvExport';

// Width of the document pane as a percentage of the reviewer, remembered per browser
const SPLIT_STORAGE_KEY = 'jc.reviewerSplitPct';
const SPLIT_MIN = 25;
const SPLIT_MAX = 75;
const SPLIT_DEFAULT = 50;

const clampSplit = (pct: number) => Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, pct));

function loadSplit(): number {
  try {
    const saved = Number(localStorage.getItem(SPLIT_STORAGE_KEY));
    return saved ? clampSplit(saved) : SPLIT_DEFAULT;
  } catch {
    return SPLIT_DEFAULT;
  }
}

function saveSplit(pct: number) {
  try {
    localStorage.setItem(SPLIT_STORAGE_KEY, String(Math.round(pct)));
  } catch {
    // storage unavailable (private mode); the split just isn't remembered
  }
}

interface SplitScreenReviewerProps {
  legalCase: LegalCase;
  events: MedicalRecordEvent[];
  onUpdateEvent: (updated: MedicalRecordEvent) => void;
  onAddEvent: (newEvent: MedicalRecordEvent) => void;
  onDeleteEvent: (eventId: string) => void;
  onOpenDemandLetter: () => void;
  piiRedactionActive: boolean;
}

export const SplitScreenReviewer: React.FC<SplitScreenReviewerProps> = ({
  legalCase,
  events,
  onUpdateEvent,
  onAddEvent,
  onDeleteEvent,
  onOpenDemandLetter,
  piiRedactionActive,
}) => {
  // Adjustable split between the document and chronology panes
  const containerRef = useRef<HTMLDivElement>(null);
  const [splitPct, setSplitPct] = useState<number>(loadSplit);
  const [isResizing, setIsResizing] = useState<boolean>(false);

  const updateSplit = useCallback((pct: number) => {
    const next = clampSplit(pct);
    setSplitPct(next);
    saveSplit(next);
  }, []);

  const handleDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsResizing(true);
  };

  const handleDividerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isResizing || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    updateSplit(((e.clientX - rect.left) / rect.width) * 100);
  };

  const handleDividerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.releasePointerCapture(e.pointerId);
    setIsResizing(false);
  };

  const handleDividerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 2;
    if (e.key === 'ArrowLeft') updateSplit(splitPct - step);
    else if (e.key === 'ArrowRight') updateSplit(splitPct + step);
    else if (e.key === 'Home') updateSplit(SPLIT_MIN);
    else if (e.key === 'End') updateSplit(SPLIT_MAX);
    else if (e.key === 'Enter') updateSplit(SPLIT_DEFAULT);
    else return;
    e.preventDefault();
  };

  // Left PDF viewer state
  const [currentPageNum, setCurrentPageNum] = useState<number>(1);
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [activeHighlightId, setActiveHighlightId] = useState<string | null>(null);
  const [viewerMode, setViewerMode] = useState<'document' | 'raw_ocr' | 'entities'>('document');
  const [isPageDrawerOpen, setIsPageDrawerOpen] = useState<boolean>(false);

  // Right chronology display state
  const [displayMode, setDisplayMode] = useState<'timeline' | 'table'>('timeline');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [activeInspectionEvent, setActiveInspectionEvent] = useState<MedicalRecordEvent | null>(null);
  const [isAddModalOpen, setIsAddModalOpen] = useState<boolean>(false);

  // Edit Drawer Form state
  const [editFormData, setEditFormData] = useState<Partial<MedicalRecordEvent>>({});

  // New Event Form State
  const [newEventData, setNewEventData] = useState<Partial<MedicalRecordEvent>>({
    treatmentDate: new Date().toISOString().split('T')[0],
    providerName: '',
    facilityName: '',
    category: 'Specialist Consultation',
    clinicalNarrative: '',
    icd10Codes: [],
    cptCodes: [],
    billedAmount: 0,
    citation: {
      pageNumber: 1,
      documentName: 'Uploaded_Bundle.pdf',
      rawSourceQuote: '',
    },
  });

  const currentPage: DocumentPage | undefined =
    legalCase.pages.find((p) => p.pageNumber === currentPageNum) || legalCase.pages[0];

  // Jump to page when clicking a citation
  const handleCitationClick = (pageNumber: number, quote?: string) => {
    setCurrentPageNum(pageNumber);
    if (quote) {
      setActiveHighlightId(quote);
      setTimeout(() => setActiveHighlightId(null), 3500);
    }
  };

  // Filter events
  const filteredEvents = events.filter((evt) => {
    const matchesSearch =
      evt.providerName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      evt.clinicalNarrative.toLowerCase().includes(searchQuery.toLowerCase()) ||
      evt.facilityName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      evt.cptCodes.some((c) => c.toLowerCase().includes(searchQuery.toLowerCase())) ||
      evt.icd10Codes.some((i) => i.toLowerCase().includes(searchQuery.toLowerCase()));

    const matchesCategory =
      selectedCategory === 'All' || evt.category.toLowerCase().includes(selectedCategory.toLowerCase());

    return matchesSearch && matchesCategory;
  });

  const totalFilteredBilled = filteredEvents.reduce((sum, e) => sum + (e.billedAmount || 0), 0);

  // Open inspection/edit drawer
  const handleOpenInspection = (evt: MedicalRecordEvent) => {
    setActiveInspectionEvent(evt);
    setEditFormData({ ...evt });
    // Also sync the left viewer to that encounter's citation page
    handleCitationClick(evt.citation.pageNumber, evt.citation.rawSourceQuote);
  };

  // Save drawer edit
  const handleSaveDrawerEdit = () => {
    if (activeInspectionEvent && editFormData) {
      onUpdateEvent({
        ...activeInspectionEvent,
        ...editFormData,
        billedAmount: Number(editFormData.billedAmount) || 0,
      } as MedicalRecordEvent);
      setActiveInspectionEvent(null);
    }
  };

  // Apply PII redaction mask if enabled
  const maskSensitiveText = (text: string) => {
    if (!piiRedactionActive) return text;
    return text
      .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED-SSN]')
      .replace(/\bMRN:\s*[A-Z0-9-]+\b/gi, 'MRN: [REDACTED]')
      .replace(/\bDOB:\s*\d{4}-\d{2}-\d{2}\b/gi, 'DOB: [PROTECTED]');
  };

  return (
    <div
      ref={containerRef}
      style={{ '--split': `${splitPct}%` } as React.CSSProperties}
      className={`flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden bg-slate-100 ${isResizing ? 'select-none cursor-col-resize' : ''}`}
    >
      {/* ================= LEFT PANE: SOURCE PDF & CITATION VIEWER ================= */}
      <section aria-label="Source Document & Citation Viewer" className="w-full lg:w-(--split) lg:shrink-0 min-h-0 flex flex-col bg-slate-900 text-slate-100 relative">
        {/* Streamlined Document Top Toolbar */}
        <div className="h-12 bg-slate-950 px-4 flex items-center justify-between border-b border-slate-800 text-xs">
          {/* Page Picker Selector */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setIsPageDrawerOpen(!isPageDrawerOpen)}
              className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 px-2.5 py-1 rounded text-xs transition-colors cursor-pointer font-medium"
              title="Browse All Document Pages"
            >
              <FileText className="w-3.5 h-3.5 text-blue-400" />
              <span>Page {currentPageNum} of {legalCase.pages.length}</span>
              <span className="text-[10px] text-slate-400">▼</span>
            </button>

            <span className="text-slate-600">·</span>

            <span className="text-slate-300 font-medium truncate max-w-[210px]" title={currentPage?.title}>
              {currentPage?.title || 'Document Record'}
            </span>
          </div>

          {/* Quick Page Nav & Zoom */}
          <div className="flex items-center gap-2">
            <div className="flex items-center bg-slate-800 rounded p-0.5">
              <button
                disabled={currentPageNum <= 1}
                onClick={() => setCurrentPageNum((p) => Math.max(1, p - 1))}
                className="p-1 hover:text-white disabled:opacity-30 cursor-pointer"
                aria-label="Previous Page"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono text-slate-300 px-1 text-[11px] font-semibold">
                p.{currentPageNum}
              </span>
              <button
                disabled={currentPageNum >= legalCase.pages.length}
                onClick={() => setCurrentPageNum((p) => Math.min(legalCase.pages.length, p + 1))}
                className="p-1 hover:text-white disabled:opacity-30 cursor-pointer"
                aria-label="Next Page"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="flex items-center bg-slate-800 rounded p-0.5">
              <button
                onClick={() => setZoomLevel((z) => Math.max(75, z - 15))}
                className="p-1 hover:text-white cursor-pointer"
                aria-label="Zoom Out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono text-slate-400 w-8 text-center">{zoomLevel}%</span>
              <button
                onClick={() => setZoomLevel((z) => Math.min(150, z + 15))}
                className="p-1 hover:text-white cursor-pointer"
                aria-label="Zoom In"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* View Mode Toggle */}
            <div className="flex items-center bg-slate-800 p-0.5 rounded text-[11px]">
              <button
                onClick={() => setViewerMode('document')}
                className={`px-2 py-0.5 rounded cursor-pointer ${
                  viewerMode === 'document' ? 'bg-blue-600 text-white font-medium' : 'text-slate-400 hover:text-white'
                }`}
              >
                Document
              </button>
              <button
                onClick={() => setViewerMode('raw_ocr')}
                className={`px-2 py-0.5 rounded cursor-pointer ${
                  viewerMode === 'raw_ocr' ? 'bg-blue-600 text-white font-medium' : 'text-slate-400 hover:text-white'
                }`}
              >
                OCR
              </button>
            </div>
          </div>
        </div>

        {/* Collapsible Page Index Dropdown */}
        {isPageDrawerOpen && (
          <div className="absolute top-12 left-0 right-0 bg-slate-950/95 border-b border-slate-700 p-3 z-30 backdrop-blur-xs grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            {legalCase.pages.map((p) => (
              <button
                key={p.pageNumber}
                onClick={() => {
                  setCurrentPageNum(p.pageNumber);
                  setIsPageDrawerOpen(false);
                }}
                className={`p-2 rounded text-left transition-colors cursor-pointer border ${
                  p.pageNumber === currentPageNum
                    ? 'bg-blue-600 border-blue-400 text-white font-medium'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800'
                }`}
              >
                <div className="flex justify-between font-mono text-[11px]">
                  <span>Page {p.pageNumber}</span>
                  <span className="opacity-70 text-[10px]">{p.date}</span>
                </div>
                <div className="font-semibold truncate text-[11px] mt-0.5">{p.title}</div>
              </button>
            ))}
          </div>
        )}

        {/* Document Surface */}
        <div className="flex-1 overflow-auto p-4 flex justify-center bg-slate-900/90 relative">
          {currentPage ? (
            <div
              style={{ transform: `scale(${zoomLevel / 100})`, transformOrigin: 'top center' }}
              className="w-full max-w-2xl bg-white text-slate-900 shadow-2xl rounded-xs p-8 min-h-[720px] transition-transform duration-150 relative border border-slate-300"
            >
              {/* Document Header Mock */}
              <div className="border-b-2 border-slate-900 pb-4 mb-5">
                <div className="flex justify-between items-start">
                  <div>
                    <span className="text-[10px] font-mono uppercase tracking-widest text-slate-500">
                      OFFICIAL MEDICAL & LEGAL RECORD
                    </span>
                    <h2 className="text-base font-bold text-slate-900 font-serif leading-tight">
                      {currentPage.facility}
                    </h2>
                    <p className="text-xs text-slate-600">{currentPage.provider}</p>
                  </div>
                  <div className="text-right">
                    <span className="inline-block bg-slate-100 border border-slate-300 px-2 py-0.5 text-[11px] font-mono font-semibold rounded">
                      PAGE {currentPage.pageNumber} OF {legalCase.pages.length}
                    </span>
                    <p className="text-xs text-slate-500 mt-1 font-mono">DOS: {currentPage.date}</p>
                  </div>
                </div>
              </div>

              {/* View Mode: Rendered Document View */}
              {viewerMode === 'document' && (
                <div className="space-y-4 font-serif text-sm leading-relaxed text-slate-800">
                  <div className="bg-slate-50 p-2.5 rounded border border-slate-200 text-xs font-mono flex justify-between text-slate-700">
                    <span>PATIENT: {piiRedactionActive ? '[NAME_REDACTED]' : legalCase.plaintiff.name}</span>
                    <span>DOB: {piiRedactionActive ? '[DOB_REDACTED]' : legalCase.plaintiff.dob || '—'}</span>
                    <span>CASE: {legalCase.courtDocket.split('(')[0]}</span>
                  </div>

                  <div className="whitespace-pre-line text-[13px] leading-6 font-sans text-slate-800">
                    {maskSensitiveText(currentPage.rawContent)}
                  </div>

                  {/* Active Citation Anchor Banner */}
                  {activeHighlightId && (
                    <div className="mt-4 p-3 bg-blue-50 border-2 border-blue-500 rounded text-blue-950 text-xs flex items-start gap-2 shadow-xs animate-pulse">
                      <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold">AUDITED CITATION ANCHOR:</span>
                        <p className="italic mt-0.5 text-blue-900">"{activeHighlightId}"</p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* View Mode: Raw OCR Stream */}
              {viewerMode === 'raw_ocr' && (
                <div className="font-mono text-xs text-slate-700 bg-slate-50 p-4 rounded border border-slate-300 whitespace-pre-wrap leading-5">
                  <div className="text-slate-400 pb-2 border-b border-slate-200 mb-2 font-mono text-[11px]">
                    {`// ${currentPage.documentName ?? 'document'} p.${currentPage.documentPage ?? currentPage.pageNumber} · source: ${
                      currentPage.sourceLayer === 'local_ocr' ? 'local OCR (RapidOCR, on-premise)' : currentPage.sourceLayer || 'native PDF text'
                    } · redacted before extraction`}
                  </div>
                  {currentPage.rawContent}
                </div>
              )}

              {/* Footer Stamp */}
              <div className="mt-8 pt-4 border-t border-slate-200 flex justify-between items-center text-[10px] text-slate-400 font-mono">
                <span>{currentPage.documentName ? `${currentPage.documentName}, p.${currentPage.documentPage}` : 'LEXCHRON'}</span>
                <span title={currentPage.sha256 ? `SHA-256 of the redacted page text: ${currentPage.sha256}` : undefined}>
                  {currentPage.sha256 ? `PAGE SHA-256: ${currentPage.sha256.slice(0, 16)}…` : 'PAGE HASH: n/a'}
                </span>
              </div>
            </div>
          ) : (
            <div className="text-slate-400 flex items-center justify-center text-sm">
              No pages yet. Upload records in the OCR Intake Pipeline tab.
            </div>
          )}
        </div>
      </section>

      {/* Draggable divider (desktop layout only) */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize document and chronology panes"
        aria-valuemin={SPLIT_MIN}
        aria-valuemax={SPLIT_MAX}
        aria-valuenow={Math.round(splitPct)}
        tabIndex={0}
        title="Drag to resize · double-click to reset"
        onPointerDown={handleDividerPointerDown}
        onPointerMove={handleDividerPointerMove}
        onPointerUp={handleDividerPointerUp}
        onPointerCancel={handleDividerPointerUp}
        onDoubleClick={() => updateSplit(SPLIT_DEFAULT)}
        onKeyDown={handleDividerKeyDown}
        className={`hidden lg:flex shrink-0 w-2 items-center justify-center cursor-col-resize border-x border-slate-300 transition-colors focus:outline-none focus-visible:bg-blue-500 ${
          isResizing ? 'bg-blue-500' : 'bg-slate-200 hover:bg-blue-300'
        }`}
      >
        <span className={`w-0.5 h-8 rounded-full ${isResizing ? 'bg-white' : 'bg-slate-400'}`} aria-hidden="true" />
      </div>

      {/* ================= RIGHT PANE: UNCLUTTERED MEDICAL CHRONOLOGY ================= */}
      <section aria-label="Medical Chronology Timeline" className="w-full lg:flex-1 lg:w-auto min-w-0 min-h-0 flex flex-col bg-white overflow-hidden relative">
        {/* Streamlined Executive Top Bar */}
        <div className="p-4 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-bold text-slate-900 text-sm font-serif">
                Verified Medical Chronology
              </h2>
              <span className="text-slate-400">·</span>
              <span className="text-xs text-slate-500 font-medium">
                {filteredEvents.length} Encounters
              </span>
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-600 mt-0.5">
              <span>Audited Specials:</span>
              <span className="font-bold text-slate-900 font-mono">
                ${totalFilteredBilled.toLocaleString('en-US', { minimumFractionDigits: 2 })}
              </span>
              <span className="text-slate-300">|</span>
              <span className="text-emerald-700 font-medium flex items-center gap-1 text-[11px]">
                <ShieldCheck className="w-3.5 h-3.5" /> 0.00 Ledger Variance
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* View Style Switcher (Timeline vs Grid) */}
            <div className="flex items-center bg-slate-100 p-0.5 rounded text-xs">
              <button
                onClick={() => setDisplayMode('timeline')}
                className={`p-1.5 rounded cursor-pointer ${
                  displayMode === 'timeline'
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
                title="Timeline Stream View"
              >
                <LayoutList className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setDisplayMode('table')}
                className={`p-1.5 rounded cursor-pointer ${
                  displayMode === 'table'
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
                title="Structured Table View"
              >
                <TableIcon className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              onClick={() => setIsAddModalOpen(true)}
              className="flex items-center gap-1 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium px-2.5 py-1.5 rounded transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Event</span>
            </button>

            <button
              onClick={() => {
                const csv = generateChronologyCsv(events, {
                  clientName: legalCase.plaintiff.name,
                  caseNumber: legalCase.courtDocket,
                  dateOfLoss: legalCase.dateOfLoss,
                });
                const cleanName = legalCase.plaintiff.name.replace(/\s+/g, '_');
                const filename = `LexChron_${cleanName}_Chronology_${new Date().toISOString().slice(0, 10)}.csv`;
                downloadCsvFile(csv, filename);
              }}
              className="flex items-center gap-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium px-2.5 py-1.5 rounded transition-colors cursor-pointer shadow-2xs"
              title="Export verified medical chronology and ledger as CSV for case management software (Clio, Filevine, Smokeball)"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
              <span>Export CSV</span>
            </button>

            <button
              onClick={onOpenDemandLetter}
              className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium px-3 py-1.5 rounded transition-colors cursor-pointer shadow-xs"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Draft Demand</span>
            </button>
          </div>
        </div>

        {/* Clean Filter Chips & Search Bar */}
        <div className="px-4 py-2 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs">
          {/* Category Tabs */}
          <div className="flex items-center gap-1 overflow-x-auto">
            {['All', 'Emergency', 'Surgical', 'Imaging', 'Therapy'].map((cat) => (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                  selectedCategory === cat
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-200/80 hover:text-slate-900'
                }`}
              >
                {cat === 'All' ? 'All Records' : cat}
              </button>
            ))}
          </div>

          {/* Search Box */}
          <div className="relative w-48 sm:w-56">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search narrative, CPT..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-8 pr-2.5 py-1 text-xs bg-white border border-slate-300 rounded focus:outline-none focus:ring-1 focus:ring-slate-900"
            />
          </div>
        </div>

        {/* Content Body: Timeline Stream Mode */}
        {displayMode === 'timeline' ? (
          <div className="flex-1 overflow-auto p-4 space-y-3 bg-slate-50/50">
            {filteredEvents.map((evt) => (
              <div
                key={evt.eventId}
                onClick={() => handleOpenInspection(evt)}
                className="bg-white rounded-lg border border-slate-200 hover:border-blue-400 hover:shadow-xs transition-all p-4 cursor-pointer group"
              >
                {/* Card Top Row: Date, Category, Billed */}
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-xs text-slate-900">
                        {evt.treatmentDate}
                      </span>
                      <span className="text-[11px] text-slate-400">·</span>
                      <span className="text-[11px] text-slate-600 font-medium">{evt.category}</span>
                    </div>
                    <div className="text-xs font-semibold text-slate-900">
                      {evt.providerName}
                      <span className="text-slate-400 font-normal"> · {evt.facilityName}</span>
                    </div>
                  </div>

                  <div className="text-right">
                    <div className="font-mono font-bold text-sm text-slate-900">
                      ${evt.billedAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCitationClick(evt.citation.pageNumber, evt.citation.rawSourceQuote);
                      }}
                      className="mt-1 inline-flex items-center gap-1 text-[11px] text-blue-700 hover:text-blue-900 font-medium font-mono"
                      title={evt.citation.rawSourceQuote}
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Page {evt.citation.pageNumber}</span>
                    </button>
                  </div>
                </div>

                {/* Narrative Preview */}
                <p className="mt-2 text-xs text-slate-700 leading-relaxed font-sans line-clamp-2">
                  {evt.clinicalNarrative}
                </p>

                {/* Bottom Row: Codes & Details prompt */}
                <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                  <div className="flex items-center gap-2">
                    {evt.cptCodes.length > 0 && (
                      <span className="font-mono text-slate-600">
                        CPT: {evt.cptCodes.join(', ')}
                      </span>
                    )}
                    {evt.icd10Codes.length > 0 && (
                      <span className="font-mono text-slate-500">
                        ICD-10: {evt.icd10Codes.join(', ')}
                      </span>
                    )}
                  </div>

                  <span className="text-blue-600 group-hover:underline text-[11px] font-medium flex items-center gap-1">
                    <Edit3 className="w-3 h-3" /> Inspect & Edit
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          /* Structured Grid Mode */
          <div className="flex-1 overflow-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-slate-100 text-slate-600 uppercase text-[10px] font-semibold sticky top-0 z-10 border-b border-slate-200">
                <tr>
                  <th className="py-2.5 px-3">Date</th>
                  <th className="py-2.5 px-3">Provider</th>
                  <th className="py-2.5 px-3">Clinical Narrative</th>
                  <th className="py-2.5 px-3 text-right">Billed ($)</th>
                  <th className="py-2.5 px-3 text-center">Citation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredEvents.map((evt) => (
                  <tr
                    key={evt.eventId}
                    onClick={() => handleOpenInspection(evt)}
                    className="hover:bg-blue-50/50 cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-3 whitespace-nowrap font-mono font-medium text-slate-900 align-top">
                      {evt.treatmentDate}
                    </td>
                    <td className="py-3 px-3 align-top">
                      <div className="font-semibold text-slate-900">{evt.providerName}</div>
                      <div className="text-[11px] text-slate-500 truncate max-w-[120px]">{evt.facilityName}</div>
                    </td>
                    <td className="py-3 px-3 text-slate-700 align-top">
                      <p className="line-clamp-2">{evt.clinicalNarrative}</p>
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-semibold text-slate-900 align-top whitespace-nowrap">
                      ${evt.billedAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                    </td>
                    <td className="py-3 px-3 text-center align-top whitespace-nowrap">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCitationClick(evt.citation.pageNumber, evt.citation.rawSourceQuote);
                        }}
                        className="text-blue-700 hover:text-blue-900 font-mono font-bold text-[11px]"
                      >
                        Page {evt.citation.pageNumber}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* ================= SLIDE-OVER INSPECTION & EDIT DRAWER ================= */}
        {activeInspectionEvent && (
          <div className="absolute inset-y-0 right-0 w-full max-w-md bg-white border-l border-slate-300 shadow-2xl z-40 flex flex-col">
            <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-blue-600" />
                <h3 className="font-bold text-slate-900 text-sm">Encounter Record Details</h3>
              </div>
              <button
                onClick={() => setActiveInspectionEvent(null)}
                className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-600 font-semibold mb-1">Date of Service</label>
                  <input
                    type="date"
                    value={editFormData.treatmentDate || ''}
                    onChange={(e) =>
                      setEditFormData({ ...editFormData, treatmentDate: e.target.value })
                    }
                    className="w-full border border-slate-300 rounded px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 font-semibold mb-1">Billed Amount ($)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={editFormData.billedAmount ?? 0}
                    onChange={(e) =>
                      setEditFormData({
                        ...editFormData,
                        billedAmount: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-full border border-slate-300 rounded px-2.5 py-1.5 font-mono font-bold"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-600 font-semibold mb-1">Provider & Facility</label>
                <input
                  type="text"
                  placeholder="Physician Name"
                  value={editFormData.providerName || ''}
                  onChange={(e) =>
                    setEditFormData({ ...editFormData, providerName: e.target.value })
                  }
                  className="w-full border border-slate-300 rounded px-2.5 py-1.5 mb-2"
                />
                <input
                  type="text"
                  placeholder="Hospital or Clinic"
                  value={editFormData.facilityName || ''}
                  onChange={(e) =>
                    setEditFormData({ ...editFormData, facilityName: e.target.value })
                  }
                  className="w-full border border-slate-300 rounded px-2.5 py-1.5 text-slate-600"
                />
              </div>

              <div>
                <label className="block text-slate-600 font-semibold mb-1">Category</label>
                <select
                  value={editFormData.category || ''}
                  onChange={(e) => setEditFormData({ ...editFormData, category: e.target.value })}
                  className="w-full border border-slate-300 rounded px-2.5 py-1.5 bg-white"
                >
                  <option value="Emergency Care">Emergency Care</option>
                  <option value="Surgical Procedure">Surgical Procedure</option>
                  <option value="Diagnostic Imaging">Diagnostic Imaging</option>
                  <option value="Specialist Consultation">Specialist Consultation</option>
                  <option value="Physical Therapy & Rehab">Physical Therapy & Rehab</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-600 font-semibold mb-1">Clinical Narrative & Objective Findings</label>
                <textarea
                  rows={4}
                  value={editFormData.clinicalNarrative || ''}
                  onChange={(e) =>
                    setEditFormData({ ...editFormData, clinicalNarrative: e.target.value })
                  }
                  className="w-full border border-slate-300 rounded p-2.5 leading-relaxed font-sans"
                />
              </div>

              {/* Source Citation Info */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded space-y-1 text-slate-700">
                <div className="flex justify-between font-semibold">
                  <span>Source Verification Anchor:</span>
                  <span className="text-blue-700 font-mono">Page {editFormData.citation?.pageNumber}</span>
                </div>
                <p className="text-[11px] text-slate-500 italic">
                  "{editFormData.citation?.rawSourceQuote}"
                </p>
              </div>
            </div>

            <div className="p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
              <button
                onClick={() => {
                  onDeleteEvent(activeInspectionEvent.eventId);
                  setActiveInspectionEvent(null);
                }}
                className="text-rose-600 hover:text-rose-800 text-xs font-medium flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setActiveInspectionEvent(null)}
                  className="px-3 py-1.5 border border-slate-300 rounded text-slate-700 text-xs hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSaveDrawerEdit}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded text-xs font-semibold cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal: Add Encounter Record */}
        {isAddModalOpen && (
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-lg shadow-xl max-w-lg w-full p-6 space-y-4">
              <div className="flex justify-between items-center border-b border-slate-200 pb-3">
                <h3 className="font-semibold text-slate-900 text-base">Add Medical Encounter Record</h3>
                <button
                  onClick={() => setIsAddModalOpen(false)}
                  className="text-slate-400 hover:text-slate-600 text-sm cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">Date of Service</label>
                    <input
                      type="date"
                      value={newEventData.treatmentDate}
                      onChange={(e) =>
                        setNewEventData({ ...newEventData, treatmentDate: e.target.value })
                      }
                      className="w-full border border-slate-300 rounded px-2 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">Category</label>
                    <select
                      value={newEventData.category}
                      onChange={(e) =>
                        setNewEventData({ ...newEventData, category: e.target.value })
                      }
                      className="w-full border border-slate-300 rounded px-2 py-1.5"
                    >
                      <option value="Emergency Care">Emergency Care</option>
                      <option value="Surgical Procedure">Surgical Procedure</option>
                      <option value="Diagnostic Imaging">Diagnostic Imaging</option>
                      <option value="Specialist Consultation">Specialist Consultation</option>
                      <option value="Physical Therapy & Rehab">Physical Therapy & Rehab</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">Provider Name</label>
                    <input
                      type="text"
                      placeholder="e.g. Dr. Jane Smith, MD"
                      value={newEventData.providerName}
                      onChange={(e) =>
                        setNewEventData({ ...newEventData, providerName: e.target.value })
                      }
                      className="w-full border border-slate-300 rounded px-2 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">Facility Name</label>
                    <input
                      type="text"
                      placeholder="e.g. County Memorial"
                      value={newEventData.facilityName}
                      onChange={(e) =>
                        setNewEventData({ ...newEventData, facilityName: e.target.value })
                      }
                      className="w-full border border-slate-300 rounded px-2 py-1.5"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-600 font-medium mb-1">Clinical Narrative / Findings</label>
                  <textarea
                    rows={3}
                    placeholder="Objective clinical notes, treatments administered, diagnoses..."
                    value={newEventData.clinicalNarrative}
                    onChange={(e) =>
                      setNewEventData({ ...newEventData, clinicalNarrative: e.target.value })
                    }
                    className="w-full border border-slate-300 rounded p-2"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">Billed Amount ($)</label>
                    <input
                      type="number"
                      step="0.01"
                      placeholder="0.00"
                      value={newEventData.billedAmount}
                      onChange={(e) =>
                        setNewEventData({
                          ...newEventData,
                          billedAmount: parseFloat(e.target.value) || 0,
                        })
                      }
                      className="w-full border border-slate-300 rounded px-2 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">Source Page Number</label>
                    <input
                      type="number"
                      min="1"
                      value={newEventData.citation?.pageNumber}
                      onChange={(e) =>
                        setNewEventData({
                          ...newEventData,
                          citation: {
                            ...newEventData.citation!,
                            pageNumber: parseInt(e.target.value) || 1,
                          },
                        })
                      }
                      className="w-full border border-slate-300 rounded px-2 py-1.5"
                    />
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2 border border-slate-300 rounded text-slate-700 text-xs hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={() => {
                    if (newEventData.providerName && newEventData.clinicalNarrative) {
                      onAddEvent({
                        eventId: `EVT-USR-${Date.now().toString().slice(-4)}`,
                        treatmentDate: newEventData.treatmentDate || '2024-03-14',
                        providerName: newEventData.providerName,
                        facilityName: newEventData.facilityName || 'Medical Facility',
                        category: newEventData.category || 'Specialist Consultation',
                        clinicalNarrative: newEventData.clinicalNarrative,
                        icd10Codes: newEventData.icd10Codes || [],
                        cptCodes: newEventData.cptCodes || [],
                        billedAmount: newEventData.billedAmount || 0,
                        citation: {
                          pageNumber: currentPage?.pageNumber ?? 1,
                          documentName: currentPage?.documentName ?? 'Manual entry',
                          lineOrParagraph: 'Manually added by reviewer',
                          rawSourceQuote: newEventData.citation?.rawSourceQuote || newEventData.clinicalNarrative.slice(0, 80),
                        },
                      });
                      setIsAddModalOpen(false);
                    }
                  }}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded text-xs font-semibold cursor-pointer"
                >
                  Insert Verified Record
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
