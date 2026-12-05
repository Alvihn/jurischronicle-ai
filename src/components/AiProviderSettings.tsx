import React, { useEffect, useState } from 'react';
import { KeyRound, X, AlertTriangle, ShieldCheck } from 'lucide-react';
import { api, LlmSettings } from '../api/client';

interface AiProviderSettingsProps {
  onClose: () => void;
  onChanged?: (settings: LlmSettings) => void;
}

const PROVIDER_LABELS: Record<string, string> = {
  anthropic: 'Anthropic Claude',
  gemini: 'Google Gemini',
  openai: 'OpenAI / OpenAI-compatible',
  none: 'None (rule-based extraction, no AI)',
};

const inputClass =
  'w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-slate-900';

export const AiProviderSettings: React.FC<AiProviderSettingsProps> = ({ onClose, onChanged }) => {
  const [settings, setSettings] = useState<LlmSettings | null>(null);
  const [provider, setProvider] = useState<string>('anthropic');
  const [apiKey, setApiKey] = useState<string>('');
  const [model, setModel] = useState<string>('');
  const [baseUrl, setBaseUrl] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<boolean>(false);

  const apply = (s: LlmSettings) => {
    setSettings(s);
    setProvider(s.provider ?? 'anthropic');
    setModel(s.source === 'tenant' ? s.model ?? '' : '');
    setBaseUrl(s.baseUrl ?? '');
    setApiKey('');
  };

  useEffect(() => {
    api.llmSettings().then(apply).catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  // A stored key is only kept when the provider stays the same
  const keepsStoredKey = settings?.source === 'tenant' && settings.hasKey && settings.provider === provider;

  const run = async (action: () => Promise<LlmSettings>) => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const result = await action();
      apply(result);
      setSaved(true);
      onChanged?.(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    run(() =>
      api.saveLlmSettings({
        provider,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        model: model.trim(),
        baseUrl: provider === 'openai' ? baseUrl.trim() : '',
      })
    );
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="bg-white rounded-lg shadow-xl w-full max-w-lg">
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-amber-600" /> AI Provider & API Key
          </h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-900 cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        {!settings ? (
          <div className="p-6 text-xs text-slate-500">{error ?? 'Loading…'}</div>
        ) : (
          <form onSubmit={handleSave} className="p-5 space-y-4 text-xs">
            <div className="bg-slate-50 border border-slate-200 rounded p-3 space-y-1">
              <div>
                <span className="font-semibold text-slate-700">Currently in use: </span>
                {settings.source === 'tenant' ? (
                  <span>
                    your own {PROVIDER_LABELS[settings.provider ?? ''] ?? settings.provider} key
                    {settings.keyHint ? ` (${settings.keyHint})` : ''}
                    {settings.model ? `, model ${settings.model}` : ''}
                  </span>
                ) : (
                  <span>
                    server default ({settings.serverDefault.provider ?? 'none'}
                    {settings.serverDefault.model ? `, ${settings.serverDefault.model}` : ''})
                  </span>
                )}
              </div>
              {settings.updatedBy && (
                <div className="text-slate-500">
                  Last changed by {settings.updatedBy} on {settings.updatedAt?.slice(0, 16).replace('T', ' ')} UTC
                </div>
              )}
              <div className="text-slate-500 flex items-start gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-px" />
                Keys are stored encrypted, apply to everyone in this workspace, and are never shown again after saving.
                Only redacted page text is sent to the provider.
              </div>
            </div>

            {!settings.byokEnabled ? (
              <div className="text-slate-600">The server administrator has disabled custom API keys.</div>
            ) : (
              <>
                <label className="block space-y-1">
                  <span className="text-slate-600 font-medium">Provider</span>
                  <select className={inputClass} value={provider} onChange={(e) => setProvider(e.target.value)}>
                    {settings.providers.map((p) => (
                      <option key={p} value={p}>
                        {PROVIDER_LABELS[p] ?? p}
                      </option>
                    ))}
                  </select>
                </label>

                {provider !== 'none' && (
                  <>
                    <label className="block space-y-1">
                      <span className="text-slate-600 font-medium">API key</span>
                      <input
                        type="password"
                        autoComplete="off"
                        className={inputClass}
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={keepsStoredKey ? `Leave blank to keep the saved key (${settings.keyHint})` : 'Paste your API key'}
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-slate-600 font-medium">Model (optional)</span>
                      <input
                        className={inputClass}
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        placeholder={settings.defaultModels[provider] ?? ''}
                      />
                    </label>
                    {provider === 'openai' && settings.customBaseUrlEnabled && (
                      <label className="block space-y-1">
                        <span className="text-slate-600 font-medium">Endpoint URL (optional, OpenAI-compatible)</span>
                        <input
                          className={inputClass}
                          value={baseUrl}
                          onChange={(e) => setBaseUrl(e.target.value)}
                          placeholder="https://api.example.com/v1"
                        />
                      </label>
                    )}
                  </>
                )}

                <div className="flex items-start gap-1.5 text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
                  <span>
                    Medical records are PHI. Use a provider account covered by a Business Associate Agreement, even
                    though text is redacted first.
                  </span>
                </div>
              </>
            )}

            {error && <div className="text-rose-700">{error}</div>}
            {saved && <div className="text-emerald-700">Saved. New uploads will use these settings.</div>}

            <div className="flex items-center justify-between pt-2 border-t border-slate-200">
              {settings.source === 'tenant' ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => window.confirm('Remove your key and use the server default?') && run(api.clearLlmSettings)}
                  className="text-rose-700 hover:underline cursor-pointer disabled:opacity-50"
                >
                  Remove my key (use server default)
                </button>
              ) : (
                <span />
              )}
              {settings.byokEnabled && (
                <button
                  type="submit"
                  disabled={busy || (provider !== 'none' && !apiKey.trim() && !keepsStoredKey && !(provider === 'openai' && baseUrl))}
                  className="bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white px-4 py-2 rounded font-semibold cursor-pointer"
                >
                  {busy ? 'Saving…' : 'Save'}
                </button>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
