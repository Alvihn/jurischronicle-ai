import React from 'react';
import { ShieldCheck, Lock, Clock, Building2 } from 'lucide-react';

interface FooterProps {
  purgeCountdown: string | null;
  onOpenPurgeManager: () => void;
  firmName: string | null;
  onOpenFirmProfile: () => void;
}

export const Footer: React.FC<FooterProps> = ({ purgeCountdown, onOpenPurgeManager, firmName, onOpenFirmProfile }) => {
  return (
    <footer className="shrink-0 bg-slate-900 text-slate-300 border-t border-slate-800 px-4 py-1.5 text-[11px] flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-4 flex-wrap">
        <div className="flex items-center gap-1.5 text-emerald-400">
          <ShieldCheck className="w-3.5 h-3.5" />
          <span>7-day retention: uploads auto-shredded</span>
        </div>
        <span className="text-slate-600" aria-hidden="true">|</span>
        <div className="flex items-center gap-1.5">
          <Lock className="w-3.5 h-3.5 text-amber-400" />
          <span>Encrypted at rest (AES-256-GCM)</span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={onOpenFirmProfile}
          className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 px-2 py-0.5 rounded transition-colors cursor-pointer"
          title="Letterhead and signing attorneys for demand letters"
        >
          <Building2 className="w-3 h-3 text-blue-300" />
          <span>{firmName || 'Set up firm profile'}</span>
        </button>

        <button
          onClick={onOpenPurgeManager}
          className="flex items-center gap-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 px-2 py-0.5 rounded transition-colors cursor-pointer"
          title="Uploaded files and case data are shredded 7 days after the case is created"
        >
          <Clock className="w-3 h-3 text-cyan-400" />
          <span>Auto-purge in:</span>
          <span className="font-mono text-cyan-300 font-semibold">{purgeCountdown ?? 'no active case'}</span>
        </button>
      </div>
    </footer>
  );
};
