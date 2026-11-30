/**
 * Deployment Console - Professional Strategy Deployment Interface
 * 
 * PHASE J: Strategy Page
 * Every strategy displays:
 * - Deployment Status
 * - Worker
 * - Exchange
 * - Runtime
 * - Health
 * - Latency
 * - CPU
 * - Memory
 * - Logs
 * - Restart
 * - Pause
 * - Resume
 * - Stop
 */

import { useAutoRefresh, REFRESH } from "../hooks/useAutoRefresh";
import React, { useState, useEffect } from "react";
import { Play, Pause, Square, RotateCcw, Server, Activity, Cpu, Zap, AlertTriangle, CheckCircle, Clock, ChevronDown, ChevronRight } from "lucide-react";
import { Tag2, PanelTitle } from "../components/common/primitives";
import { token } from "../design/tokens";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { post, get } from "../api";

const DeploymentConsole = ({ strategyId, versionId }) => {
  const [activeTab, setActiveTab] = useState("deployments");
  const [deployments, setDeployments] = useState([]);
  const [selectedDeployment, setSelectedDeployment] = useState(null);

  const loadDeployments = async () => {
    try {
      const response = await get(`/api/strategies/${strategyId}/deployments`);
      setDeployments(response.deployments || []);
    } catch (error) {
      console.error("Failed to load deployments:", error);
    }
  };

  // FE-08: a "Deploy Strategy" button used to live in this console's header, posting
  // straight to the legacy `POST /api/strategies/{id}/deploy` with no confirmation, no
  // preflight review, and no real-funds acknowledgement -- the canonical deploy path
  // (`lib/deployFlow.js` + `components/deploy/DeployConfirmation.jsx`) is none of those
  // things optional. RT-03 already made that legacy route itself paper-only server-side
  // regardless of what this form sent, so clicking it could not reach live capital -- but
  // it still bypassed the one reviewed entry point for no reason, from the same page that
  // offers it. Removed outright per this finding's own first option, rather than rebuilt
  // to duplicate the canonical flow's gating a second time. This console still reads and
  // manages EXISTING deployments (pause/resume/stop below); creating a new one belongs to
  // the canonical flow only.
  const pauseDeployment = async (deploymentId) => {
    try {
      await post(`/api/deployments/${deploymentId}/pause`);
      await loadDeployments();
    } catch (error) {
      console.error("Failed to pause deployment:", error);
    }
  };
  
  const resumeDeployment = async (deploymentId) => {
    try {
      await post(`/api/deployments/${deploymentId}/resume`);
      await loadDeployments();
    } catch (error) {
      console.error("Failed to resume deployment:", error);
    }
  };
  
  const restartDeployment = async (deploymentId) => {
    try {
      await post(`/api/deployments/${deploymentId}/restart`);
      await loadDeployments();
    } catch (error) {
      console.error("Failed to restart deployment:", error);
    }
  };
  
  const stopDeployment = async (deploymentId) => {
    try {
      await post(`/api/deployments/${deploymentId}/stop`);
      await loadDeployments();
    } catch (error) {
      console.error("Failed to stop deployment:", error);
    }
  };
  
  const getStatusColor = (status) => {
    switch (status) {
      case "running": return token.status.profit.fg;
      case "paused": return token.status.warning.fg;
      case "stopped": return token.content.muted;
      case "failed": return token.status.loss.fg;
      case "starting": return token.brand.base;
      case "stopping": return token.status.warning.fg;
      case "restarting": return token.brand.base;
      default: return token.content.muted;
    }
  };
  
  const getStatusIcon = (status) => {
    switch (status) {
      case "running": return <CheckCircle size={16} />;
      case "paused": return <Pause size={16} />;
      case "stopped": return <Square size={16} />;
      case "failed": return <AlertTriangle size={16} />;
      case "starting": return <Activity size={16} />;
      case "stopping": return <Activity size={16} />;
      case "restarting": return <RotateCcw size={16} />;
      default: return <Activity size={16} />;
    }
  };
  
  useEffect(() => {
    loadDeployments();
  }, [strategyId]);
  // REFRESH-02: re-read when the backend pushes a bot/order change, when the trader comes
  // back, and on the shared safety-net timer -- not every 5 s while the tab is hidden.
  useAutoRefresh(() => loadDeployments(), REFRESH.LIVE);
  
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, height: "100%" }}>
      {/* Header. FE-08: the unguarded "Deploy Strategy" button that lived here is gone --
          see the comment above `pauseDeployment`. */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Server size={24} style={{ color: token.brand.base }} />
          <span style={{ fontSize: token.text.section /* was 18: region heading */, fontWeight: 700, color: token.content.primary }}>Deployment Console</span>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: "flex", gap: 4, borderBottom: `1px solid ${token.line.default}`, paddingBottom: 12 }}>
        {["deployments", "worker", "health", "logs"].map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            style={{
              padding: "8px 16px",
              background: activeTab === tab ? token.surface.inset : "transparent",
              border: activeTab === tab ? `1px solid ${token.line.default}` : "none",
              borderRadius: 6,
              fontSize: token.text.body /* was 11: control */,
              fontFamily: "monospace",
              fontWeight: 600,
              color: activeTab === tab ? token.content.primary : token.content.muted,
              cursor: "pointer",
              textTransform: "uppercase"
            }}
          >
            {tab}
          </button>
        ))}
      </div>
      
      {/* Content */}
      <div style={{ flex: 1, overflowY: "auto" }}>
        {activeTab === "deployments" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {deployments.length === 0 ? (
              <div style={{ textAlign: "center", padding: 40, color: token.content.muted }}>
                <Server size={48} style={{ margin: "0 auto 16", opacity: 0.5 }} />
                <div style={{ fontSize: token.text.title /* was 14: empty marker */ }}>No active deployments</div>
              </div>
            ) : (
              deployments.map(deployment => (
                <Card key={deployment.deployment_id} cls="p-5">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      {getStatusIcon(deployment.status)}
                      <span style={{ fontSize: token.text.title /* was 14: value */, fontWeight: 600, color: token.content.primary }}>
                        {deployment.environment.toUpperCase()}
                      </span>
                      <Tag2 cls={getStatusColor(deployment.status)}>{deployment.status}</Tag2>
                    </div>
                    <div style={{ display: "flex", gap: 4 }}>
                      {deployment.status === "running" && (
                        <>
                          <Button variant="secondary" size="xs" Icon={Pause} onClick={() => pauseDeployment(deployment.deployment_id)}>
                            Pause
                          </Button>
                          <Button variant="secondary" size="xs" Icon={RotateCcw} onClick={() => restartDeployment(deployment.deployment_id)}>
                            Restart
                          </Button>
                        </>
                      )}
                      {deployment.status === "paused" && (
                        <Button variant="secondary" size="xs" Icon={Play} onClick={() => resumeDeployment(deployment.deployment_id)}>
                          Resume
                        </Button>
                      )}
                      {(deployment.status === "running" || deployment.status === "paused") && (
                        <Button variant="danger" size="xs" Icon={Square} onClick={() => stopDeployment(deployment.deployment_id)}>
                          Stop
                        </Button>
                      )}
                    </div>
                  </div>
                  
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
                    <div style={{ background: token.surface.inset, padding: 12, borderRadius: 8 }}>
                      <div style={{ fontSize: token.text.micro /* was 9: label */, color: token.content.muted, fontFamily: "monospace", textTransform: "uppercase", marginBottom: 4 }}>
                        Worker
                      </div>
                      <div style={{ fontSize: token.text.body /* was 12: value */, color: token.content.primary }}>
                        {deployment.worker || "N/A"}
                      </div>
                    </div>
                    <div style={{ background: token.surface.inset, padding: 12, borderRadius: 8 }}>
                      <div style={{ fontSize: token.text.micro /* was 9: label */, color: token.content.muted, fontFamily: "monospace", textTransform: "uppercase", marginBottom: 4 }}>
                        Started
                      </div>
                      <div style={{ fontSize: token.text.body /* was 12: value */, color: token.content.primary }}>
                        {new Date(deployment.started_at).toLocaleString()}
                      </div>
                    </div>
                    <div style={{ background: token.surface.inset, padding: 12, borderRadius: 8 }}>
                      <div style={{ fontSize: token.text.micro /* was 9: label */, color: token.content.muted, fontFamily: "monospace", textTransform: "uppercase", marginBottom: 4 }}>
                        CPU
                      </div>
                      <div style={{ fontSize: token.text.body /* was 12: value */, color: token.content.primary }}>
                        {deployment.health?.cpu_percent?.toFixed(1) || 0}%
                      </div>
                    </div>
                    <div style={{ background: token.surface.inset, padding: 12, borderRadius: 8 }}>
                      <div style={{ fontSize: token.text.micro /* was 9: label */, color: token.content.muted, fontFamily: "monospace", textTransform: "uppercase", marginBottom: 4 }}>
                        Memory
                      </div>
                      <div style={{ fontSize: token.text.body /* was 12: value */, color: token.content.primary }}>
                        {deployment.health?.memory_percent?.toFixed(1) || 0}%
                      </div>
                    </div>
                    <div style={{ background: token.surface.inset, padding: 12, borderRadius: 8 }}>
                      <div style={{ fontSize: token.text.micro /* was 9: label */, color: token.content.muted, fontFamily: "monospace", textTransform: "uppercase", marginBottom: 4 }}>
                        Latency
                      </div>
                      <div style={{ fontSize: token.text.body /* was 12: value */, color: token.content.primary }}>
                        {deployment.health?.latency_ms?.toFixed(1) || 0}ms
                      </div>
                    </div>
                    <div style={{ background: token.surface.inset, padding: 12, borderRadius: 8 }}>
                      <div style={{ fontSize: token.text.micro /* was 9: label */, color: token.content.muted, fontFamily: "monospace", textTransform: "uppercase", marginBottom: 4 }}>
                        Uptime
                      </div>
                      <div style={{ fontSize: token.text.body /* was 12: value */, color: token.content.primary }}>
                        {Math.floor((deployment.health?.uptime_seconds || 0) / 3600)}h
                      </div>
                    </div>
                  </div>
                </Card>
              ))
            )}
          </div>
        )}
        
        {activeTab === "worker" && selectedDeployment && (
          <Card className="p-5">
            <PanelTitle title="Worker Status" sub="Worker health and metrics" />
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: token.text.body /* was 11: sentence */, color: token.content.muted }}>
                Worker details for selected deployment
              </div>
            </div>
          </Card>
        )}
        
        {activeTab === "health" && selectedDeployment && (
          <Card className="p-5">
            <PanelTitle title="Health Monitoring" sub="System health metrics" />
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: token.text.body /* was 11: sentence */, color: token.content.muted }}>
                Health metrics for selected deployment
              </div>
            </div>
          </Card>
        )}
        
        {activeTab === "logs" && selectedDeployment && (
          <Card className="p-5">
            <PanelTitle title="Execution Logs" sub="Runtime logs and events" />
            <div style={{ marginTop: 12, fontFamily: "monospace", fontSize: token.text.body /* was 10: sentence */, color: token.content.secondary }}>
              <div>Logs will be displayed here</div>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
};

export default DeploymentConsole;
