import React, { useState, useCallback, useRef, useEffect } from 'react';
import { LandingPage } from './components/LandingPage';
import { WorkspaceShell } from './components/workspace/WorkspaceShell';
import { OverviewView } from './components/workspace/OverviewView';
import { LiveMonitorView } from './components/workspace/LiveMonitorView';
import { VideoAnalysisView } from './components/workspace/VideoAnalysisView';
import { FrameExplorerView } from './components/workspace/FrameExplorerView';
import { HashChainExplorer } from './components/HashChainExplorer';
import { CheckpointsView } from './components/workspace/CheckpointsView';
import { IncidentForensicsView } from './components/workspace/IncidentForensicsView';
import { ReportsView } from './components/workspace/ReportsView';
import { SettingsView } from './components/workspace/SettingsView';
import { ToastContainer } from './components/ToastContainer';
import { useVideoIntegrity } from './hooks/useVideoIntegrity';

export default function App() {
  const [view, setView] = useState('landing'); // 'landing' | 'workspace'
  const [activeTab, setActiveTab] = useState('overview');
  const [inspectFrameId, setInspectFrameId] = useState(null);
  const [selectedReportResult, setSelectedReportResult] = useState(null);
  const [toasts, setToasts] = useState([]);

  const state = useVideoIntegrity();

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((toast) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [{ id, ...toast }, ...prev].slice(0, 4));
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  // Notify when a new Ed25519 checkpoint is signed in real time
  const prevCheckpointCountRef = useRef(state.checkpoints?.length || 0);
  useEffect(() => {
    const count = state.checkpoints?.length || 0;
    if (count > prevCheckpointCountRef.current && view === 'workspace') {
      const latest = state.checkpoints[count - 1];
      pushToast({
        variant: 'info',
        title: `Signed Checkpoint #${latest?.checkpoint_number ?? count} Created`,
        message: `Automatically sealed frames #${latest?.start_frame_id}–#${latest?.end_frame_id}.`,
      });
    }
    prevCheckpointCountRef.current = count;
  }, [state.checkpoints, view, pushToast]);

  const handleLaunchDashboard = (tab = 'overview') => {
    setActiveTab(tab);
    setView('workspace');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleInspectFrame = (frameId) => {
    setInspectFrameId(frameId);
    setActiveTab('explorer');
  };

  const handleOpenVerificationReport = (historyItem) => {
    const details = historyItem?.details || historyItem;
    setSelectedReportResult(details);
    setActiveTab('upload');
  };

  const handleStartStream = async (opts) => {
    await state.startStream(opts);
    pushToast({
      variant: 'success',
      title: 'Live Monitoring Active',
      message: 'Capturing and sealing frames with SHA-256 + hash chaining.',
    });
  };

  const handleStopStream = async () => {
    await state.stopStream();
    pushToast({
      variant: 'info',
      title: 'Monitoring Stopped Cleanly',
      message: 'Live capture stopped normally. Sealed frames preserved in vault.',
    });
  };

  const handleVerifyChain = async () => {
    const res = await state.verifyChain();
    if (res) {
      pushToast({
        variant: res.is_valid ? 'success' : 'danger',
        title: res.is_valid ? 'Integrity Verified' : 'Tampering Detected',
        message: res.is_valid
          ? `All ${res.total_records} frames and checkpoints verified intact.`
          : `First affected frame: #${res.first_compromised_frame_id ?? 'N/A'} (${res.violations?.length || 0} issue(s)).`,
      });
    }
    return res;
  };

  const handleSimulateTamper = async (payload) => {
    const res = await state.simulateTamper(payload);
    if (res) {
      pushToast({
        variant: 'danger',
        title: 'Tampering Detected (Isolated Copy)',
        message: `Flagged Frame #${res.verification?.first_compromised_frame_id ?? 'N/A'}. Original vault untouched.`,
      });
    }
    return res;
  };

  const handleResetTamper = async (clearProduction = false) => {
    await state.resetTamper(clearProduction);
    pushToast({
      variant: 'success',
      title: clearProduction ? 'Session Vault Cleared' : 'Original View Restored',
      message: clearProduction
        ? 'Local database cleared for a fresh demonstration.'
        : 'Isolated test copy discarded. Original vault verified intact.',
    });
  };

  return (
    <>
      {view === 'landing' ? (
        <LandingPage
          onLaunchDashboard={handleLaunchDashboard}
          streamState={state.streamState}
          latestFrame={state.latestFrame}
          wsState={state.wsState}
          publicKeyInfo={state.publicKeyInfo}
        />
      ) : (
        <WorkspaceShell
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onBackToLanding={() => setView('landing')}
          streamState={state.streamState}
          wsState={state.wsState}
          errorMessage={state.errorMessage}
          clearError={state.clearError}
        >
          {activeTab === 'overview' && (
            <OverviewView
              streamState={state.streamState}
              latestFrame={state.latestFrame}
              checkpoints={state.checkpoints}
              incidents={state.incidents}
              verificationReport={state.verificationReport}
              verificationHistory={state.verificationHistory}
              performanceHistory={state.performanceHistory}
              activityLogs={state.activityLogs}
              clearLogs={state.clearLogs}
              onNavigate={setActiveTab}
              onOpenVerificationReport={handleOpenVerificationReport}
            />
          )}

          {activeTab === 'live' && (
            <LiveMonitorView
              streamState={state.streamState}
              latestFrame={state.latestFrame}
              checkpoints={state.checkpoints}
              tamperAlert={state.tamperAlert}
              onStart={handleStartStream}
              onStop={handleStopStream}
              isLoading={state.isLoading}
            />
          )}

          {activeTab === 'upload' && (
            <VideoAnalysisView
              uploadedVideos={state.uploadedVideos}
              trustedReferences={state.trustedReferences}
              uploadProgress={state.uploadProgress}
              setUploadProgress={state.setUploadProgress}
              chainRecords={state.chainRecords}
              initialResult={selectedReportResult}
              onClearInitialResult={() => setSelectedReportResult(null)}
              onRefreshUploads={state.refreshUploads}
              onHydrate={state.hydrateFromBackend}
              onInspectFrame={handleInspectFrame}
              onNotify={pushToast}
            />
          )}

          {activeTab === 'explorer' && (
            <FrameExplorerView
              chainRecords={state.chainRecords}
              verificationReport={state.verificationReport}
              initialFrameId={inspectFrameId}
              onClearInitialFrame={() => setInspectFrameId(null)}
            />
          )}

          {activeTab === 'chain' && (
            <HashChainExplorer
              chainRecords={state.chainRecords}
              verificationReport={state.verificationReport}
            />
          )}

          {activeTab === 'checkpoints' && (
            <CheckpointsView
              checkpoints={state.checkpoints}
              publicKeyInfo={state.publicKeyInfo}
              onRefresh={state.refreshCheckpoints}
            />
          )}

          {activeTab === 'incidents' && (
            <IncidentForensicsView
              streamState={state.streamState}
              tamperAlert={state.tamperAlert}
              incidents={state.incidents}
              onSimulateTamper={handleSimulateTamper}
              onResetDemonstration={handleResetTamper}
              onInspectFrame={handleInspectFrame}
              isLoading={state.isLoading}
            />
          )}

          {activeTab === 'reports' && (
            <ReportsView
              verificationReport={state.verificationReport}
              onVerify={handleVerifyChain}
              isLoading={state.isLoading}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              onClearAll={() => handleResetTamper(true)}
              isLoading={state.isLoading}
              onNotify={pushToast}
            />
          )}
        </WorkspaceShell>
      )}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
