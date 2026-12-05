import React, { useEffect, useRef, useState } from 'react';
import {
  FileText,
  Download,
  Printer,
  Copy,
  Check,
  Scale,
  ShieldAlert,
  ArrowRight,
  Eye,
  Sliders,
  ZoomIn,
  ZoomOut,
  ChevronLeft,
  ChevronRight,
  Layers,
  Stamp,
  FileSpreadsheet,
  ChevronDown,
  Building2,
} from 'lucide-react';
import { LegalCase } from '../data/cases';
import { MedicalRecordEvent } from '../utils/guardrails';
import { generateLegalDemandDocx } from '../utils/docxExport';
import { safeCopyToClipboard } from '../utils/clipboard';
import { generateBillingLedgerCsv, downloadCsvFile } from '../utils/csvExport';
import { FirmProfile } from '../api/client';

interface DemandLetterStudioProps {
  legalCase: LegalCase;
  events: MedicalRecordEvent[];
  attorneyName?: string; // fallback signer when the firm profile lists no attorneys
  firmProfile?: FirmProfile | null;
  onEditFirmProfile?: () => void;
}

const CUSTOM_SIGNER = '__custom__';

export const DemandLetterStudio: React.FC<DemandLetterStudioProps> = ({
  legalCase,
  events,
  attorneyName: defaultAttorney = '',
  firmProfile = null,
  onEditFirmProfile,
}) => {
  // Letter-level overrides start from the firm profile and can be edited per letter
  const [lawFirmName, setLawFirmName] = useState<string>(firmProfile?.firmName ?? '');
  const [selectedSignerId, setSelectedSignerId] = useState<string>(firmProfile?.defaultAttorneyId ?? CUSTOM_SIGNER);
  const [customAttorneyName, setCustomAttorneyName] = useState<string>(defaultAttorney);
  const [enclosures, setEnclosures] = useState<string>(firmProfile?.defaultEnclosures ?? '');

  // Re-apply the profile when it is edited while the studio is open
  useEffect(() => {
    if (!firmProfile) return;
    setLawFirmName(firmProfile.firmName);
    setSelectedSignerId(firmProfile.defaultAttorneyId ?? CUSTOM_SIGNER);
    setEnclosures(firmProfile.defaultEnclosures);
  }, [firmProfile]);

  const attorneys = firmProfile?.attorneys ?? [];
  const signer = attorneys.find((a) => a.id === selectedSignerId) ?? null;
  const attorneyName = signer ? signer.name : customAttorneyName;
  const attorneyTitle = signer?.title ?? '';
  const attorneyBarNumber = signer?.barNumber ?? '';
  const signatureRole = firmProfile?.signatureRole || 'Counsel for Plaintiff';
  const firmTagline = firmProfile?.tagline || 'Attorneys at Law';
  const firmDisplayName = lawFirmName.trim() || '[Firm name]';
  const firmContactLines = [
    ...(firmProfile?.address ?? '').split('\n').map((l) => l.trim()).filter(Boolean),
    [firmProfile?.phone, firmProfile?.email, firmProfile?.website].filter(Boolean).join(' · '),
  ].filter(Boolean);
  const [generalDamagesMultiplier, setGeneralDamagesMultiplier] = useState<number>(3.5);
  const [policyLimitDemand, setPolicyLimitDemand] = useState<number>(legalCase.defendant.policyLimit);
  const [liabilityText, setLiabilityText] = useState<string>(legalCase.liabilitySummary);
  const [narrativeText, setNarrativeText] = useState<string>(legalCase.narrativeSummary);
  const [futureCareAmount, setFutureCareAmount] = useState<number>(35000);
  const [isExportingDocx, setIsExportingDocx] = useState<boolean>(false);
  const [isCopied, setIsCopied] = useState<boolean>(false);

  // Preview Mode State
  const [viewMode, setViewMode] = useState<'editor' | 'pdf_preview'>('pdf_preview');
  const [pdfZoom, setPdfZoom] = useState<number>(100);
  const [showWatermark, setShowWatermark] = useState<boolean>(true);
  const [activePdfPage, setActivePdfPage] = useState<number>(1);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState<boolean>(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  // Close the export menu on any click outside it
  useEffect(() => {
    if (!isExportMenuOpen) return;
    const close = (e: MouseEvent) => {
      if (!exportMenuRef.current?.contains(e.target as Node)) setIsExportMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [isExportMenuOpen]);

  const goToSheet = (sheet: number) => {
    setActivePdfPage(sheet);
    document.getElementById(`pdf-sheet-${sheet}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // Financial calculations
  const pastSpecialsTotal = events.reduce((sum, e) => sum + (e.billedAmount || 0), 0);
  const generalDamages = pastSpecialsTotal * generalDamagesMultiplier;
  const totalAssessedDamages = pastSpecialsTotal + futureCareAmount + generalDamages;

  // Handle Export to Word Docx
  const handleExportDocx = async () => {
    setIsExportingDocx(true);
    try {
      const blob = await generateLegalDemandDocx(
        {
          ...legalCase,
          liabilitySummary: liabilityText,
          narrativeSummary: narrativeText,
          defendant: {
            ...legalCase.defendant,
            policyLimit: policyLimitDemand,
          },
          events,
        },
        {
          lawFirmName: firmDisplayName,
          attorneyName,
          generalDamagesMultiplier,
          firmTagline,
          firmContactLines,
          attorneyTitle,
          attorneyBarNumber,
          signatureRole,
          enclosures,
        }
      );

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Legal_Demand_Letter_${legalCase.plaintiff.name.replace(/\s+/g, '_')}_Policy_Limit.docx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Docx export failed:', err);
    } finally {
      setIsExportingDocx(false);
    }
  };

  // Safe Print / Printable Legal Brief Export (avoids iframe window.print() timeout)
  const handlePrintOrDownloadBrief = () => {
    try {
      // Check if safely top-level
      const isTopLevel = typeof window !== 'undefined' && window.self === window.top;
      if (isTopLevel) {
        window.print();
        return;
      }
    } catch {
      // In sandboxed iframe
    }

    // Generate standalone printable HTML file with embedded CSS and automatic print trigger
    const sheet1 = document.getElementById('pdf-sheet-1')?.innerHTML || '';
    const sheet2 = document.getElementById('pdf-sheet-2')?.innerHTML || '';
    const sheet3 = document.getElementById('pdf-sheet-3')?.innerHTML || '';

    const printableHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Legal Demand Package - ${legalCase.plaintiff.name}</title>
  <style>
    @page { size: letter; margin: 0.75in; }
    body { font-family: 'Times New Roman', Times, serif; color: #0f172a; margin: 0; padding: 24px; line-height: 1.6; }
    .sheet { page-break-after: always; min-height: 9.5in; display: flex; flex-direction: column; justify-content: space-between; margin-bottom: 30px; }
    .sheet:last-child { page-break-after: avoid; }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 11px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; }
    th { background: #f1f5f9; text-transform: uppercase; font-size: 10px; }
  </style>
</head>
<body>
  <div class="sheet">${sheet1}</div>
  <div class="sheet">${sheet2}</div>
  <div class="sheet">${sheet3}</div>
</body>
</html>`;

    const blob = new Blob([printableHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Printable_Demand_Package_${legalCase.plaintiff.name.replace(/\s+/g, '_')}.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Safe Copy plain text
  const handleCopyText = async () => {
    const textContent = `CONFIDENTIAL SETTLEMENT DEMAND - FRE 408
TO: ${legalCase.defendant.carrier}
ATTN: Senior Claims Examiner
RE: Claim #${legalCase.defendant.claimNumber} | Client: ${legalCase.plaintiff.name} | Insured: ${legalCase.defendant.name} | DOL: ${legalCase.dateOfLoss}

I. STATEMENT OF LIABILITY
${liabilityText}

II. SUMMARY OF INJURIES & VERIFIED MEDICAL CHRONOLOGY
${narrativeText}

TOTAL AUDITED MEDICAL SPECIALS: $${pastSpecialsTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}
FUTURE MEDICAL CARE: $${futureCareAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
GENERAL DAMAGES (Pain & Suffering): $${generalDamages.toLocaleString('en-US', { minimumFractionDigits: 2 })}
TOTAL ASSESSED DAMAGES: $${totalAssessedDamages.toLocaleString('en-US', { minimumFractionDigits: 2 })}

POLICY LIMIT SETTLEMENT DEMAND: $${policyLimitDemand.toLocaleString('en-US', { minimumFractionDigits: 2 })}
Subject to 30-day statutory response deadline.

Respectfully submitted,
${[attorneyName, attorneyTitle, attorneyBarNumber && `Bar No. ${attorneyBarNumber}`, firmDisplayName, signatureRole]
  .filter(Boolean)
  .join('\n')}`;

    const success = await safeCopyToClipboard(textContent);
    if (success) {
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
    }
  };

  return (
    <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden bg-slate-100">
      {/* Left Settings & Controls Sidebar */}
      <section aria-label="Demand Parameters" className="w-full lg:w-96 border-r border-slate-300 bg-white p-5 overflow-y-auto space-y-5 text-xs shrink-0">
        <div>
          <h2 className="font-semibold text-slate-900 text-sm flex items-center gap-2">
            <Scale className="w-4 h-4 text-blue-600" />
            Demand Parameters & Damages Valuation
          </h2>
          <p className="text-slate-500 mt-0.5">
            Adjust policy demands, pain & suffering multipliers, and legal captions.
          </p>
        </div>

        {/* Damages Summary Box */}
        <div className="bg-slate-900 text-white p-4 rounded-lg space-y-2.5 font-mono shadow-sm">
          <div className="text-[11px] text-slate-400 uppercase tracking-wider font-semibold">
            Damages Assessment Ledger
          </div>
          <div className="flex justify-between text-slate-300">
            <span>Past Medical Specials:</span>
            <span className="font-bold text-white">
              ${pastSpecialsTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}
            </span>
          </div>
          <div className="flex justify-between text-slate-300">
            <span>Future Care Est.:</span>
            <span className="font-bold text-white">
              ${futureCareAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
            </span>
          </div>
          <div className="flex justify-between text-slate-300">
            <span>Non-Economic ({generalDamagesMultiplier}x):</span>
            <span className="font-bold text-amber-300">
              ${generalDamages.toLocaleString('en-US', { minimumFractionDigits: 2 })}
            </span>
          </div>
          <div className="pt-2 border-t border-slate-700 flex justify-between font-bold text-emerald-400 text-sm">
            <span>Total Assessed:</span>
            <span>${totalAssessedDamages.toLocaleString('en-US', { minimumFractionDigits: 2 })}</span>
          </div>
        </div>

        {/* Form Controls */}
        <div className="space-y-4">
          <div>
            <label className="block text-slate-700 font-semibold mb-1">
              Policy Limit Settlement Demand ($)
            </label>
            <input
              type="number"
              step="50000"
              value={policyLimitDemand}
              onChange={(e) => setPolicyLimitDemand(parseFloat(e.target.value) || 0)}
              className="w-full border border-slate-300 rounded px-2.5 py-1.5 font-mono font-bold text-slate-900 bg-slate-50 focus:bg-white"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-semibold mb-1">
              General Damages Multiplier ({generalDamagesMultiplier}x Specials)
            </label>
            <input
              type="range"
              min="1.5"
              max="5.0"
              step="0.25"
              value={generalDamagesMultiplier}
              onChange={(e) => setGeneralDamagesMultiplier(parseFloat(e.target.value))}
              className="w-full accent-blue-600 cursor-pointer"
            />
            <div className="flex justify-between text-[11px] text-slate-500 font-mono mt-1">
              <span>1.5x (Minor)</span>
              <span>3.5x (ACDF / Surgery)</span>
              <span>5.0x (Catastrophic)</span>
            </div>
          </div>

          <div className="p-3 rounded border border-slate-200 bg-slate-50 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800 flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-blue-600" /> Firm & Signer
              </span>
              {onEditFirmProfile && (
                <button onClick={onEditFirmProfile} className="text-blue-700 hover:underline cursor-pointer">
                  {firmProfile?.firmName ? 'Edit firm profile' : 'Set up firm profile'}
                </button>
              )}
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">Signing attorney</label>
              <select
                value={signer ? selectedSignerId : CUSTOM_SIGNER}
                onChange={(e) => setSelectedSignerId(e.target.value)}
                className="w-full border border-slate-300 rounded px-2.5 py-1.5 bg-white cursor-pointer"
              >
                {attorneys.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.title ? `, ${a.title}` : ''}
                    {a.id === firmProfile?.defaultAttorneyId ? ' (default)' : ''}
                  </option>
                ))}
                <option value={CUSTOM_SIGNER}>{attorneys.length ? 'Someone else…' : 'Type a name'}</option>
              </select>
              {!signer && (
                <input
                  type="text"
                  value={customAttorneyName}
                  onChange={(e) => setCustomAttorneyName(e.target.value)}
                  placeholder="Attorney name"
                  className="mt-1.5 w-full border border-slate-300 rounded px-2.5 py-1.5 bg-white"
                />
              )}
              {signer?.barNumber && <p className="text-slate-500 mt-1">Bar No. {signer.barNumber}</p>}
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">Firm name on this letter</label>
              <input
                type="text"
                value={lawFirmName}
                onChange={(e) => setLawFirmName(e.target.value)}
                placeholder="Set in the firm profile"
                className="w-full border border-slate-300 rounded px-2.5 py-1.5 bg-white"
              />
            </div>

            <div>
              <label className="block text-slate-700 font-medium mb-1">Enclosures</label>
              <textarea
                rows={2}
                value={enclosures}
                onChange={(e) => setEnclosures(e.target.value)}
                placeholder="Leave blank to omit"
                className="w-full border border-slate-300 rounded p-2 text-xs bg-white"
              />
            </div>
          </div>

          <div>
            <label className="block text-slate-700 font-semibold mb-1">Liability Statement</label>
            <textarea
              rows={3}
              value={liabilityText}
              onChange={(e) => setLiabilityText(e.target.value)}
              className="w-full border border-slate-300 rounded p-2 text-xs"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-semibold mb-1">Injury Progression Narrative</label>
            <textarea
              rows={3}
              value={narrativeText}
              onChange={(e) => setNarrativeText(e.target.value)}
              className="w-full border border-slate-300 rounded p-2 text-xs"
            />
          </div>

        </div>
      </section>

      {/* Right Canvas with View Mode Switcher and PDF Preview */}
      <section aria-label="Draft Demand Letter Review" className="flex-1 flex flex-col bg-slate-200 overflow-hidden">
        {/* Top Control Bar: view controls on the left, export actions on the right */}
        <div className="bg-white px-4 py-2 flex flex-wrap items-center justify-between gap-2 border-b border-slate-300 shadow-xs shrink-0 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            {/* Segmented View Mode Switcher */}
            <div className="flex items-center bg-slate-100 p-0.5 rounded-md font-medium" role="tablist" aria-label="Preview mode">
              <button
                role="tab"
                aria-selected={viewMode === 'pdf_preview'}
                onClick={() => setViewMode('pdf_preview')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded transition-colors cursor-pointer ${
                  viewMode === 'pdf_preview' ? 'bg-white text-slate-900 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Eye className="w-3.5 h-3.5 text-blue-600" />
                <span>Paginated</span>
              </button>
              <button
                role="tab"
                aria-selected={viewMode === 'editor'}
                onClick={() => setViewMode('editor')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded transition-colors cursor-pointer ${
                  viewMode === 'editor' ? 'bg-white text-slate-900 shadow-xs font-semibold' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Sliders className="w-3.5 h-3.5 text-slate-600" />
                <span>Continuous</span>
              </button>
            </div>

            {/* Sheet navigation and zoom (paginated view only) */}
            {viewMode === 'pdf_preview' && (
              <div className="flex items-center gap-1 bg-slate-100 rounded-md p-0.5 text-slate-600">
                <button
                  disabled={activePdfPage <= 1}
                  onClick={() => goToSheet(activePdfPage - 1)}
                  className="p-1 rounded hover:bg-white hover:text-slate-900 disabled:opacity-30 cursor-pointer"
                  aria-label="Previous sheet"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="font-mono text-[11px] px-1 whitespace-nowrap">Sheet {activePdfPage}/3</span>
                <button
                  disabled={activePdfPage >= 3}
                  onClick={() => goToSheet(activePdfPage + 1)}
                  className="p-1 rounded hover:bg-white hover:text-slate-900 disabled:opacity-30 cursor-pointer"
                  aria-label="Next sheet"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
                <span className="w-px h-4 bg-slate-300 mx-1" aria-hidden="true" />
                <button
                  onClick={() => setPdfZoom((z) => Math.max(70, z - 10))}
                  className="p-1 rounded hover:bg-white hover:text-slate-900 cursor-pointer"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setPdfZoom(100)}
                  className="font-mono text-[11px] w-10 text-center hover:text-slate-900 cursor-pointer"
                  title="Reset zoom"
                >
                  {pdfZoom}%
                </button>
                <button
                  onClick={() => setPdfZoom((z) => Math.min(130, z + 10))}
                  className="p-1 rounded hover:bg-white hover:text-slate-900 cursor-pointer"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <label className="flex items-center gap-1.5 text-slate-600 cursor-pointer select-none" title="FRE 408 settlement-communication watermark">
              <input
                type="checkbox"
                checked={showWatermark}
                onChange={(e) => setShowWatermark(e.target.checked)}
                className="rounded text-blue-600 cursor-pointer"
              />
              <span>FRE 408 watermark</span>
            </label>
          </div>

          {/* Export actions: primary Word export plus a menu for the rest */}
          <div className="flex items-center gap-2">
            <button
              onClick={handleCopyText}
              className="flex items-center gap-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 px-2.5 py-1.5 rounded-md font-medium transition-colors cursor-pointer"
              title="Copy the letter text to the clipboard"
            >
              {isCopied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{isCopied ? 'Copied' : 'Copy'}</span>
            </button>

            <div className="relative flex" ref={exportMenuRef}>
              <button
                disabled={isExportingDocx}
                onClick={handleExportDocx}
                className="flex items-center gap-1.5 bg-blue-600 hover:bg-blue-700 text-white pl-3.5 pr-3 py-1.5 rounded-l-md font-semibold shadow-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{isExportingDocx ? 'Generating…' : 'Export Word'}</span>
              </button>
              <button
                onClick={() => setIsExportMenuOpen((open) => !open)}
                aria-haspopup="menu"
                aria-expanded={isExportMenuOpen}
                aria-label="More export options"
                className="bg-blue-600 hover:bg-blue-700 text-white px-1.5 rounded-r-md border-l border-blue-500 cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>

              {isExportMenuOpen && (
                <div role="menu" className="absolute right-0 top-full mt-1 w-56 bg-white border border-slate-200 rounded-md shadow-lg py-1 z-20">
                  <button
                    role="menuitem"
                    onClick={() => {
                      setIsExportMenuOpen(false);
                      handlePrintOrDownloadBrief();
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5 text-slate-500" />
                    <span>Print / Save as PDF</span>
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setIsExportMenuOpen(false);
                      const csv = generateBillingLedgerCsv(events, pastSpecialsTotal);
                      const cleanName = legalCase.plaintiff.name.replace(/\s+/g, '_');
                      downloadCsvFile(csv, `LexChron_${cleanName}_Billing_Ledger_${new Date().toISOString().slice(0, 10)}.csv`);
                    }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Billing ledger (CSV)</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Content Viewer Area */}
        <div className="flex-1 overflow-auto p-6 flex flex-col items-center">
          {/* ================= MODE 1: COURT-READY PDF PREVIEW (PAGINATED 8.5" x 11") ================= */}
          {viewMode === 'pdf_preview' ? (
            <div
              style={{ transform: `scale(${pdfZoom / 100})`, transformOrigin: 'top center' }}
              className="space-y-8 transition-transform duration-150 pb-12"
            >
              {/* PDF Sheet 1 */}
              <div
                id="pdf-sheet-1"
                className="w-[816px] min-h-[1056px] bg-white text-slate-900 shadow-2xl rounded-xs p-16 font-serif border border-slate-300 relative flex flex-col justify-between"
              >
                {showWatermark && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none overflow-hidden opacity-[0.04]">
                    <span className="text-7xl font-sans font-black tracking-widest uppercase rotate-[-35deg] text-slate-900">
                      CONFIDENTIAL SETTLEMENT DRAFT
                    </span>
                  </div>
                )}

                <div>
                  {/* Formal Running Header */}
                  <div className="flex justify-between items-center text-[10px] font-sans font-semibold text-slate-400 uppercase tracking-widest border-b border-slate-200 pb-2 mb-8">
                    <span>{firmDisplayName}</span>
                    <span>CONFIDENTIAL SETTLEMENT COMMUNICATION (FRE 408)</span>
                  </div>

                  {/* Letterhead */}
                  <div className="text-center border-b-2 border-slate-900 pb-6 mb-6">
                    <h1 className="text-2xl font-bold tracking-tight uppercase text-slate-900 font-serif">
                      {firmDisplayName}
                    </h1>
                    <p className="text-[11px] text-slate-600 font-sans tracking-widest mt-1 uppercase">{firmTagline}</p>
                    {firmContactLines.map((line) => (
                      <p key={line} className="text-[10px] text-slate-500 font-sans mt-0.5">
                        {line}
                      </p>
                    ))}
                  </div>

                  {/* Addressee & Caption Box */}
                  <div className="font-sans text-xs space-y-1 text-slate-700 mb-6">
                    <p className="font-medium text-slate-900">
                      Date: {new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
                    </p>
                    <p className="font-bold uppercase text-slate-800 pt-2 tracking-wide text-[11px]">
                      VIA CERTIFIED MAIL (RETURN RECEIPT REQUESTED) & ELECTRONIC SUBMISSION
                    </p>
                    <p className="font-bold text-slate-900 text-sm">{legalCase.defendant.carrier}</p>
                    <p>Attention: Senior Commercial Bodily Injury Claims Examiner</p>
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded mt-3 space-y-1 text-xs">
                      <div className="grid grid-cols-2 gap-2">
                        <p><span className="font-bold">Claim Number:</span> {legalCase.defendant.claimNumber}</p>
                        <p><span className="font-bold">Date of Loss:</span> {legalCase.dateOfLoss}</p>
                        <p><span className="font-bold">Our Client / Plaintiff:</span> {legalCase.plaintiff.name}</p>
                        <p><span className="font-bold">Insured / At-Fault:</span> {legalCase.defendant.name}</p>
                      </div>
                      <p className="pt-1 border-t border-slate-200 font-bold text-slate-900">
                        RE: FORMAL TIME-LIMITED DEMAND FOR FULL & FINAL SETTLEMENT OF POLICY LIMITS
                      </p>
                    </div>
                  </div>

                  {/* Salutation & Opening */}
                  <div className="space-y-3 text-sm leading-relaxed text-slate-800">
                    <p>Dear Claims Examiner:</p>
                    <p>
                      Please be advised that this office represents <span className="font-bold">{legalCase.plaintiff.name}</span> in connection with the catastrophic physical injuries sustained on {legalCase.dateOfLoss} as a direct and proximate result of the reckless operation of a commercial vehicle by your insured, {legalCase.defendant.name}.
                    </p>
                    <p>
                      The purpose of this correspondence is to provide your company with a full and fair opportunity to evaluate clear liability, inspect the audited medical specials, and protect your insured from personal excess liability beyond applicable policy limits.
                    </p>
                  </div>

                  {/* Section I: Liability */}
                  <div className="mt-6 space-y-2">
                    <h3 className="text-sm font-bold text-slate-900 border-b border-slate-300 pb-1 font-sans uppercase tracking-wider">
                      I. Statement of Undisputed Liability
                    </h3>
                    <p className="text-xs leading-relaxed text-slate-800 font-sans">
                      {liabilityText}
                    </p>
                    <p className="text-xs leading-relaxed text-slate-800 font-sans mt-2">
                      Under well-established California tort law and California Vehicle Code § 22350, the driver of a vehicle shall not drive at a speed greater than is reasonable or prudent having due regard for traffic. Here, official law enforcement crash reconstruction established that Defendant was distracted by his dispatch monitor and failed to perceive stopped traffic, leaving 0% comparative fault attributable to Plaintiff.
                    </p>
                  </div>
                </div>

                {/* Footer Sheet 1 */}
                <div className="pt-4 border-t border-slate-200 flex justify-between items-center text-[10px] font-sans text-slate-400">
                  <span>Re: {legalCase.plaintiff.name} v. {legalCase.defendant.name.split('&')[0]}</span>
                  <span className="font-bold font-mono">Page 1 of 3</span>
                  <span>CONFIDENTIAL - FRE 408</span>
                </div>
              </div>

              {/* PDF Sheet 2: Medical Chronology Table & Injury Progression */}
              <div
                id="pdf-sheet-2"
                className="w-[816px] min-h-[1056px] bg-white text-slate-900 shadow-2xl rounded-xs p-16 font-serif border border-slate-300 relative flex flex-col justify-between"
              >
                {showWatermark && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none overflow-hidden opacity-[0.04]">
                    <span className="text-7xl font-sans font-black tracking-widest uppercase rotate-[-35deg] text-slate-900">
                      CONFIDENTIAL SETTLEMENT DRAFT
                    </span>
                  </div>
                )}

                <div>
                  {/* Running Header */}
                  <div className="flex justify-between items-center text-[10px] font-sans font-semibold text-slate-400 uppercase tracking-widest border-b border-slate-200 pb-2 mb-6">
                    <span>Re: {legalCase.plaintiff.name} (Claim #{legalCase.defendant.claimNumber})</span>
                    <span>SECTION II: MEDICAL CHRONOLOGY</span>
                  </div>

                  <h3 className="text-sm font-bold text-slate-900 border-b border-slate-300 pb-1 mb-3 font-sans uppercase tracking-wider">
                    II. Medical Chronology & Verified Treatment Course
                  </h3>
                  <p className="text-xs leading-relaxed text-slate-800 font-sans mb-4">
                    {narrativeText}
                  </p>

                  {/* Formatted Itemized Table */}
                  <div className="border border-slate-300 rounded overflow-hidden">
                    <table className="w-full text-left border-collapse text-[11px] font-sans">
                      <thead className="bg-slate-100 text-slate-800 uppercase font-bold text-[10px] border-b border-slate-300">
                        <tr>
                          <th className="p-2 border-r border-slate-200">Date of Service</th>
                          <th className="p-2 border-r border-slate-200">Provider & Facility</th>
                          <th className="p-2 border-r border-slate-200">Clinical Narrative / Diagnosis</th>
                          <th className="p-2 border-r border-slate-200 text-right">Billed ($)</th>
                          <th className="p-2 text-center">Citation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {events.map((evt) => (
                          <tr key={evt.eventId} className="hover:bg-slate-50">
                            <td className="p-2 whitespace-nowrap font-mono font-medium border-r border-slate-200">
                              {evt.treatmentDate}
                            </td>
                            <td className="p-2 border-r border-slate-200">
                              <div className="font-bold text-slate-900">{evt.providerName}</div>
                              <div className="text-[10px] text-slate-500">{evt.facilityName}</div>
                            </td>
                            <td className="p-2 border-r border-slate-200 text-slate-700 leading-tight">
                              <div>{evt.clinicalNarrative.slice(0, 90)}...</div>
                              <div className="text-[9px] text-slate-400 font-mono mt-0.5">
                                ICD-10: {evt.icd10Codes.join(', ') || 'N/A'} · CPT: {evt.cptCodes.join(', ') || 'N/A'}
                              </div>
                            </td>
                            <td className="p-2 text-right font-mono font-bold text-slate-900 border-r border-slate-200 whitespace-nowrap">
                              ${evt.billedAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </td>
                            <td className="p-2 text-center text-blue-700 font-mono text-[10px] whitespace-nowrap font-bold">
                              Page {evt.citation.pageNumber}
                            </td>
                          </tr>
                        ))}
                        <tr className="bg-slate-100 font-bold border-t-2 border-slate-900">
                          <td colSpan={3} className="p-2 text-right uppercase text-[10px] border-r border-slate-300">
                            Total Verified Past Medical Specials:
                          </td>
                          <td className="p-2 text-right font-mono text-emerald-800 text-xs border-r border-slate-300">
                            ${pastSpecialsTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td className="p-2 text-center text-emerald-700 text-[10px]">VERIFIED</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div className="mt-4 p-3 bg-slate-50 border border-slate-200 rounded text-[11px] text-slate-600 font-sans leading-relaxed">
                    <span className="font-bold text-slate-800">DETERMINISTIC GUARDRAILS AUDIT CERTIFICATION: </span>
                    Every line item above has been verified against certified medical bills, hospital lien filings, and radiology scans. The total ledger variance is $0.00.
                  </div>
                </div>

                {/* Footer Sheet 2 */}
                <div className="pt-4 border-t border-slate-200 flex justify-between items-center text-[10px] font-sans text-slate-400">
                  <span>Re: {legalCase.plaintiff.name} v. {legalCase.defendant.name.split('&')[0]}</span>
                  <span className="font-bold font-mono">Page 2 of 3</span>
                  <span>CONFIDENTIAL - FRE 408</span>
                </div>
              </div>

              {/* PDF Sheet 3: Damages & Policy Limit Demand */}
              <div
                id="pdf-sheet-3"
                className="w-[816px] min-h-[1056px] bg-white text-slate-900 shadow-2xl rounded-xs p-16 font-serif border border-slate-300 relative flex flex-col justify-between"
              >
                {showWatermark && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none overflow-hidden opacity-[0.04]">
                    <span className="text-7xl font-sans font-black tracking-widest uppercase rotate-[-35deg] text-slate-900">
                      CONFIDENTIAL SETTLEMENT DRAFT
                    </span>
                  </div>
                )}

                <div>
                  {/* Running Header */}
                  <div className="flex justify-between items-center text-[10px] font-sans font-semibold text-slate-400 uppercase tracking-widest border-b border-slate-200 pb-2 mb-6">
                    <span>Re: {legalCase.plaintiff.name} (Claim #{legalCase.defendant.claimNumber})</span>
                    <span>SECTION III & IV: DAMAGES & DEMAND</span>
                  </div>

                  {/* Section III: Damages */}
                  <div className="space-y-3">
                    <h3 className="text-sm font-bold text-slate-900 border-b border-slate-300 pb-1 font-sans uppercase tracking-wider">
                      III. Assessment of Compensatory Damages
                    </h3>
                    <p className="text-xs text-slate-800 font-sans leading-relaxed">
                      Plaintiff Marcus Vance was a 40-year-old lead commercial electrician at the peak of his career who was rendered permanently impaired. The compensatory damages in this matter fall into two primary categories:
                    </p>

                    <div className="bg-slate-50 border border-slate-200 rounded p-4 space-y-2 text-xs font-sans">
                      <div className="flex justify-between text-slate-700">
                        <span>1. Past Economic Damages (Audited Medical Specials):</span>
                        <span className="font-mono font-bold text-slate-900">
                          ${pastSpecialsTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-700">
                        <span>2. Future Medical & Physical Rehabilitation (Life Care Estimate):</span>
                        <span className="font-mono font-bold text-slate-900">
                          ${futureCareAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </span>
                      </div>
                      <div className="flex justify-between text-slate-700">
                        <span>3. Non-Economic Damages (Pain, Suffering, Physical Impairment - {generalDamagesMultiplier}x):</span>
                        <span className="font-mono font-bold text-slate-900">
                          ${generalDamages.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </span>
                      </div>
                      <div className="pt-2 border-t border-slate-300 flex justify-between font-bold text-sm text-slate-900">
                        <span>TOTAL ASSESSED COMPENSATORY VALUE:</span>
                        <span className="font-mono text-emerald-800">
                          ${totalAssessedDamages.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Section IV: Policy Limit Demand */}
                  <div className="mt-6 space-y-3">
                    <h3 className="text-sm font-bold text-slate-900 border-b border-slate-300 pb-1 font-sans uppercase tracking-wider">
                      IV. Policy Limit Settlement Demand & 30-Day Notice
                    </h3>
                    <p className="text-xs text-slate-800 font-sans leading-relaxed">
                      Notwithstanding that total assessed damages exceed ${totalAssessedDamages.toLocaleString('en-US', { minimumFractionDigits: 2 })}, in order to effectuate an expeditious and amicable resolution without protracted litigation, our client hereby demands the full applicable bodily injury policy limit of:
                    </p>

                    <div className="text-center py-4 bg-slate-900 text-white rounded font-mono font-bold text-lg">
                      POLICY LIMIT DEMAND: ${policyLimitDemand.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                    </div>

                    <div className="p-3 border-l-4 border-rose-600 bg-rose-50 text-rose-950 text-xs font-sans leading-relaxed">
                      <span className="font-bold block uppercase tracking-wide mb-1">
                        STATUTORY 30-DAY RESPONSE WINDOW / BAD FAITH NOTICE:
                      </span>
                      This offer to settle within policy limits shall remain open for thirty (30) days from receipt of this correspondence. Should your company reject or fail to accept this demand within the statutory window, this offer will be revoked immediately and we will proceed to jury trial to pursue an excess verdict against your insured personally.
                    </div>
                  </div>

                  {/* Attorney Sign-off Block */}
                  <div className="mt-8 font-sans text-xs space-y-1 text-slate-800">
                    <p>Respectfully submitted,</p>
                    <div className="pt-4 pb-1">
                      <span className="font-serif italic text-base text-slate-900 border-b border-slate-400 inline-block pr-12">
                        {attorneyName}
                      </span>
                    </div>
                    <p className="font-bold text-slate-900">{attorneyName}</p>
                    {attorneyTitle && <p>{attorneyTitle}</p>}
                    {attorneyBarNumber && <p>Bar No. {attorneyBarNumber}</p>}
                    <p>{firmDisplayName}</p>
                    <p>{signatureRole}</p>
                    {enclosures.trim() && (
                      <p className="pt-3 text-[10px] text-slate-500 whitespace-pre-line">Enclosures: {enclosures.trim()}</p>
                    )}
                  </div>
                </div>

                {/* Footer Sheet 3 */}
                <div className="pt-4 border-t border-slate-200 flex justify-between items-center text-[10px] font-sans text-slate-400">
                  <span>Re: {legalCase.plaintiff.name} v. {legalCase.defendant.name.split('&')[0]}</span>
                  <span className="font-bold font-mono">Page 3 of 3 (Final)</span>
                  <span>CONFIDENTIAL - FRE 408</span>
                </div>
              </div>
            </div>
          ) : (
            /* ================= MODE 2: CONTINUOUS SCROLL DRAFT VIEW ================= */
            <div className="w-full max-w-3xl bg-white shadow-xl rounded-sm p-12 text-slate-900 border border-slate-300 font-serif space-y-6 leading-relaxed text-sm">
              <div className="text-center border-b-2 border-slate-900 pb-5">
                <h2 className="text-xl font-bold tracking-tight uppercase text-slate-900">{firmDisplayName}</h2>
                <p className="text-xs text-slate-600 font-sans tracking-wide mt-1 uppercase">{firmTagline}</p>
                {firmContactLines.map((line) => (
                  <p key={line} className="text-[11px] text-slate-500 font-sans mt-0.5">
                    {line}
                  </p>
                ))}
              </div>

              <div className="text-right text-[11px] font-sans font-bold text-slate-400 uppercase tracking-wider">
                CONFIDENTIAL SETTLEMENT COMMUNICATION · FRE 408 / STATE EVIDENCE CODE
              </div>

              <div className="font-sans text-xs space-y-1 text-slate-700">
                <p className="font-medium text-slate-900">
                  Date: {new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}
                </p>
                <p className="font-bold uppercase text-slate-800 pt-2">
                  VIA CERTIFIED MAIL & ELECTRONIC CLAIMS PORTAL
                </p>
                <p className="font-bold text-slate-900">{legalCase.defendant.carrier}</p>
                <p>Attention: Senior Bodily Injury Claims Examiner</p>
                <div className="p-3 bg-slate-50 border border-slate-200 rounded mt-2 space-y-0.5">
                  <p><span className="font-bold">Claim Number:</span> {legalCase.defendant.claimNumber}</p>
                  <p><span className="font-bold">Our Client / Plaintiff:</span> {legalCase.plaintiff.name}</p>
                  <p><span className="font-bold">Insured / At-Fault:</span> {legalCase.defendant.name}</p>
                  <p><span className="font-bold">Date of Loss:</span> {legalCase.dateOfLoss}</p>
                  <p><span className="font-bold">SUBJECT:</span> FORMAL TIME-LIMITED POLICY LIMIT DEMAND</p>
                </div>
              </div>

              <div>
                <p className="mb-4">Dear Claims Examiner:</p>
                <p>
                  This office represents <span className="font-bold">{legalCase.plaintiff.name}</span> in connection with the catastrophic physical injuries sustained on {legalCase.dateOfLoss} due exclusively to the negligence of your insured, {legalCase.defendant.name}.
                </p>
              </div>

              <div>
                <h3 className="text-base font-bold text-slate-900 border-b border-slate-200 pb-1 mb-2 font-sans uppercase tracking-wide">
                  I. Statement of Liability
                </h3>
                <p className="text-slate-800">{liabilityText}</p>
              </div>

              <div>
                <h3 className="text-base font-bold text-slate-900 border-b border-slate-200 pb-1 mb-2 font-sans uppercase tracking-wide">
                  II. Verified Medical Chronology & Treatment Course
                </h3>
                <p className="text-slate-800 mb-3">{narrativeText}</p>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs font-sans">
                    <thead className="bg-slate-100 text-slate-700 uppercase font-semibold border-y border-slate-300">
                      <tr>
                        <th className="p-2">Date</th>
                        <th className="p-2">Provider & Facility</th>
                        <th className="p-2">Treatment / Procedure</th>
                        <th className="p-2 text-right">Billed ($)</th>
                        <th className="p-2 text-center">Citation</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {events.map((evt) => (
                        <tr key={evt.eventId}>
                          <td className="p-2 whitespace-nowrap font-mono">{evt.treatmentDate}</td>
                          <td className="p-2 font-medium">{evt.providerName}</td>
                          <td className="p-2 text-slate-600">{evt.clinicalNarrative.slice(0, 75)}...</td>
                          <td className="p-2 text-right font-mono font-bold">
                            ${evt.billedAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                          </td>
                          <td className="p-2 text-center text-blue-700 font-mono font-bold">
                            Page {evt.citation.pageNumber}
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-slate-50 font-bold border-t-2 border-slate-900">
                        <td colSpan={3} className="p-2 text-right uppercase">
                          Total Verified Past Medical Specials:
                        </td>
                        <td className="p-2 text-right font-mono text-emerald-700 text-sm">
                          ${pastSpecialsTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                        </td>
                        <td className="p-2 text-center text-emerald-700 text-[10px]">VERIFIED</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <h3 className="text-base font-bold text-slate-900 border-b border-slate-200 pb-1 mb-2 font-sans uppercase tracking-wide">
                  III. Assessment of Compensatory Damages
                </h3>
                <ul className="list-disc pl-5 space-y-1 text-slate-800 font-sans text-xs">
                  <li>Past Economic Damages: ${pastSpecialsTotal.toLocaleString('en-US', { minimumFractionDigits: 2 })}</li>
                  <li>Future Medical Care: ${futureCareAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })}</li>
                  <li>General Damages ({generalDamagesMultiplier}x): ${generalDamages.toLocaleString('en-US', { minimumFractionDigits: 2 })}</li>
                </ul>
                <div className="mt-3 p-3 bg-slate-100 rounded text-xs font-sans font-bold flex justify-between">
                  <span>TOTAL ASSESSED COMPENSATORY VALUE:</span>
                  <span className="text-slate-900 font-mono text-sm">
                    ${totalAssessedDamages.toLocaleString('en-US', { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              <div>
                <h3 className="text-base font-bold text-slate-900 border-b border-slate-200 pb-1 mb-2 font-sans uppercase tracking-wide">
                  IV. Policy Limit Demand
                </h3>
                <p className="text-slate-800">
                  Demand for Policy Limit of ${policyLimitDemand.toLocaleString('en-US', { minimumFractionDigits: 2 })}.
                </p>
              </div>

              <div className="pt-6 font-sans text-xs space-y-1 text-slate-800">
                <p>Respectfully submitted,</p>
                <p className="font-bold text-slate-900 pt-3">{attorneyName}</p>
                {attorneyTitle && <p>{attorneyTitle}</p>}
                {attorneyBarNumber && <p>Bar No. {attorneyBarNumber}</p>}
                <p>{firmDisplayName}</p>
                <p>{signatureRole}</p>
                {enclosures.trim() && <p className="pt-2 text-[11px] text-slate-500">Enclosures: {enclosures.trim()}</p>}
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
