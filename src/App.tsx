/**
 * JurisChronicle AI - Legal Medical Chronology & Demand Pipeline
 * Full-Stack Legal Tech Application
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { MedicalRecordEvent } from './utils/guardrails';
import { Header } from './components/Header';
import { Footer } from './components/Footer';
import { SplitScreenReviewer } from './components/SplitScreenReviewer';
import { GuardrailsInspector } from './components/GuardrailsInspector';
import { DemandLetterStudio } from './components/DemandLetterStudio';
import { IntakePipeline } from './components/IntakePipeline';
import { PurgeManager } from './components/PurgeManager';
import { AiProviderSettings } from './components/AiProviderSettings';
import { FirmProfileSettings } from './components/FirmProfileSettings';
import { getRemainingPurgeTime } from './utils/purgeWorker';
import { api, ApiCaseView, AuditPayload, CaseSummary, FirmProfile, LlmSettings, Me, toLegalCase } from './api/client';

type Tab = 'reviewer' | 'guardrails' | 'demand' | 'intake' | 'purge';

const POLL_INTERVAL_MS = 2000;
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [view, setView] = useState<ApiCaseView | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('intake') // users start at intake;
  const [error, setError] = useState<string | null>(null);
  const [piiRedactionActive, setPiiRedactionActive] = useState<boolean>(true);
  const [purgeCountdown, setPurgeCountdown] = useState<string | null>(null);
  const [llmSettings, setLlmSettings] = useState<LlmSettings | null>(null);
  const [isAiSettingsOpen, setIsAiSettingsOpen] = useState<boolean>(false);
  const [firmProfile, setFirmProfile] = useState<FirmProfile | null>(null);
  const [isFirmProfileOpen, setIsFirmProfileOpen] = useState<boolean>(false);

  const legalCase = useMemo(() => (view ? toLegalCase(view) : null), [view]);
  const events = legalCase?.events ?? [];
  // Server order is oldest first; the inspector displays newest first
  const auditTrail = useMemo(() => (view ? [...view.auditTrail].reverse() : []), [view]);

  const report = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const refreshCases = useCallback(async () => {
    const list = await api.listCases();
    setCases(list);
    return list;
  }, []);

  // Initial load: identity and case list
  useEffect(() => {
    (async () => {
      try {
        const [identity, list, llm, firm] = await Promise.all([
          api.me(),
          refreshCases(),
          api.llmSettings(),
          api.firmProfile(),
        ]);
        setMe(identity);
        setLlmSettings(llm);
        setFirmProfile(firm);
        if (list.length > 0) setActiveCaseId(list[0].id);
      } catch (err) {
        report(err);
      }
    })();
  }, [refreshCases]);

  // Load the selected case
  useEffect(() => {
    if (!activeCaseId) {
      setView(null);
      return;
    }
    let cancelled = false;
    api
      .getCase(activeCaseId)
      .then((v) => !cancelled && setView(v))
      .catch((err) => !cancelled && report(err));
    return () => {
      cancelled = true;
    };
  }, [activeCaseId]);

  // Poll while documents are still being processed
  const isProcessing = !!view?.documents.some((d) => d.status === 'QUEUED' || d.status === 'PROCESSING');
  useEffect(() => {
    if (!isProcessing || !activeCaseId) return;
    const timer = setInterval(async () => {
      try {
        const v = await api.getCase(activeCaseId);
        setView(v);
        if (!v.documents.some((d) => d.status === 'QUEUED' || d.status === 'PROCESSING')) refreshCases();
      } catch (err) {
        report(err);
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [isProcessing, activeCaseId, refreshCases]);

  // Live countdown to the case's retention expiry
  useEffect(() => {
    if (!view) {
      setPurgeCountdown(null);
      return;
    }
    const update = () => setPurgeCountdown(getRemainingPurgeTime(view.createdAt).formattedCountdown);
    update();
    const interval = setInterval(update, 10000);
    return () => clearInterval(interval);
  }, [view]);

  const reloadActiveCase = useCallback(async () => {
    if (!activeCaseId) return;
    try {
      setView(await api.getCase(activeCaseId));
      await refreshCases();
    } catch (err) {
      report(err);
    }
  }, [activeCaseId, refreshCases]);

  // Every change goes to the server, which records the audit entry and returns the updated case
  const commit = async (body: { events?: MedicalRecordEvent[]; claimedSpecialsTotal?: number; audit: AuditPayload }) => {
    if (!activeCaseId) return;
    try {
      setView(await api.updateCase(activeCaseId, body));
      setError(null);
      refreshCases();
    } catch (err) {
      report(err);
    }
  };

  const handleUpdateEvent = (updated: MedicalRecordEvent) => {
    const previous = events.find((e) => e.eventId === updated.eventId);
    if (!previous) return;

    let fieldName = 'EncounterRecord';
    let previousValue = '';
    let newValue = '';
    let summary = `Amended medical record ${updated.eventId} (${updated.providerName}).`;

    if (previous.billedAmount !== updated.billedAmount) {
      fieldName = 'billedAmount';
      previousValue = usd(previous.billedAmount);
      newValue = usd(updated.billedAmount);
      summary = `Updated billed specials for ${updated.providerName} from ${previousValue} to ${newValue}.`;
    } else if (previous.treatmentDate !== updated.treatmentDate) {
      fieldName = 'treatmentDate';
      previousValue = previous.treatmentDate;
      newValue = updated.treatmentDate;
      summary = `Corrected service date for ${updated.providerName} from ${previousValue} to ${newValue}.`;
    } else if (previous.providerName !== updated.providerName) {
      fieldName = 'providerName';
      previousValue = previous.providerName;
      newValue = updated.providerName;
      summary = `Reassigned provider attribution from "${previousValue}" to "${newValue}".`;
    }

    commit({
      events: events.map((e) => (e.eventId === updated.eventId ? updated : e)),
      audit: {
        actionType: 'MANUAL_EDIT',
        targetEntityId: updated.eventId,
        targetDescription: `${updated.providerName} (${updated.treatmentDate})`,
        summary,
        details: { fieldName, previousValue, newValue, legalRationale: 'Manual evidentiary clarification by reviewer.' },
      },
    });
  };

  const handleAddEvent = (newEvent: MedicalRecordEvent) => {
    commit({
      events: [...events, newEvent],
      audit: {
        actionType: 'MANUAL_ADDITION',
        targetEntityId: newEvent.eventId,
        targetDescription: `${newEvent.providerName} (${newEvent.treatmentDate})`,
        summary: `Manually added encounter: ${newEvent.category} at ${newEvent.providerName} (${usd(newEvent.billedAmount)}).`,
        details: {
          fieldName: 'NewEncounter',
          previousValue: 'None',
          newValue: `${newEvent.treatmentDate} - ${usd(newEvent.billedAmount)}`,
        },
      },
    });
  };

  const handleDeleteEvent = (eventId: string) => {
    const target = events.find((e) => e.eventId === eventId);
    commit({
      events: events.filter((e) => e.eventId !== eventId),
      audit: {
        actionType: 'MANUAL_DELETION',
        targetEntityId: eventId,
        targetDescription: target ? `${target.providerName} (${target.treatmentDate})` : eventId,
        summary: `Deleted encounter ${eventId} from the chronology (${usd(target?.billedAmount ?? 0)}).`,
        details: { fieldName: 'EncounterStatus', previousValue: 'Active in Chronology', newValue: 'Deleted' },
      },
    });
  };

  const handleAutoSortEvents = () => {
    commit({
      events: [...events].sort((a, b) => (a.treatmentDate < b.treatmentDate ? -1 : a.treatmentDate > b.treatmentDate ? 1 : 0)),
      audit: {
        actionType: 'CHRONOLOGY_AUTO_SORT',
        targetEntityId: 'TIMELINE_SEQUENCE',
        targetDescription: 'Chronological ordering',
        summary: 'Re-ordered all medical encounters into chronological sequence.',
        details: { fieldName: 'DateMonotonicity', previousValue: 'Out of order', newValue: 'Chronological' },
      },
    });
  };

  const handleReconcileLedger = (newTotal: number) => {
    const prevTotal = legalCase?.claimedSpecialsTotal ?? 0;
    commit({
      claimedSpecialsTotal: newTotal,
      audit: {
        actionType: 'LEDGER_RECONCILIATION',
        targetEntityId: 'CLAIMED_SPECIALS_LEDGER',
        targetDescription: 'Claimed specials total',
        summary: `Reconciled claimed specials total from ${usd(prevTotal)} to the verified sum ${usd(newTotal)}.`,
        details: { fieldName: 'claimedSpecialsTotal', previousValue: prevTotal, newValue: newTotal },
      },
    });
  };

  const handleResolveDuplicateFinding = (eventIds: string[]) => {
    if (eventIds.length < 2) return;
    const duplicateId = eventIds[eventIds.length - 1];
    const removed = events.find((e) => e.eventId === duplicateId);
    const remaining = events.filter((e) => e.eventId !== duplicateId);
    const newSum = Math.round(remaining.reduce((sum, e) => sum + (e.billedAmount || 0), 0) * 100) / 100;
    commit({
      events: remaining,
      claimedSpecialsTotal: newSum,
      audit: {
        actionType: 'DUPLICATE_CONSOLIDATION',
        targetEntityId: duplicateId,
        targetDescription: removed ? `${removed.providerName} - CPT ${removed.cptCodes.join(', ')}` : duplicateId,
        summary: `Consolidated duplicate submission ${duplicateId} (${usd(removed?.billedAmount ?? 0)}) and re-balanced the ledger.`,
        details: { fieldName: 'DuplicateBillingResolution', previousValue: 'Duplicate flagged', newValue: 'Consolidated' },
      },
    });
  };

  const handleAddAuditNote = async (payload: AuditPayload) => {
    if (!activeCaseId) return;
    try {
      await api.addAudit(activeCaseId, payload);
      await reloadActiveCase();
    } catch (err) {
      report(err);
    }
  };

  const handleCasesChanged = async () => {
    try {
      const list = await refreshCases();
      if (activeCaseId && !list.some((c) => c.id === activeCaseId)) {
        setActiveCaseId(list[0]?.id ?? null);
      } else {
        await reloadActiveCase();
      }
    } catch (err) {
      report(err);
    }
  };

  const noCasePlaceholder = (
    <div className="flex-1 flex items-center justify-center text-sm text-slate-500 p-10">
      <div className="text-center space-y-3">
        <p>{activeCaseId ? 'Loading case…' : 'No case selected. Create one by uploading medical records.'}</p>
        {!activeCaseId && (
          <button
            onClick={() => setActiveTab('intake')}
            className="bg-slate-900 text-white px-4 py-2 rounded text-xs font-semibold cursor-pointer"
          >
            Go to Intake
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-slate-100 text-slate-900 font-sans antialiased selection:bg-blue-100 selection:text-blue-900">
      <Header
        cases={cases}
        activeCaseId={activeCaseId}
        onSelectCase={(id) => setActiveCaseId(id || null)}
        me={me}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        piiRedactionActive={piiRedactionActive}
        onTogglePiiRedaction={() => setPiiRedactionActive((prev) => !prev)}
        aiProviderLabel={
          llmSettings
            ? llmSettings.source === 'tenant'
              ? `${llmSettings.provider} (your key)`
              : `${llmSettings.serverDefault.provider ?? 'none'} (server)`
            : null
        }
        onOpenAiSettings={() => setIsAiSettingsOpen(true)}
      />

      {isAiSettingsOpen && (
        <AiProviderSettings onClose={() => setIsAiSettingsOpen(false)} onChanged={setLlmSettings} />
      )}

      {isFirmProfileOpen && (
        <FirmProfileSettings onClose={() => setIsFirmProfileOpen(false)} onSaved={setFirmProfile} />
      )}

      {error && (
        <div className="bg-rose-50 border-b border-rose-200 text-rose-800 text-xs px-4 py-2 flex items-center justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {activeTab === 'reviewer' &&
          (legalCase ? (
            <SplitScreenReviewer
              key={legalCase.id}
              legalCase={legalCase}
              events={events}
              onUpdateEvent={handleUpdateEvent}
              onAddEvent={handleAddEvent}
              onDeleteEvent={handleDeleteEvent}
              onOpenDemandLetter={() => setActiveTab('demand')}
              piiRedactionActive={piiRedactionActive}
            />
          ) : (
            noCasePlaceholder
          ))}

        {activeTab === 'guardrails' &&
          (legalCase ? (
            <GuardrailsInspector
              key={legalCase.id}
              events={events}
              claimedSpecialsTotal={legalCase.claimedSpecialsTotal}
              dateOfLoss={legalCase.dateOfLoss}
              onAutoSortEvents={handleAutoSortEvents}
              onReconcileLedger={handleReconcileLedger}
              onResolveDuplicateFinding={handleResolveDuplicateFinding}
              auditTrail={auditTrail}
              onAddAuditEntry={handleAddAuditNote}
            />
          ) : (
            noCasePlaceholder
          ))}

        {activeTab === 'demand' &&
          (legalCase ? (
            <DemandLetterStudio
              key={legalCase.id}
              legalCase={legalCase}
              events={events}
              attorneyName={me?.actor}
              firmProfile={firmProfile}
              onEditFirmProfile={() => setIsFirmProfileOpen(true)}
            />
          ) : (
            noCasePlaceholder
          ))}

        {activeTab === 'intake' && (
          <IntakePipeline
            key={legalCase?.id ?? 'new'}
            activeCase={legalCase}
            documents={view?.documents ?? []}
            onCaseCreated={async (caseId) => {
              await refreshCases().catch(report);
              setActiveCaseId(caseId);
              if (caseId === activeCaseId) reloadActiveCase();
            }}
            onDocumentsUploaded={reloadActiveCase}
            onNavigateReviewer={() => setActiveTab('reviewer')}
          />
        )}

        {activeTab === 'purge' && <PurgeManager pipelineMode={me?.pipelineMode} onCasesChanged={handleCasesChanged} />}
      </main>

      <Footer
        purgeCountdown={purgeCountdown}
        onOpenPurgeManager={() => setActiveTab('purge')}
        firmName={firmProfile?.firmName || null}
        onOpenFirmProfile={() => setIsFirmProfileOpen(true)}
      />
    </div>
  );
}
