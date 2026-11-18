import React from 'react';
import {
  Radio,
  Film,
  CheckCircle2,
  AlertOctagon,
  ShieldCheck,
  ShieldAlert,
  Key,
  Clock,
  Activity,
  ArrowRight,
  Upload,
  Video,
  FileSearch,
  HelpCircle,
} from 'lucide-react';
import { MetricsCharts } from '../MetricsCharts';
import { ActivityLogs } from '../ActivityLogs';

export function OverviewView({
  streamState,
  latestFrame,
  checkpoints,
  incidents,
  verificationReport,
  verificationHistory,
  performanceHistory,
  activityLogs,
  clearLogs,
  onNavigate,
  onOpenVerificationReport,
}) {
  const total = streamState.frames_captured || 0;
  const tampered = verificationReport
    ? verificationReport.compromised_records
    : streamState.compromised_records || 0;
  const verified = verificationReport
    ? verificationReport.valid_records
    : streamState.valid_records || 0;
  const latestIncident = incidents?.[0] || null;
  const latestCheckpoint = checkpoints?.[checkpoints.length - 1] || null;

  // Strictly the 6 high-clarity top KPIs
  const cards = [
    {
      label: 'Integrity Status',
      value: streamState.integrity_status,
      sub:
        streamState.integrity_status === 'INTACT'
          ? 'All sealed frames verified'
          : streamState.integrity_status === 'COMPROMISED'
          ? 'Tampering detected'
          : 'No sealed frames yet',
      icon: streamState.integrity_status === 'COMPROMISED' ? ShieldAlert : ShieldCheck,
      accent:
        streamState.integrity_status === 'INTACT'
          ? 'text-emerald-600 dark:text-emerald-400'
          : streamState.integrity_status === 'COMPROMISED'
          ? 'text-rose-600 dark:text-rose-400'
          : 'fs-text-muted',
    },
    {
      label: 'Total Frames',
      value: total.toLocaleString(),
      sub: 'Stored in immutable vault',
      icon: Film,
      accent: 'text-sky-600 dark:text-cyan-400',
    },
    {
      label: 'Verified Frames',
      value: verified.toLocaleString(),
      sub: total > 0 ? `${Math.round((verified / total) * 100)}% verified` : 'Ready to seal',
      icon: CheckCircle2,
      accent: 'text-emerald-600 dark:text-emerald-400',
    },
    {
      label: 'Tampered Frames',
      value: tampered.toLocaleString(),
      sub: tampered > 0 ? 'Inspect affected frames' : 'Zero violations',
      icon: AlertOctagon,
      accent: tampered > 0 ? 'text-rose-600 dark:text-rose-400' : 'fs-text-muted',
    },
    {
      label: 'Stream Status',
      value: streamState.status,
      sub: streamState.status === 'RUNNING'
        ? `${streamState.source || 'camera'} • ${(streamState.fps || 2.0).toFixed(1)} FPS`
        : streamState.status === 'CUT'
        ? 'Unexpected interruption'
        : 'Standby',
      icon: Radio,
      accent:
        streamState.status === 'RUNNING'
          ? 'text-sky-600 dark:text-cyan-400'
          : streamState.status === 'CUT' || streamState.status === 'ERROR'
          ? 'text-rose-600 dark:text-rose-400'
          : 'fs-text-muted',
    },
    {
      label: 'Signed Checkpoints',
      value: String(checkpoints.length),
      sub: latestCheckpoint
        ? `CP #${latestCheckpoint.checkpoint_number} (Frame #${latestCheckpoint.end_frame_id})`
        : `Auto-signs every ${streamState.checkpoint_interval || 15} frames`,
      icon: Key,
      accent: 'text-violet-600 dark:text-violet-400',
    },
  ];

  const verdictBadge = (verdict) => {
    if (verdict === 'INTEGRITY_VERIFIED') {
      return {
        label: 'INTEGRITY VERIFIED',
        cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
        Icon: ShieldCheck,
      };
    }
    if (verdict === 'TAMPERING_DETECTED') {
      return {
        label: 'TAMPERING DETECTED',
        cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40',
        Icon: ShieldAlert,
      };
    }
    return {
      label: 'AUTHENTICITY UNVERIFIED',
      cls: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/40',
      Icon: HelpCircle,
    };
  };

  return (
    <div className="space-y-6">
      {/* Prominent Primary Action Banner: Verify a Video */}
      <div className="fs-card p-5 flex flex-wrap items-center justify-between gap-4 border-sky-500/30 dark:border-cyan-500/30">
        <div>
          <h2 className="font-display font-bold text-lg">
            Verify Video Authenticity & Cryptographic Integrity
          </h2>
          <p className="text-xs font-mono fs-text-muted mt-0.5">
            Upload an MP4, MOV, or AVI file to verify it against a trusted FrameSeal reference or seal a new baseline.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => onNavigate('upload')}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-sky-600 to-teal-600 dark:from-cyan-500 dark:to-teal-400 hover:brightness-110 text-white dark:text-slate-950 font-mono font-bold text-xs inline-flex items-center gap-2 shadow-sm transition-all"
          >
            <Upload className="w-4 h-4" />
            <span>Verify a Video</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => onNavigate('live')}
            className="px-4 py-2.5 rounded-xl fs-surface-2 hover:border-sky-500/50 font-mono font-semibold text-xs inline-flex items-center gap-2 transition-colors"
          >
            <Video className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
            <span>Live Monitor</span>
          </button>
        </div>
      </div>

      {/* 6 Clean Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-4">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <div
              key={c.label}
              className="fs-card fs-card-hover rounded-2xl p-4 flex flex-col justify-between min-h-[112px]"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono fs-text-muted">
                <span className="uppercase tracking-wider font-semibold">{c.label}</span>
                <Icon className={`w-4 h-4 shrink-0 ${c.accent}`} />
              </div>
              <div className={`mt-2 text-2xl font-bold font-mono tracking-tight ${c.accent}`}>
                {c.value}
              </div>
              <div className="mt-1.5 text-[11px] font-mono fs-text-subtle truncate" title={c.sub}>
                {c.sub}
              </div>
            </div>
          );
        })}
      </div>

      {/* Recent Verifications Section */}
      <div className="fs-card overflow-hidden">
        <div className="px-5 py-3.5 border-b fs-divider flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-mono font-bold uppercase tracking-wider">
            <FileSearch className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
            <span>Recent Verifications ({(verificationHistory || []).length})</span>
          </div>
          <button
            onClick={() => onNavigate('upload')}
            className="text-xs font-mono text-sky-600 dark:text-cyan-400 hover:underline font-semibold"
          >
            New Video Verification →
          </button>
        </div>

        {!verificationHistory || verificationHistory.length === 0 ? (
          <div className="p-8 text-center font-mono text-xs fs-text-muted">
            No video verifications completed yet. Click <strong>Verify a Video</strong> above to run your first check.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead className="fs-page-alt text-[10px] uppercase fs-text-subtle border-b fs-divider">
                <tr>
                  <th className="py-3 px-4">Video Filename</th>
                  <th className="py-3 px-4">Verification Result</th>
                  <th className="py-3 px-4">Frames Analyzed</th>
                  <th className="py-3 px-4">Time Taken</th>
                  <th className="py-3 px-4">Date & Time (UTC)</th>
                  <th className="py-3 px-4 text-right">Report</th>
                </tr>
              </thead>
              <tbody className="divide-y fs-divider">
                {verificationHistory.slice(0, 8).map((item) => {
                  const badge = verdictBadge(item.verdict);
                  const BadgeIcon = badge.Icon;
                  return (
                    <tr
                      key={item.job_id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 font-semibold max-w-[220px] truncate" title={item.filename}>
                        {item.filename}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[10px] font-bold ${badge.cls}`}
                        >
                          <BadgeIcon className="w-3 h-3" />
                          <span>{badge.label}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        {item.verified_frames}/{item.total_frames}
                      </td>
                      <td className="py-3 px-4 fs-text-muted">
                        {(Number(item.duration_ms || 0) / 1000).toFixed(2)}s
                      </td>
                      <td className="py-3 px-4 fs-text-muted text-[11px]">
                        {item.created_at?.replace('T', ' ').replace('Z', '')}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          onClick={() => onOpenVerificationReport?.(item)}
                          className="px-3 py-1 rounded-lg fs-surface-2 hover:border-sky-500/50 text-[11px] font-semibold text-sky-700 dark:text-cyan-300"
                        >
                          Open Report
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Main Split: Latest Sealed Frame + Real-Time Ingestion Chart & Latest Incident */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-5 fs-card rounded-2xl overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b fs-divider flex items-center justify-between">
            <span className="text-xs font-mono font-bold uppercase tracking-wider">
              Latest Sealed Frame
            </span>
            <button
              onClick={() => onNavigate('explorer')}
              className="text-xs font-mono text-sky-600 dark:text-cyan-400 hover:underline flex items-center gap-1 font-semibold"
            >
              <span>Frame Explorer</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="p-5 flex-1 flex flex-col justify-between gap-4">
            <div className="aspect-video rounded-xl fs-surface-2 overflow-hidden flex items-center justify-center">
              {latestFrame?.image_base64 ? (
                <img
                  src={`data:image/jpeg;base64,${latestFrame.image_base64}`}
                  alt="Latest Sealed Frame"
                  className="w-full h-full object-contain bg-slate-950"
                />
              ) : (
                <div className="text-center p-6 font-mono text-xs fs-text-muted space-y-2">
                  <Activity className="w-8 h-8 mx-auto opacity-40" />
                  <div>No frames sealed yet.</div>
                </div>
              )}
            </div>

            {latestFrame && (
              <div className="grid grid-cols-2 gap-2.5 text-[11px] font-mono">
                <div className="p-2.5 rounded-xl fs-surface-2">
                  <div className="fs-text-subtle text-[10px]">FRAME / SOURCE</div>
                  <div className="font-bold mt-0.5">
                    #{latestFrame.frame_id} ({latestFrame.source_type || 'stream'})
                  </div>
                </div>
                <div className="p-2.5 rounded-xl fs-surface-2">
                  <div className="fs-text-subtle text-[10px]">SHA-256 FINGERPRINT</div>
                  <div className="font-bold text-sky-700 dark:text-cyan-300 mt-0.5 truncate">
                    {latestFrame.frame_hash?.slice(0, 16)}...
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-7 flex flex-col gap-6">
          <div className="flex-1 min-h-[260px]">
            <MetricsCharts performanceHistory={performanceHistory} />
          </div>

          <div className="fs-card rounded-2xl p-5">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-xs font-mono font-bold uppercase tracking-wider flex items-center gap-2">
                <Clock className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
                <span>Latest Security Incident</span>
              </span>
              <button
                onClick={() => onNavigate('incidents')}
                className="text-xs font-mono text-sky-600 dark:text-cyan-400 hover:underline font-semibold"
              >
                Incident Forensics →
              </button>
            </div>
            {latestIncident ? (
              <div className="fs-alert-danger p-3.5 text-xs font-mono space-y-1">
                <div className="flex items-center justify-between font-bold text-rose-700 dark:text-rose-300">
                  <span>
                    {latestIncident.incident_type} (Frame #{latestIncident.frame_id ?? 'N/A'})
                  </span>
                  <span>{latestIncident.severity}</span>
                </div>
                <p>{latestIncident.description}</p>
                <div className="text-[10px] opacity-75">{latestIncident.timestamp}</div>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl fs-surface-2 text-xs font-mono fs-text-muted">
                No security incidents recorded in the active session.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Real-Time Activity Logs */}
      <ActivityLogs activityLogs={activityLogs} onClearLogs={clearLogs} />
    </div>
  );
}
