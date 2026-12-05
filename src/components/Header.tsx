import React from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  FileText,
  Scale,
  Cpu,
  Layers,
  Sparkles,
  ChevronDown,
  Trash2,
  KeyRound,
} from 'lucide-react';
import { CaseSummary, Me } from '../api/client';

interface HeaderProps {
  cases: CaseSummary[];
  activeCaseId: string | null;
  onSelectCase: (caseId: string) => void;
  me: Me | null;
  activeTab: 'reviewer' | 'guardrails' | 'demand' | 'intake' | 'purge';
  setActiveTab: (tab: 'reviewer' | 'guardrails' | 'demand' | 'intake' | 'purge') => void;
  piiRedactionActive: boolean;
  onTogglePiiRedaction: () => void;
  aiProviderLabel: string | null;
  onOpenAiSettings: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  cases,
  activeCaseId,
  onSelectCase,
  me,
  activeTab,
  setActiveTab,
  piiRedactionActive,
  onTogglePiiRedaction,
  aiProviderLabel,
  onOpenAiSettings,
}) => {
  return (
    <header className="border-b border-slate-200 bg-white shrink-0 z-40">
      {/* Workspace banner: tenant, AI provider and PII masking. Retention details live in the footer. */}
      <div className="bg-slate-900 text-slate-200 px-4 py-1.5 text-xs flex flex-wrap items-center justify-between gap-2 border-b border-slate-800">
        <div className="flex items-center gap-1.5 text-slate-300">
          <span className="font-mono text-slate-400">Tenant:</span>
          <span className="bg-slate-800 px-2 py-0.5 rounded text-amber-300 font-mono text-[11px]">
            {me ? me.tenantId : 'connecting…'}
          </span>
          {me && <span className="text-slate-400">as {me.actor}</span>}
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={onOpenAiSettings}
            className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer"
            title="Choose the AI provider and use your own API key"
          >
            <KeyRound className="w-3 h-3 text-amber-400" />
            <span>AI: {aiProviderLabel ?? '…'}</span>
          </button>

          <button
            onClick={onTogglePiiRedaction}
            className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer font-medium ${
              piiRedactionActive
                ? 'bg-emerald-950 text-emerald-300 border border-emerald-700'
                : 'bg-amber-950 text-amber-300 border border-amber-700'
            }`}
            title="Highlights redaction placeholders in the reviewer. Text is redacted on the server before extraction either way."
          >
            <AlertTriangle className="w-3 h-3" />
            <span>PII Masking View: {piiRedactionActive ? 'ON' : 'OFF'}</span>
          </button>
        </div>
      </div>

      {/* Main Bar */}
      <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-4">
        {/* Brand */}
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center shadow-sm">
            <Scale className="w-5 h-5 text-amber-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-bold text-slate-900 text-lg tracking-tight font-serif">
                LexChron
              </h1>
              <span className="text-[11px] font-mono uppercase tracking-wider text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                v2.4
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Deterministic Medical Chronology & Legal Demand Pipeline
            </p>
          </div>
        </div>

        {/* Case Switcher */}
        <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 p-1 rounded-lg">
          <label htmlFor="case-selector" className="text-xs font-medium text-slate-600 px-2">
            Active Matter:
          </label>
          <div className="relative">
            <select
              id="case-selector"
              aria-label="Active Legal Matter"
              value={activeCaseId ?? ''}
              onChange={(e) => onSelectCase(e.target.value)}
              className="text-xs font-semibold text-slate-900 bg-white border border-slate-300 rounded px-2.5 py-1.5 pr-7 focus:outline-none focus:ring-1 focus:ring-slate-900 cursor-pointer"
            >
              {cases.length === 0 && <option value="">No cases yet</option>}
              {cases.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.caseCaption} ({c.eventCount} events{c.processingCount ? `, ${c.processingCount} processing` : ''})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Primary Navigation Tabs */}
        <nav aria-label="Main Navigation" className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg text-xs font-medium">
          <button
            onClick={() => setActiveTab('intake')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-all ${
              activeTab === 'intake'
                ? 'bg-white text-slate-900 shadow-sm font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-600" />
            <span>OCR Intake Pipeline</span>
          </button>
          <button
            onClick={() => setActiveTab('reviewer')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-all ${
              activeTab === 'reviewer'
                ? 'bg-white text-slate-900 shadow-sm font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Layers className="w-3.5 h-3.5 text-blue-600" />
            <span>Split-Screen Reviewer</span>
          </button>

          <button
            onClick={() => setActiveTab('guardrails')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-all ${
              activeTab === 'guardrails'
                ? 'bg-white text-slate-900 shadow-sm font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            <span>Deterministic Guardrails</span>
          </button>

          <button
            onClick={() => setActiveTab('demand')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-all ${
              activeTab === 'demand'
                ? 'bg-white text-slate-900 shadow-sm font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FileText className="w-3.5 h-3.5 text-indigo-600" />
            <span>Demand Letter Studio</span>
          </button>


          <button
            onClick={() => setActiveTab('purge')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-all ${
              activeTab === 'purge'
                ? 'bg-white text-slate-900 shadow-sm font-semibold'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5 text-rose-600" />
            <span>7-Day Purge & Shred</span>
          </button>
        </nav>
      </div>
    </header>
  );
};
