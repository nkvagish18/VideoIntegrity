import React, { useState } from 'react';
import {
  Skull,
  Trash2,
  PlusSquare,
  ArrowLeftRight,
  History,
  FileWarning,
  WifiOff,
  RotateCcw,
  AlertTriangle,
  ShieldAlert,
  Eye,
  ChevronDown,
  ChevronUp,
  FlaskConical,
} from 'lucide-react';

const INCIDENT_LABELS = {
  FRAME_HASH_MISMATCH: 'Frame Hash Mismatch',
  MISSING_FRAME_BYTES: 'Missing Frame Data',
  DELETED_RECORD: 'Missing Frame',
  INSERTED_FAKE_FRAME: 'Inserted Frame',
  REORDERED_RECORD: 'Reordered Frame',
  BROKEN_PREVIOUS_LINK: 'Broken Chain Link',
  CHAIN_HASH_MISMATCH: 'Chain Hash Mismatch',
  REPLAY_ATTACK_DETECTED: 'Replay Detected',
  STREAM_CUT_DETECTED: 'Stream Interrupted',
  STREAM_INTERRUPTED: 'Stream Interrupted',
  CHECKPOINT_SIGNATURE_INVALID: 'Invalid Checkpoint Signature',
  SMART_CHAIN_FORGERY: 'Checkpoint History Forgery',
};

const SEVEN_ATTACKS = [
  {
    id: 'erase_object',
    name: '1. Modify Frame Pixels',
    icon: Skull,
    desc: 'Alters pixels in an isolated test copy while leaving stored hashes unchanged.',
  },
  {
    id: 'delete_frames',
    name: '2. Remove a Frame',
    icon: Trash2,
    desc: 'Deletes a frame from the isolated sequence, breaking chain continuity.',
  },
  {
    id: 'insert_fake_frame',
    name: '3. Insert Fake Frame',
    icon: PlusSquare,
    desc: 'Injects an unauthorized frame into the isolated sequence.',
  },
  {
    id: 'swap_frames',
    name: '4. Reorder Frames',
    icon: ArrowLeftRight,
    desc: 'Swaps two frames out of chronological order in the isolated chain.',
  },
  {
    id: 'replay_old_footage',
    name: '5. Replay Old Footage',
    icon: History,
    desc: 'Injects frames carrying a stale session identity into the active stream.',
  },
  {
    id: 'smart_chain_forgery',
    name: '6. History Forgery',
    icon: FileWarning,
    desc: 'Alters a frame and recomputes downstream hashes; caught by Ed25519 checkpoint (≥15 frames).',
  },
  {
    id: 'cut_video_stream',
    name: '7. Stream Interruption',
    icon: WifiOff,
    desc: 'Simulates an abrupt unexpected stream interruption without a clean stop.',
  },
];

