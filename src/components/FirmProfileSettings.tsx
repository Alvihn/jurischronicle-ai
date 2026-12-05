import React, { useEffect, useState } from 'react';
import { Building2, X, Plus, Trash2, Star } from 'lucide-react';
import { api, FirmAttorney, FirmProfile } from '../api/client';

interface FirmProfileSettingsProps {
  onClose: () => void;
  onSaved: (profile: FirmProfile) => void;
}

const inputClass =
  'w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-slate-900';

const newAttorney = (): FirmAttorney => ({
  id: `att-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
  name: '',
  title: '',
  barNumber: '',
  email: '',
});

export const FirmProfileSettings: React.FC<FirmProfileSettingsProps> = ({ onClose, onSaved }) => {
  const [profile, setProfile] = useState<FirmProfile | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.firmProfile().then(setProfile).catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  const update = (patch: Partial<FirmProfile>) => setProfile((p) => (p ? { ...p, ...patch } : p));
  const updateAttorney = (id: string, patch: Partial<FirmAttorney>) =>
    setProfile((p) => (p ? { ...p, attorneys: p.attorneys.map((a) => (a.id === id ? { ...a, ...patch } : a)) } : p));
  const removeAttorney = (id: string) =>
    setProfile((p) => {
      if (!p) return p;
      const attorneys = p.attorneys.filter((a) => a.id !== id);
      const defaultAttorneyId = p.defaultAttorneyId === id ? attorneys[0]?.id ?? null : p.defaultAttorneyId;
      return { ...p, attorneys, defaultAttorneyId };
    });

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    const attorneys = profile.attorneys.filter((a) => a.name.trim());
    setBusy(true);
    setError(null);
    try {
      const saved = await api.saveFirmProfile({
        ...profile,
        attorneys,
        defaultAttorneyId: attorneys.some((a) => a.id === profile.defaultAttorneyId) ? profile.defaultAttorneyId : attorneys[0]?.id ?? null,
      });
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="bg-white rounded-lg shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200 shrink-0">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Building2 className="w-4 h-4 text-blue-600" /> Firm Profile
          </h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-900 cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>

        {!profile ? (
          <div className="p-6 text-xs text-slate-500">{error ?? 'Loading…'}</div>
        ) : (
          <form onSubmit={handleSave} className="flex-1 min-h-0 flex flex-col text-xs">
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              <p className="text-slate-500">
                Used for the letterhead and signature on every demand letter in this workspace. You can still override
                the firm name and signer on an individual letter.
              </p>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="space-y-1 md:col-span-2">
                  <span className="text-slate-600 font-medium">Firm name</span>
                  <input className={inputClass} value={profile.firmName} onChange={(e) => update({ firmName: e.target.value })} />
                </label>
                <label className="space-y-1 md:col-span-2">
                  <span className="text-slate-600 font-medium">Tagline under the firm name</span>
                  <input
                    className={inputClass}
                    value={profile.tagline}
                    placeholder="Attorneys at Law · Personal Injury"
                    onChange={(e) => update({ tagline: e.target.value })}
                  />
                </label>
                <label className="space-y-1 md:col-span-2">
                  <span className="text-slate-600 font-medium">Address</span>
                  <textarea
                    rows={2}
                    className={inputClass}
                    value={profile.address}
                    placeholder={'Street\nCity, State ZIP'}
                    onChange={(e) => update({ address: e.target.value })}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">Phone</span>
                  <input className={inputClass} value={profile.phone} onChange={(e) => update({ phone: e.target.value })} />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">Email</span>
                  <input type="email" className={inputClass} value={profile.email} onChange={(e) => update({ email: e.target.value })} />
                </label>
                <label className="space-y-1 md:col-span-2">
                  <span className="text-slate-600 font-medium">Website</span>
                  <input className={inputClass} value={profile.website} onChange={(e) => update({ website: e.target.value })} />
                </label>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900">Attorneys</span>
                  <button
                    type="button"
                    onClick={() =>
                      setProfile((p) => {
                        if (!p) return p;
                        const added = newAttorney();
                        return { ...p, attorneys: [...p.attorneys, added], defaultAttorneyId: p.defaultAttorneyId ?? added.id };
                      })
                    }
                    className="flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add attorney
                  </button>
                </div>

                {profile.attorneys.length === 0 ? (
                  <div className="text-slate-400 border border-dashed border-slate-300 rounded p-4 text-center">
                    No attorneys yet. Add the lawyers who sign demand letters.
                  </div>
                ) : (
                  profile.attorneys.map((att) => {
                    const isDefault = profile.defaultAttorneyId === att.id;
                    return (
                      <div
                        key={att.id}
                        className={`grid grid-cols-1 md:grid-cols-[1fr_1fr_1fr_auto] gap-2 p-3 rounded border ${
                          isDefault ? 'border-blue-300 bg-blue-50/40' : 'border-slate-200'
                        }`}
                      >
                        <input className={inputClass} placeholder="Full name *" value={att.name}
                          onChange={(e) => updateAttorney(att.id, { name: e.target.value })} />
                        <input className={inputClass} placeholder="Title (e.g. Partner)" value={att.title}
                          onChange={(e) => updateAttorney(att.id, { title: e.target.value })} />
                        <input className={inputClass} placeholder="Bar number" value={att.barNumber}
                          onChange={(e) => updateAttorney(att.id, { barNumber: e.target.value })} />
                        <div className="flex items-center gap-1 justify-end">
                          <button
                            type="button"
                            onClick={() => update({ defaultAttorneyId: att.id })}
                            title={isDefault ? 'Default signer' : 'Make default signer'}
                            aria-pressed={isDefault}
                            className={`p-1.5 rounded cursor-pointer ${isDefault ? 'text-amber-500' : 'text-slate-300 hover:text-amber-500'}`}
                          >
                            <Star className="w-4 h-4" fill={isDefault ? 'currentColor' : 'none'} />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeAttorney(att.id)}
                            title="Remove attorney"
                            className="p-1.5 rounded text-slate-400 hover:text-rose-600 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                        <input className={`${inputClass} md:col-span-3`} placeholder="Email (optional)" value={att.email}
                          onChange={(e) => updateAttorney(att.id, { email: e.target.value })} />
                      </div>
                    );
                  })
                )}
                {profile.attorneys.length > 0 && (
                  <p className="text-slate-500">
                    <Star className="w-3 h-3 inline text-amber-500" fill="currentColor" /> marks the default signer for new letters.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3">
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">Signature role</span>
                  <input
                    className={inputClass}
                    value={profile.signatureRole}
                    placeholder="Counsel for Plaintiff"
                    onChange={(e) => update({ signatureRole: e.target.value })}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-600 font-medium">Default enclosures</span>
                  <textarea
                    rows={2}
                    className={inputClass}
                    value={profile.defaultEnclosures}
                    placeholder="Medical records and itemized bills; police report"
                    onChange={(e) => update({ defaultEnclosures: e.target.value })}
                  />
                </label>
              </div>

              {profile.updatedBy && (
                <p className="text-slate-400">
                  Last saved by {profile.updatedBy} on {profile.updatedAt?.slice(0, 16).replace('T', ' ')} UTC
                </p>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-slate-200 shrink-0">
              <span className="text-rose-700">{error}</span>
              <div className="flex items-center gap-2">
                <button type="button" onClick={onClose} className="px-3 py-2 rounded text-slate-600 hover:bg-slate-100 cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-white px-4 py-2 rounded font-semibold cursor-pointer"
                >
                  {busy ? 'Saving…' : 'Save Profile'}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
