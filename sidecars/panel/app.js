// Main Frontend Controller
(function() {
  let pipelineData = null;
  let selectedStageNum = null;
  let selectedContextDir = null;
  let activeWorkspaceUri = null;
  let pollInterval = null;
  let latestRequestSeq = 0;
  let inFlightPollCount = 0;

  function escapeHtml(str) {
    if (str === null || str === undefined || str === '') return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function normalizeContextDir(dir) {
    if (typeof dir !== 'string' || !dir.trim()) return null;
    const s = dir.trim().replace(/\\/g, '/');
    return s.length > 1 ? s.replace(/\/+$/, '') : s;
  }

  function resetRunScopedState(nextContextDir) {
    selectedStageNum = null;
    const panel = (typeof window !== 'undefined') ? (window.AgentPanel || window.ConceptTracker) : null;
    if (!panel) return;
    if (typeof panel.setContextScope === 'function') {
      panel.setContextScope(nextContextDir);
    } else if (typeof panel.resetUiState === 'function') {
      panel.resetUiState();
    } else {
      if (panel.expandedCards && typeof panel.expandedCards.clear === 'function') panel.expandedCards.clear();
      if (panel.expandedGroups && typeof panel.expandedGroups.clear === 'function') panel.expandedGroups.clear();
      if (panel.collapsedStages && typeof panel.collapsedStages.clear === 'function') panel.collapsedStages.clear();
      if (panel.cardViewModes && typeof panel.cardViewModes.clear === 'function') panel.cardViewModes.clear();
      if (panel.pendingScrollBottom && typeof panel.pendingScrollBottom.clear === 'function') panel.pendingScrollBottom.clear();
    }
  }

  function applyContextDirSwitch(dirPath) {
    const prevDir = selectedContextDir || (pipelineData ? (pipelineData.contextDir || pipelineData.showDir) : null);
    const prevNorm = normalizeContextDir(prevDir);
    const nextNorm = normalizeContextDir(dirPath);
    selectedContextDir = dirPath;
    if (prevNorm !== nextNorm) {
      resetRunScopedState(dirPath);
    }
  }

  async function getParams(contextDir = selectedContextDir) {
    const parts = [];
    if (window.sidecar && window.sidecar.getWorkspaceUris) {
      try {
        const uris = await window.sidecar.getWorkspaceUris();
        if (uris && uris.length > 0) {
          activeWorkspaceUri = uris[0];
          parts.push(`workspaceUri=${encodeURIComponent(uris[0])}`);
        } else {
          activeWorkspaceUri = null;
        }
      } catch (e) {
        console.warn('Workspace URI lookup failed:', e);
      }
    }
    if (contextDir) {
      parts.push(`contextDir=${encodeURIComponent(contextDir)}`);
      parts.push(`showDir=${encodeURIComponent(contextDir)}`);
    }
    return parts.length > 0 ? `?${parts.join('&')}` : '';
  }

  async function fetchJSON(url, contextDir = selectedContextDir) {
    const params = await getParams(contextDir);
    const fullUrl = url + params;
    const fetchFn = (window.sidecar && window.sidecar.fetch) ? window.sidecar.fetch.bind(window.sidecar) : window.fetch;
    const res = await fetchFn(fullUrl);
    if (!res.ok) throw new Error(`HTTP error ${res.status}`);
    return await res.json();
  }

  function getHostBridge() {
    return (typeof window !== 'undefined' && window.WeaveHostBridge && typeof window.WeaveHostBridge === 'object')
      ? window.WeaveHostBridge
      : null;
  }

  function applyPipelinePayload(nextPayload) {
    if (!nextPayload || typeof nextPayload !== 'object') return;
    const prevEffectiveDir = selectedContextDir || (pipelineData ? (pipelineData.contextDir || pipelineData.showDir) : null);
    let nextSelectedDir = selectedContextDir;
    if (typeof nextPayload.selectedContextDir === 'string' && nextPayload.selectedContextDir) {
      nextSelectedDir = nextPayload.selectedContextDir;
    } else {
      const activeDir = nextPayload.contextDir || nextPayload.showDir || null;
      if (!nextSelectedDir && activeDir) {
        nextSelectedDir = activeDir;
      }
    }
    const nextEffectiveDir = nextSelectedDir || nextPayload.contextDir || nextPayload.showDir || null;
    const prevNorm = normalizeContextDir(prevEffectiveDir);
    const nextNorm = normalizeContextDir(nextEffectiveDir);
    if (prevNorm !== null && nextNorm !== null && prevNorm !== nextNorm) {
      resetRunScopedState(nextEffectiveDir);
    } else if (nextNorm !== null) {
      const panel = (typeof window !== 'undefined') ? (window.AgentPanel || window.ConceptTracker) : null;
      if (panel && typeof panel.setContextScope === 'function') {
        panel.setContextScope(nextEffectiveDir);
      }
    }

    selectedContextDir = nextSelectedDir;
    pipelineData = nextPayload;
    const errRoot = typeof document !== 'undefined' ? document.getElementById('error-banner-root') : null;
    if (errRoot) {
      errRoot.style.display = 'none';
      errRoot.innerHTML = '';
    }
    if (typeof nextPayload.focusStageNum === 'number' && selectedStageNum === null) {
      selectedStageNum = nextPayload.focusStageNum;
    }
    if (typeof nextPayload.focusCardId === 'string' && nextPayload.focusCardId && window.AgentPanel?.expandedCards) {
      window.AgentPanel.expandedCards.add(nextPayload.focusCardId);
    }
    renderUI();
  }

  async function refreshData(contextDirOverride, options = {}) {
    const isBackgroundPoll = Boolean(options && options.isBackgroundPoll);
    if (isBackgroundPoll && inFlightPollCount > 0) {
      return;
    }
    if (typeof contextDirOverride === 'string' && contextDirOverride.trim()) {
      applyContextDirSwitch(contextDirOverride);
    }
    const requestedContextDir = selectedContextDir;
    const bridge = getHostBridge();
    if (bridge && typeof bridge.requestPipeline === 'function') {
      ++latestRequestSeq;
      bridge.requestPipeline(requestedContextDir);
      return;
    }
    const reqSeq = ++latestRequestSeq;
    inFlightPollCount += 1;
    try {
      const nextPayload = await fetchJSON('/api/pipeline', requestedContextDir);
      if (reqSeq !== latestRequestSeq) {
        return;
      }
      applyPipelinePayload(nextPayload);
    } catch (err) {
      if (reqSeq !== latestRequestSeq) {
        return;
      }
      console.error('Error refreshing pipeline panel:', err);
      const errRoot = typeof document !== 'undefined' ? document.getElementById('error-banner-root') : null;
      if (errRoot) {
        const msg = err && err.message ? err.message : 'Connection failed';
        errRoot.style.display = 'block';
        errRoot.innerHTML = `<div class="weave-error-banner" role="alert"><span>Unable to sync pipeline (${escapeHtml(msg)}).</span><button type="button" class="agy-sync-btn" data-retry-sync="true"><span>Retry</span></button></div>`;
        if (typeof errRoot.querySelector === 'function') {
          const retryBtn = errRoot.querySelector('[data-retry-sync]');
          if (retryBtn && typeof retryBtn.addEventListener === 'function') {
            retryBtn.addEventListener('click', () => window.App.retrySync());
          }
        }
      }
    } finally {
      inFlightPollCount = Math.max(0, inFlightPollCount - 1);
    }
  }

  function handleSelectContext(dirPath) {
    applyContextDirSwitch(dirPath);
    const bridge = getHostBridge();
    if (bridge && typeof bridge.selectContext === 'function') {
      ++latestRequestSeq;
      bridge.selectContext(dirPath);
      return Promise.resolve();
    }
    return refreshData();
  }

  function renderHeader() {
    const headerContainer = document.getElementById('header-root');
    if (headerContainer && window.HeaderBar) {
      const bridge = getHostBridge();
      const runs = pipelineData ? (pipelineData.availableContexts || pipelineData.availableShows || []) : [];
      const activeDir = selectedContextDir || (pipelineData ? (pipelineData.contextDir || pipelineData.showDir) : null);
      const headerOptions = {
        shows: runs,
        contexts: runs,
        activePath: activeDir,
        onSelectShow: (dirPath) => {
          handleSelectContext(dirPath);
        },
        onSelectContext: (dirPath) => {
          handleSelectContext(dirPath);
        },
        onSync: () => refreshData()
      };
      if (bridge) {
        if (typeof bridge.viewRawMarkdown === 'function') {
          headerOptions.onViewRawMarkdown = () => bridge.viewRawMarkdown(selectedContextDir || activeDir);
        }
        if (bridge.storage) {
          headerOptions.storage = bridge.storage;
        }
      }
      window.HeaderBar.render(headerContainer, headerOptions);
    }
  }

  function renderUI() {
    if (!pipelineData) return;

    // Header component
    renderHeader();

    // Stepper row
    const stepperRoot = document.getElementById('stepper-root');
    const stepperRow = document.getElementById('stages-stepper-row');
    const stepperLine = document.getElementById('stepper-line');
    const stepperTrack = (stepperLine && stepperLine.parentElement) || (typeof document !== 'undefined' && document.getElementById ? document.getElementById('stepper-track') : null);
    if (!stepperRow) return;

    const stages = pipelineData.stages || {};
    const stageList = pipelineData.stageList || Object.values(stages);

    if (selectedStageNum !== null && selectedStageNum !== undefined && !stages[selectedStageNum]) {
      selectedStageNum = null;
    }

    if (stageList.length === 0) {
      if (stepperRoot) stepperRoot.style.display = 'none';
      if (stepperLine) stepperLine.style.display = 'none';
      if (stepperTrack && stepperTrack.style) stepperTrack.style.minWidth = '';
      stepperRow.innerHTML = '';
    } else {
      if (stepperRoot) stepperRoot.style.display = '';
      if (stepperTrack && stepperTrack.style) {
        stepperTrack.style.minWidth = `max(100%, ${stageList.length * 72}px)`;
      }

      if (stepperLine) {
        if (stageList.length <= 1) {
          stepperLine.style.display = 'none';
        } else {
          stepperLine.style.display = 'block';
          const offsetPct = (100 / (2 * stageList.length)).toFixed(2);
          stepperLine.style.left = `${offsetPct}%`;
          stepperLine.style.right = `${offsetPct}%`;
        }
      }

      function hasAgentInProgress(nodes) {
        if (!nodes || !Array.isArray(nodes)) return false;
        for (const node of nodes) {
          if (!node) continue;
          if (node.type === 'agent') {
            const status = (node.frontmatter?.status || '').toLowerCase();
            const base = status.split('/')[0];
            if (base === 'in_progress' || base === 'revising' || base === 'running') return true;
          } else if (node.type === 'group' && node.children) {
            if (hasAgentInProgress(node.children)) return true;
          }
        }
        return false;
      }

      let stepperHtml = '';
      const stageAgentsList = pipelineData.stageAgents || [];
      for (const st of stageList) {
        const isSelected = (st.num === selectedStageNum);
        const stageAgentEntry = stageAgentsList.find(sa => sa.num === st.num);
        const hasAgentActive = stageAgentEntry ? hasAgentInProgress(stageAgentEntry.nodes || []) : false;

        let dotClass = 'stage-dot-pending';
        if (hasAgentActive) dotClass = 'stage-dot-flashing';
        else if (st.isCompleted) dotClass = 'stage-dot-completed';
        else if (st.isAwaitingReview || st.status === 'awaiting_review') dotClass = 'stage-dot-awaiting-review';
        else if (st.status === 'in_progress') dotClass = 'stage-dot-in-progress';
        else if (st.status === 'blocked') dotClass = 'stage-dot-blocked';
        if (isSelected) dotClass += ' stage-dot-selected';

        const safeNum = Number(st.num);
        stepperHtml += `
          <div class="weave-stepper-item flex-1 flex flex-col items-center group cursor-pointer text-center" role="button" tabindex="0" aria-pressed="${isSelected ? 'true' : 'false'}" data-stage-select="${safeNum}">
            <div class="stage-dot ${dotClass}" title="${escapeHtml(st.tag || st.name)}"></div>
            <span class="mt-2 text-[11px] font-bold ${isSelected ? 'weave-stepper-title-active text-white' : 'weave-stepper-title text-slate-300'} text-center whitespace-nowrap">Stage ${safeNum}</span>
            <span class="text-[10px] text-slate-500 text-center truncate max-w-[70px]" title="${escapeHtml(st.name)}">${escapeHtml(st.name)}</span>
          </div>
        `;
      }
      stepperRow.innerHTML = stepperHtml;
      if (typeof stepperRow.querySelectorAll === 'function') {
        stepperRow.querySelectorAll('[data-stage-select]').forEach((el) => {
          const rawNum = typeof el.getAttribute === 'function' ? el.getAttribute('data-stage-select') : null;
          const stageNum = Number(rawNum);
          if (!Number.isFinite(stageNum)) return;
          if (typeof el.addEventListener === 'function') {
            el.addEventListener('click', () => window.App.selectStage(stageNum));
            el.addEventListener('keydown', (event) => {
              if (event && (event.key === 'Enter' || event.key === ' ')) {
                if (typeof event.preventDefault === 'function') event.preventDefault();
                window.App.selectStage(stageNum);
              }
            });
          }
        });
      }
    }

    // Mount all discovered pipeline agents panel (filtered if a stage is selected)
    // Mount all discovered pipeline agents panel (filtered if a stage is selected)
    const agentsContainer = document.getElementById('agents-root') || document.getElementById('pipeline-agents-container');
    const panel = window.AgentPanel || window.ConceptTracker;
    if (agentsContainer && panel) {
      const activeDir = selectedContextDir || (pipelineData ? (pipelineData.contextDir || pipelineData.showDir) : null);
      panel.render(agentsContainer, {
        stages: pipelineData.stageAgents || [],
        workspaceUri: activeWorkspaceUri || pipelineData.workspaceUri || null,
        contextDir: activeDir || null
      }, selectedStageNum);
    }
  }

  window.App = {
    selectStage(num) {
      if (selectedStageNum === num) {
        selectedStageNum = null; // Toggle filter off
      } else {
        selectedStageNum = num;
        if (window.AgentPanel?.collapsedStages) {
          window.AgentPanel.collapsedStages.delete(`stage_${num}`);
        }
      }
      renderUI();
    },
    selectContext(dirPath) {
      return handleSelectContext(dirPath);
    },
    refreshData(contextDirOverride) {
      return refreshData(contextDirOverride);
    },
    getSelectedStageNum() {
      return selectedStageNum;
    },
    getSelectedContextDir() {
      return selectedContextDir;
    },
    getPipelineData() {
      return pipelineData;
    },
    refresh() {
      renderUI();
    },
    retrySync() {
      return refreshData();
    },
    applyPayload: applyPipelinePayload,
    isPollingActive() {
      return pollInterval !== null;
    }
  };

  function bootApp() {
    const bridge = getHostBridge();
    if (bridge) {
      if (typeof bridge.initialContextDir === 'string' && bridge.initialContextDir) {
        selectedContextDir = bridge.initialContextDir;
      }
      if (typeof bridge.onPipelineUpdate === 'function') {
        bridge.onPipelineUpdate((payload) => {
          applyPipelinePayload(payload);
        });
      }
      renderHeader();
      if (bridge.initialPayload && typeof bridge.initialPayload === 'object') {
        applyPipelinePayload(bridge.initialPayload);
      }
      if (typeof bridge.notifyReady === 'function') {
        bridge.notifyReady(selectedContextDir);
      }
      return;
    }

    renderHeader();
    const agentsContainer = document.getElementById('agents-root');
    if (agentsContainer && !pipelineData) {
      agentsContainer.innerHTML = '<div class="weave-empty-state p-6 rounded-xl border border-slate-800 bg-slate-900/30 text-center text-xs text-slate-500 font-mono">Loading pipeline status...</div>';
    }
    refreshData();
    pollInterval = setInterval(() => {
      if (inFlightPollCount > 0) {
        return;
      }
      if (typeof window.getSelection === 'function' && window.getSelection().toString().trim().length > 0) {
        return;
      }
      refreshData(undefined, { isBackgroundPoll: true });
    }, 4000);
  }

  if (typeof document !== 'undefined') {
    if (typeof document.readyState === 'string' && document.readyState !== 'loading') {
      bootApp();
    } else if (typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', bootApp);
    }
  }
})();