export function IncidentForensicsView({
  streamState,
  tamperAlert,
  incidents,
  onSimulateTamper,
  onResetDemonstration,
  onInspectFrame,
  isLoading,
}) {
  const [filterType, setFilterType] = useState('ALL');
  const [showTestLab, setShowTestLab] = useState(false);
  const [selectedAttack, setSelectedAttack] = useState('erase_object');
  const [targetFrameId, setTargetFrameId] = useState('');
  const [swapFrameId, setSwapFrameId] = useState('');
  const [lastResult, setLastResult] = useState(null);

  const handleRunAttack = async () => {
    const res = await onSimulateTamper({
      tamper_type: selectedAttack,
      target_frame_id: targetFrameId ? Number(targetFrameId) : null,
      swap_with_frame_id: swapFrameId ? Number(swapFrameId) : null,
      details: {},
    });
    setLastResult(res);
  };

  const handleReset = async () => {
    await onResetDemonstration(false);
    setLastResult(null);
  };

  const incidentTypes = ['ALL', ...Array.from(new Set((incidents || []).map((i) => i.incident_type)))];
  const filteredIncidents = (incidents || []).filter(
    (inc) => filterType === 'ALL' || inc.incident_type === filterType
  );

  return (
    <div className="space-y-6">
      {/* Active Tamper / Stream Cut Alert Banner */}
      {(tamperAlert || streamState.tamper_active) && (
        <div className="p-4 fs-alert-danger font-mono text-xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 animate-pulse" />
            <div>
              <div className="font-bold">
                Active Security Incident Detected
                {tamperAlert?.affected_frame_ids?.[0]
                  ? ` — Frame #${tamperAlert.affected_frame_ids[0]}`
                  : ''}
              </div>
              <div className="opacity-90 mt-0.5">
                {tamperAlert?.summary || 'An isolated test or verification detected tampering.'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {tamperAlert?.affected_frame_ids?.[0] && onInspectFrame && (
              <button
                onClick={() => onInspectFrame(tamperAlert.affected_frame_ids[0])}
                className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center gap-1.5"
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Inspect Frame</span>
              </button>
            )}
            {streamState.tamper_active && (
              <button
                onClick={handleReset}
                disabled={isLoading}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restore Original View</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Primary Section: Real Automatically Generated Security Incidents */}
      <div className="fs-card overflow-hidden">
        <div className="px-5 py-4 border-b fs-divider flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display font-bold text-base flex items-center gap-2">
              <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400" />
              <span>Security Incidents ({filteredIncidents.length})</span>
            </h2>
            <p className="text-xs font-mono fs-text-muted mt-0.5">
              Automatically logged whenever verification detects hash mismatches, missing/inserted/reordered frames, replay, invalid checkpoints, or unexpected stream interruptions.
            </p>
          </div>
          <select
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            className="px-3 py-1.5 fs-input font-mono text-xs"
          >
            {incidentTypes.map((t) => (
              <option key={t} value={t}>
                {t === 'ALL' ? 'All Incident Types' : INCIDENT_LABELS[t] || t}
              </option>
            ))}
          </select>
        </div>

        {filteredIncidents.length === 0 ? (
          <div className="p-12 text-center font-mono text-xs fs-text-muted">
            No security incidents recorded. Your sealed video stream and baselines are currently clean.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead className="fs-page-alt text-[10px] uppercase fs-text-subtle border-b fs-divider">
                <tr>
                  <th className="py-3 px-4">Severity</th>
                  <th className="py-3 px-4">Incident Type</th>
                  <th className="py-3 px-4">Affected Frame</th>
                  <th className="py-3 px-4">Timestamp (UTC)</th>
                  <th className="py-3 px-4">Explanation</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y fs-divider">
                {filteredIncidents.map((inc) => (
                  <tr
                    key={inc.incident_id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3 px-4">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          inc.severity === 'CRITICAL'
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40'
                            : 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/40'
                        }`}
                      >
                        {inc.severity}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-bold">
                      {INCIDENT_LABELS[inc.incident_type] || inc.incident_type}
                    </td>
                    <td className="py-3 px-4 font-semibold">
                      {inc.frame_id ? `Frame #${inc.frame_id}` : 'Stream / Chain'}
                    </td>
                    <td className="py-3 px-4 fs-text-muted text-[11px] whitespace-nowrap">
                      {inc.timestamp?.replace('T', ' ').replace('Z', '')}
                    </td>
                    <td className="py-3 px-4 fs-text-muted max-w-md">{inc.description}</td>
                    <td className="py-3 px-4">
                      <span className="px-2 py-0.5 rounded bg-rose-500/12 text-rose-700 dark:text-rose-300 text-[10px] font-bold">
                        {inc.verification_result}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      {inc.frame_id && onInspectFrame ? (
                        <button
                          onClick={() => onInspectFrame(inc.frame_id)}
                          className="px-2.5 py-1 rounded-lg fs-surface-2 hover:border-sky-500/50 text-[11px] font-semibold text-sky-700 dark:text-cyan-300 inline-flex items-center gap-1"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Inspect Frame</span>
                        </button>
                      ) : (
                        <span className="fs-text-subtle">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Collapsible Controlled Tamper Simulation Lab (Isolated Copy Testing) */}
      <div className="fs-card p-5 space-y-4">
        <button
          type="button"
          onClick={() => setShowTestLab(!showTestLab)}
          className="w-full flex items-center justify-between text-left"
        >
          <div className="flex items-center gap-2.5">
            <FlaskConical className="w-5 h-5 text-sky-600 dark:text-cyan-400" />
            <div>
              <div className="font-display font-bold text-sm">
                Controlled Tamper Testing Lab (Isolated Copy Simulation)
              </div>
              <div className="text-xs font-mono fs-text-muted">
                Test how FrameSeal detects all 7 attack types on an isolated copy without ever corrupting the original vault.
              </div>
            </div>
          </div>
          <span className="px-3 py-1 rounded-lg fs-surface-2 font-mono text-xs font-semibold inline-flex items-center gap-1">
            <span>{showTestLab ? 'Hide Lab' : 'Open Lab'}</span>
            {showTestLab ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </button>

        {showTestLab && (
          <div className="space-y-4 pt-3 border-t fs-divider">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-mono fs-text-muted">
                Select a scenario below to run on isolated copy tables (<code>sim_*</code>):
              </span>
              <button
                onClick={handleReset}
                disabled={isLoading}
                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-mono font-bold text-xs flex items-center gap-2 disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset Simulation (Restore Original View)</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {SEVEN_ATTACKS.map((atk) => {
                const Icon = atk.icon;
                const active = selectedAttack === atk.id;
                return (
                  <button
                    key={atk.id}
                    onClick={() => setSelectedAttack(atk.id)}
                    className={`text-left p-3.5 rounded-xl border font-mono text-xs transition-all space-y-1 ${
                      active
                        ? 'bg-rose-500/12 border-rose-500 ring-1 ring-rose-500/40'
                        : 'fs-surface-2 hover:border-sky-500/40'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          active ? 'text-rose-600 dark:text-rose-400' : 'fs-text-muted'
                        }`}
                      />
                      <span>{atk.name}</span>
                    </div>
                    <p className="text-[11px] fs-text-muted leading-relaxed">{atk.desc}</p>
                  </button>
                );
              })}
            </div>

            <div className="p-3.5 fs-surface-2 flex flex-wrap items-end justify-between gap-4 font-mono text-xs">
              <div className="flex flex-wrap gap-3">
                <div>
                  <label className="text-[10px] fs-text-subtle block mb-1">Target Frame # (optional)</label>
                  <input
                    type="number"
                    min="1"
                    placeholder="Auto (middle)"
                    value={targetFrameId}
                    onChange={(e) => setTargetFrameId(e.target.value)}
                    className="w-36 px-3 py-1.5 fs-input"
                  />
                </div>
                {selectedAttack === 'swap_frames' && (
                  <div>
                    <label className="text-[10px] fs-text-subtle block mb-1">Swap With Frame #</label>
                    <input
                      type="number"
                      min="1"
                      placeholder="Adjacent"
                      value={swapFrameId}
                      onChange={(e) => setSwapFrameId(e.target.value)}
                      className="w-36 px-3 py-1.5 fs-input"
                    />
                  </div>
                )}
              </div>
              <button
                onClick={handleRunAttack}
                disabled={isLoading || (streamState.frames_captured || 0) === 0}
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center gap-2 disabled:opacity-40"
              >
                <Skull className="w-4 h-4" />
                <span>Run Isolated Test & Verify</span>
              </button>
            </div>

            {lastResult?.verification && (
              <div className="p-3.5 fs-alert-danger font-mono text-xs space-y-1.5">
                <div className="font-bold">
                  Verifier Detected Tampering — First Affected Frame: #
                  {lastResult.verification.first_compromised_frame_id ?? 'N/A'}
                </div>
                <div>{lastResult.message}</div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
