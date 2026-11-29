// ResearchLens (A13) — Frontend Controller
// Preserves single-paper upload, 10+ passage summarization, side-by-side passage cards,
// simplified interactive research knowledge graph, evidence inspection, and PDF report download.

const state = {
  view: 'landing', // landing | auth | app
  authMode: 'login',
  user: null,
  config: { aiConfigured: true, maxPapers: 1, maxFileMB: 25, minPassages: 10 },
  selectedItem: null,
  job: null,
  lastPollRev: 0,
  pollCount: 0,
  history: [],
  renderedGraphJobId: null,
  pollTimer: null,
  cy: null,
  resizeObserver: null,
  naturalGraphBounds: null,
};

const $ = (id) => document.getElementById(id);

const CATEGORY_META = {
  domain: { label: 'Research Domain', fill: '#241646', border: '#a855f7' },
  topic: { label: 'Research Problem / Topic', fill: '#192052', border: '#6366f1' },
  methodology: { label: 'Methodology / Models', fill: '#0b3142', border: '#06b6d4' },
  dataset: { label: 'Dataset', fill: '#38240a', border: '#f59e0b' },
  setup: { label: 'Experimental Setup', fill: '#12284f', border: '#3b82f6' },
  metrics: { label: 'Evaluation Metrics', fill: '#0e2f47', border: '#38bdf8' },
  finding: { label: 'Key Findings', fill: '#0a3528', border: '#10b981' },
};

const els = {
  viewLanding: $('view-landing'),
  viewAuth: $('view-auth'),
  viewApp: $('view-app'),

  landingUserPill: $('landing-user-pill'),
  landingNavSigninBtn: $('landing-nav-signin-btn'),
  landingOpenAnalyzerBtn: $('landing-open-analyzer-btn'),
  landingSignoutBtn: $('landing-signout-btn'),
  landingStartBtn: $('landing-start-btn'),
  landingSigninBtn: $('landing-signin-btn'),

  authBackBtn: $('auth-back-btn'),
  authHeading: $('auth-heading'),
  authSubtitle: $('auth-subtitle'),
  authError: $('auth-error'),
  authForm: $('auth-form'),
  authNameGroup: $('auth-name-group'),
  authName: $('auth-name'),
  authEmail: $('auth-email'),
  authPassword: $('auth-password'),
  togglePwBtn: $('toggle-password-btn'),
  pwToggleLabel: $('pw-toggle-label'),
  authSubmitBtn: $('auth-submit-btn'),
  authSpinner: $('auth-spinner'),
  authSubmitText: $('auth-submit-text'),
  authSwitchPrompt: $('auth-switch-prompt'),
  authSwitchBtn: $('auth-switch-btn'),

  appHomeBtn: $('app-home-btn'),
  navDownloadBtn: $('nav-download-btn'),
  historyNavBtn: $('history-nav-btn'),
  newSessionBtn: $('new-session-btn'),
  appUserBadge: $('app-user-badge'),
  appSignoutBtn: $('app-signout-btn'),

  sectionUpload: $('section-upload'),
  apiMissingBanner: $('api-missing-banner'),
  sectionProcessing: $('section-processing'),
  sectionDashboard: $('section-dashboard'),
  sectionGraph: $('section-graph'),
  sectionSummaries: $('section-summaries'),
  sectionHistory: $('section-history'),
  refreshHistoryBtn: $('refresh-history-btn'),
  historyAlert: $('history-alert'),
  historyEmpty: $('history-empty'),
  historyList: $('history-list'),

  dropzone: $('dropzone'),
  fileInput: $('file-input'),
  browseBtn: $('browse-btn'),
  uploadLimitsCopy: $('upload-limits-copy'),
  uploadAlert: $('upload-alert'),
  selectedPanel: $('selected-panel'),
  selectedCount: $('selected-count'),
  clearBtn: $('clear-btn'),
  analyzeBtn: $('analyze-btn'),
  selectedList: $('selected-list'),

  progressPct: $('progress-pct'),
  progressTrack: $('progress-track'),
  progressFill: $('progress-fill'),
  pipelineCallout: $('pipeline-callout'),
  calloutTitle: $('callout-title'),
  calloutMessage: $('callout-message'),
  retryStepBtn: $('retry-step-btn'),

  analyzedPaperTitle: $('analyzed-paper-title'),
  analyzedPaperMeta: $('analyzed-paper-meta'),
  bannerPaperBtn: $('banner-paper-btn'),
  bannerDownloadBtn: $('banner-download-btn'),
  timingBreakdownRow: $('timing-breakdown-row'),
  passageCountNotice: $('passage-count-notice'),

  kpiPaper: $('kpi-paper'),
  kpiPaperSub: $('kpi-paper-sub'),
  kpiPages: $('kpi-pages'),
  kpiPagesSub: $('kpi-pages-sub'),
  kpiPassages: $('kpi-passages'),
  kpiPassagesSub: $('kpi-passages-sub'),
  kpiSummaries: $('kpi-summaries'),
  kpiSummariesSub: $('kpi-summaries-sub'),
  kpiConcepts: $('kpi-concepts'),
  kpiConceptsSub: $('kpi-concepts-sub'),
  kpiRelations: $('kpi-relations'),

  graphNote: $('graph-simplification-note'),
  graphLegend: $('graph-category-legend'),
  cyStage: $('cy-stage'),
  cyContainer: $('cy'),
  inspector: $('inspector-panel'),

  summariesSubtitle: $('summaries-subtitle'),
  sectionFilterSelect: $('section-filter-select'),
  passageSearch: $('passage-search'),
  passagesGrid: $('passages-grid'),
};

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSec(ms) {
  const v = Math.max(0, Number(ms) || 0);
  if (v < 1000) return `${(v / 1000).toFixed(2)}s`;
  return `${(v / 1000).toFixed(1)}s`;
}

function shortText(str, max = 34) {
  const s = String(str || '').trim();
  return s.length > max ? `${s.slice(0, max - 1).trim()}…` : s;
}

const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

// ---- Authenticated Routing & View Management ------------------------------------------------

function navigateTo(viewName, urlPath, replace = false) {
  if (viewName === 'app' && !state.user) {
    setAuthMode('login');
    viewName = 'auth';
    urlPath = '/signin?next=/analyzer';
  } else if (viewName === 'auth' && state.user) {
    viewName = 'app';
    urlPath = '/analyzer';
  }

  state.view = viewName;
  els.viewLanding.hidden = viewName !== 'landing';
  els.viewAuth.hidden = viewName !== 'auth';
  els.viewApp.hidden = viewName !== 'app';

  if (urlPath && window.location.pathname + window.location.search !== urlPath) {
    if (replace) window.history.replaceState({}, '', urlPath);
    else window.history.pushState({}, '', urlPath);
  }

  window.scrollTo({ top: 0, behavior: 'instant' });
  if (viewName === 'app' && state.cy) {
    requestAnimationFrame(() => fitDiagramToContainer());
  }
}

function requestAnalyzerAccess() {
  if (state.user) {
    navigateTo('app', '/analyzer');
  } else {
    setAuthMode('login');
    navigateTo('auth', '/signin?next=/analyzer');
  }
}

function syncRouteFromLocation(replace = true) {
  const path = window.location.pathname;
  if (path === '/analyzer') {
    if (state.user) {
      const params = new URLSearchParams(window.location.search);
      const savedId = params.get('analysis');
      const targetUrl = savedId ? `/analyzer?analysis=${encodeURIComponent(savedId)}` : '/analyzer';
      navigateTo('app', targetUrl, replace);
      loadHistory();
      if (savedId && state.job?.id !== savedId) {
        openSavedAnalysis(savedId, { replaceUrl: true });
      }
    } else {
      setAuthMode('login');
      navigateTo('auth', '/signin?next=/analyzer', replace);
    }
  } else if (path === '/signin') {
    if (state.user) {
      navigateTo('app', '/analyzer', replace);
      loadHistory();
    } else {
      setAuthMode('login');
      navigateTo('auth', window.location.pathname + window.location.search, replace);
    }
  } else {
    navigateTo('landing', '/', replace);
  }
}

function renderAuthUI() {
  const user = state.user;
  if (user) {
    const display = user.name || user.email;
    els.landingUserPill.textContent = display;
    els.landingUserPill.hidden = false;
    els.landingNavSigninBtn.hidden = true;
    els.landingSignoutBtn.hidden = false;
    els.landingSigninBtn.textContent = 'Open Analyzer';
    els.appUserBadge.textContent = display;
  } else {
    els.landingUserPill.hidden = true;
    els.landingNavSigninBtn.hidden = false;
    els.landingSignoutBtn.hidden = true;
    els.landingSigninBtn.textContent = 'Sign In';
    els.appUserBadge.textContent = '';
  }
}

function setAuthMode(mode) {
  state.authMode = mode;
  els.authError.hidden = true;
  const isReg = mode === 'register';
  els.authHeading.textContent = isReg ? 'Create your account' : 'Welcome back';
  els.authSubtitle.textContent = isReg
    ? 'Register an account to access the ResearchLens Analyzer.'
    : 'Sign in to open the ResearchLens Analyzer.';
  els.authNameGroup.hidden = !isReg;
  els.authPassword.setAttribute('autocomplete', isReg ? 'new-password' : 'current-password');
  els.authSubmitText.textContent = isReg ? 'Create Account' : 'Sign In';
  els.authSwitchPrompt.textContent = isReg ? 'Already have an account?' : 'Don’t have an account?';
  els.authSwitchBtn.textContent = isReg ? 'Sign in' : 'Create account';
}

async function submitAuthForm(ev) {
  ev.preventDefault();
  els.authError.hidden = true;

  const email = els.authEmail.value.trim();
  const password = els.authPassword.value;
  const name = els.authName.value.trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    showAuthError('Please enter a valid email address.');
    els.authEmail.focus();
    return;
  }
  if (!password) {
    showAuthError('Please enter your password.');
    els.authPassword.focus();
    return;
  }
  if (state.authMode === 'register' && password.length < 8) {
    showAuthError('Password must be at least 8 characters long.');
    els.authPassword.focus();
    return;
  }

  setAuthLoading(true);
  try {
    const endpoint = state.authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, name }),
    });
    const data = await res.json();
    if (!res.ok) {
      showAuthError(data.error || 'Authentication failed.');
      return;
    }

    state.user = data.user;
    els.authForm.reset();
    setPasswordVisibility(false);
    renderAuthUI();
    navigateTo('app', '/analyzer');
    await loadHistory();
  } catch (err) {
    showAuthError(`Network error: ${err.message}`);
  } finally {
    setAuthLoading(false);
  }
}

function setAuthLoading(busy) {
  els.authSubmitBtn.disabled = busy;
  els.authSpinner.hidden = !busy;
  els.authSubmitText.textContent = busy
    ? state.authMode === 'register'
      ? 'Creating account…'
      : 'Signing in…'
    : state.authMode === 'register'
      ? 'Create Account'
      : 'Sign In';
}

function showAuthError(msg) {
  els.authError.textContent = msg;
  els.authError.hidden = false;
}

function setPasswordVisibility(visible) {
  els.authPassword.type = visible ? 'text' : 'password';
  els.togglePwBtn.setAttribute('aria-pressed', String(visible));
  els.togglePwBtn.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  els.pwToggleLabel.textContent = visible ? 'Hide' : 'Show';
}

async function handleSignOut() {
  clearTimeout(state.pollTimer);
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
  } catch {
    /* ignore */
  }
  state.user = null;
  state.history = [];
  renderHistoryList();
  resetWorkspaceForNewPaper(false);
  renderAuthUI();
  navigateTo('landing', '/');
}

// ---- Initialization -------------------------------------------------------------------------

async function init() {
  await refreshConfig();
  bindEvents();
  syncRouteFromLocation(true);
}

async function refreshConfig() {
  try {
    const res = await fetch('/api/config');
    if (res.ok) {
      const cfg = await res.json();
      state.config = cfg;
      state.user = cfg.user || null;
    }
  } catch {
    /* keep defaults */
  }
  const { aiConfigured, maxFileMB, minPassages } = state.config;
  els.apiMissingBanner.hidden = Boolean(aiConfigured);
  els.uploadLimitsCopy.textContent =
    `Supported: Single PDF (.pdf) · Max ${maxFileMB} MB · Extracts ${minPassages}+ meaningful passages`;
  renderAuthUI();
}

function bindEvents() {
  window.addEventListener('popstate', () => syncRouteFromLocation(true));

  els.landingStartBtn.addEventListener('click', requestAnalyzerAccess);
  els.landingOpenAnalyzerBtn.addEventListener('click', requestAnalyzerAccess);
  els.landingSigninBtn.addEventListener('click', () => {
    if (state.user) navigateTo('app', '/analyzer');
    else {
      setAuthMode('login');
      navigateTo('auth', '/signin');
    }
  });
  els.landingNavSigninBtn.addEventListener('click', () => {
    setAuthMode('login');
    navigateTo('auth', '/signin');
  });

  $('landing-brand-link').addEventListener('click', (e) => {
    e.preventDefault();
    navigateTo('landing', '/');
  });
  els.appHomeBtn.addEventListener('click', (e) => {
    e.preventDefault();
    navigateTo('landing', '/');
  });
  els.authBackBtn.addEventListener('click', () => navigateTo('landing', '/'));

  els.appSignoutBtn.addEventListener('click', handleSignOut);
  els.landingSignoutBtn.addEventListener('click', handleSignOut);

  els.togglePwBtn.addEventListener('click', () => {
    setPasswordVisibility(els.authPassword.type === 'password');
  });
  els.authSwitchBtn.addEventListener('click', () => {
    setAuthMode(state.authMode === 'login' ? 'register' : 'login');
  });
  els.authForm.addEventListener('submit', submitAuthForm);

  // PDF Upload
  els.browseBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    els.fileInput.click();
  });
  els.dropzone.addEventListener('click', () => els.fileInput.click());
  els.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      els.fileInput.click();
    }
  });
  els.fileInput.addEventListener('change', () => {
    if (els.fileInput.files?.length) setCandidateFile(els.fileInput.files);
    els.fileInput.value = '';
  });

  ['dragenter', 'dragover'].forEach((ev) =>
    els.dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropzone.classList.add('is-dragover');
    }),
  );
  ['dragleave', 'drop'].forEach((ev) =>
    els.dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropzone.classList.remove('is-dragover');
    }),
  );
  els.dropzone.addEventListener('drop', (e) => {
    if (e.dataTransfer?.files?.length) setCandidateFile(e.dataTransfer.files);
  });

  els.clearBtn.addEventListener('click', () => {
    state.selectedItem = null;
    hideUploadAlert();
    renderSelectedFile();
  });

  els.analyzeBtn.addEventListener('click', startNewJob);
  els.newSessionBtn.addEventListener('click', () => resetWorkspaceForNewPaper(true));
  els.retryStepBtn.addEventListener('click', retryCurrentJob);
  els.historyNavBtn?.addEventListener('click', () => {
    loadHistory();
    els.sectionHistory?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  els.refreshHistoryBtn?.addEventListener('click', () => loadHistory());

  els.sectionFilterSelect.addEventListener('change', renderPassageCards);
  els.passageSearch.addEventListener('input', renderPassageCards);

  window.addEventListener('resize', () => {
    if (state.cy && !els.sectionGraph.hidden) {
      fitDiagramToContainer();
    }
  });
}

// ---- Section A: Single-Paper Upload ---------------------------------------------------------

async function checkPdfHeader(file) {
  try {
    const buf = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
    let head = '';
    for (let i = 0; i < buf.length; i++) head += String.fromCharCode(buf[i]);
    return head.includes('%PDF-');
  } catch {
    return false;
  }
}

async function setCandidateFile(fileList) {
  hideUploadAlert();
  if (fileList.length > 1) {
    showUploadAlert('ResearchLens analyzes one research paper PDF per session — selected the first file.');
  }

  const file = fileList[0];
  const maxBytes = state.config.maxFileMB * 1024 * 1024;
  let valid = true;
  let error = '';

  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    valid = false;
    error = 'Unsupported format — PDF (.pdf) required.';
  } else if (file.size === 0) {
    valid = false;
    error = 'File is empty.';
  } else if (file.size > maxBytes) {
    valid = false;
    error = `Exceeds ${state.config.maxFileMB} MB limit.`;
  } else if (!(await checkPdfHeader(file))) {
    valid = false;
    error = 'Invalid or corrupted PDF header.';
  }

  state.selectedItem = { file, valid, error };
  renderSelectedFile();
}

function renderSelectedFile() {
  const item = state.selectedItem;
  els.selectedPanel.hidden = !item;
  if (!item) return;

  els.selectedCount.textContent = item.valid ? 'Research paper ready for analysis' : 'Selected file cannot be analyzed';
  els.analyzeBtn.disabled = !item.valid;

  const sub = item.valid
    ? `<div class="file-sub">${formatBytes(item.file.size)} · Single-Paper Analysis</div>`
    : `<div class="file-sub is-err">${escapeHtml(item.error)}</div>`;
  const pill = item.valid
    ? `<span class="pill-status pill-ready">Ready</span>`
    : `<span class="pill-status pill-err">Invalid</span>`;

  els.selectedList.innerHTML = `
    <li class="selected-row">
      <span class="id-badge">PDF</span>
      <div class="file-info">
        <div class="file-title" title="${escapeHtml(item.file.name)}">${escapeHtml(item.file.name)}</div>
        ${sub}
      </div>
      ${pill}
      <button type="button" class="remove-btn" id="remove-selected-btn" title="Remove file" aria-label="Remove ${escapeHtml(item.file.name)}">&times;</button>
    </li>`;

  $('remove-selected-btn')?.addEventListener('click', () => {
    state.selectedItem = null;
    renderSelectedFile();
  });
}

function showUploadAlert(msg) {
  els.uploadAlert.textContent = msg;
  els.uploadAlert.hidden = false;
}

function hideUploadAlert() {
  els.uploadAlert.hidden = true;
  els.uploadAlert.textContent = '';
}

// ---- Section B: Pipeline Execution, Polling & Retry -----------------------------------------

async function startNewJob() {
  if (!state.selectedItem?.valid) return;

  hideUploadAlert();
  els.analyzeBtn.disabled = true;
  state.renderedGraphJobId = null;

  const form = new FormData();
  form.append('paper', state.selectedItem.file, state.selectedItem.file.name);

  try {
    const res = await fetch('/api/jobs', { method: 'POST', body: form });
    if (res.status === 401) {
      state.user = null;
      renderAuthUI();
      requestAnalyzerAccess();
      return;
    }
    const data = await res.json();
    if (!res.ok) {
      els.analyzeBtn.disabled = false;
      showUploadAlert(data.error || 'Could not start analysis.');
      return;
    }

    state.job = data;
    state.lastPollRev = data.rev || 0;
    state.pollCount = 0;
    window.history.replaceState({}, '', `/analyzer?analysis=${encodeURIComponent(data.id)}`);
    els.sectionUpload.hidden = true;
    els.sectionProcessing.hidden = false;
    els.newSessionBtn.hidden = false;
    renderJobState(data);
    loadHistory();
    if (data.state === 'running') schedulePoll(data.id);
  } catch (err) {
    els.analyzeBtn.disabled = false;
    showUploadAlert(`Network error while uploading PDF: ${err.message}`);
  }
}

async function retryCurrentJob() {
  if (!state.job) return;
  els.retryStepBtn.disabled = true;
  await refreshConfig();
  try {
    const res = await fetch(`/api/jobs/${encodeURIComponent(state.job.id)}/retry`, { method: 'POST' });
    if (res.status === 401) {
      state.user = null;
      renderAuthUI();
      requestAnalyzerAccess();
      return;
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Retry could not be started.');
    state.job = data;
    state.renderedGraphJobId = null;
    renderJobState(data);
    if (data.state === 'running') schedulePoll(data.id);
  } catch (err) {
    els.calloutTitle.textContent = 'Retry error';
    els.calloutMessage.textContent = err.message;
  } finally {
    els.retryStepBtn.disabled = false;
  }
}

function schedulePoll(jobId) {
  clearTimeout(state.pollTimer);
  const delayMs = state.pollCount < 4 ? 320 : 560;
  state.pollTimer = setTimeout(async () => {
    state.pollCount += 1;
    try {
      const revQuery = state.lastPollRev ? `?sinceRev=${encodeURIComponent(state.lastPollRev)}` : '';
      const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}${revQuery}`);
      if (res.status === 401) {
        state.user = null;
        renderAuthUI();
        requestAnalyzerAccess();
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Analysis session expired or not found.');
      if (data.unchanged) {
        schedulePoll(jobId);
        return;
      }
      state.job = data;
      state.lastPollRev = data.rev || 0;
      renderJobState(data);
      if (data.state === 'running') {
        schedulePoll(jobId);
      } else {
        loadHistory();
      }
    } catch (err) {
      els.pipelineCallout.hidden = false;
      els.pipelineCallout.className = 'notice notice-error';
      els.calloutTitle.textContent = 'Session or Network Error';
      els.calloutMessage.textContent = err.message;
    }
  }, delayMs);
}

function resetWorkspaceForNewPaper(refresh = true) {
  clearTimeout(state.pollTimer);
  if (state.cy) {
    state.cy.destroy();
    state.cy = null;
  }
  state.naturalGraphBounds = null;
  state.job = null;
  state.renderedGraphJobId = null;
  state.selectedItem = null;
  els.selectedPanel.hidden = true;
  hideUploadAlert();

  els.sectionProcessing.hidden = true;
  els.sectionDashboard.hidden = true;
  els.sectionGraph.hidden = true;
  els.sectionSummaries.hidden = true;
  els.navDownloadBtn.hidden = true;
  els.bannerDownloadBtn.hidden = true;
  if (els.bannerPaperBtn) els.bannerPaperBtn.hidden = true;
  els.newSessionBtn.hidden = true;
  els.sectionUpload.hidden = false;
  if (state.view === 'app' && window.location.pathname === '/analyzer' && window.location.search) {
    window.history.replaceState({}, '', '/analyzer');
  }
  renderHistoryList();
  if (refresh) {
    refreshConfig();
    if (state.user) loadHistory();
  }
}

function renderJobState(job) {
  const pct = job.progress?.percent ?? 0;
  els.progressPct.textContent = `${pct}%`;
  els.progressFill.style.width = `${pct}%`;
  els.progressTrack.setAttribute('aria-valuenow', String(pct));

  for (const key of ['extraction', 'passages', 'summarization', 'concepts', 'graph']) {
    const st = job.stages?.[key] || { status: 'pending', detail: 'Pending' };
    const card = $(`stage-${key}`);
    const detail = $(`detail-${key}`);
    if (card) card.dataset.status = st.status;
    if (detail) detail.textContent = st.detail;
  }

  if (job.state === 'running') {
    els.sectionProcessing.hidden = false;
    els.pipelineCallout.hidden = true;
    els.navDownloadBtn.hidden = true;
    els.bannerDownloadBtn.hidden = true;
  } else if (job.state === 'ai_incomplete') {
    els.sectionProcessing.hidden = false;
    els.pipelineCallout.hidden = false;
    els.pipelineCallout.className = 'notice notice-error';
    els.calloutTitle.textContent = job.permanentError ? 'API Key or Quota Error' : 'Processing Interrupted — Progress Saved';
    els.calloutMessage.textContent = job.error;
    els.retryStepBtn.hidden = false;
    els.navDownloadBtn.hidden = true;
    els.bannerDownloadBtn.hidden = true;
  } else if (job.state === 'failed') {
    els.sectionProcessing.hidden = false;
    els.pipelineCallout.hidden = false;
    els.pipelineCallout.className = 'notice notice-error';
    els.calloutTitle.textContent = 'Extraction Failed';
    els.calloutMessage.textContent = job.error || 'Unable to process the uploaded PDF.';
    els.retryStepBtn.hidden = true;
    els.navDownloadBtn.hidden = true;
    els.bannerDownloadBtn.hidden = true;
  } else if (job.state === 'complete') {
    els.pipelineCallout.hidden = true;
    els.sectionProcessing.hidden = true;
    if (job.reportDownloadUrl) {
      els.navDownloadBtn.href = job.reportDownloadUrl;
      els.navDownloadBtn.hidden = false;
      els.bannerDownloadBtn.href = job.reportDownloadUrl;
      els.bannerDownloadBtn.hidden = false;
    }
    if (els.bannerPaperBtn) {
      if (job.paperDownloadUrl) {
        els.bannerPaperBtn.href = job.paperDownloadUrl;
        els.bannerPaperBtn.hidden = false;
      } else {
        els.bannerPaperBtn.hidden = true;
      }
    }
  }

  if (job.state !== 'complete' && els.bannerPaperBtn) {
    els.bannerPaperBtn.hidden = true;
  }
  renderHistoryList();

  if (job.passages?.length > 0 || job.state === 'complete') {
    renderDashboard(job);
    populateSectionFilter(job);
    renderPassageCards();
    els.sectionDashboard.hidden = false;
    els.sectionSummaries.hidden = false;
  } else {
    els.sectionDashboard.hidden = true;
    els.sectionSummaries.hidden = true;
  }

  if (job.state === 'complete' && job.graph) {
    els.sectionGraph.hidden = false;
    if (state.renderedGraphJobId !== job.id) {
      state.renderedGraphJobId = job.id;
      requestAnimationFrame(() => {
        initAcademicDiagramGraph(job.graph);
        renderInspectorOverview(job.graph);
      });
    }
  } else {
    els.sectionGraph.hidden = true;
  }
}

// ---- Section C: 6-Metric Dashboard & Genuine Stage Timings ----------------------------------

function renderDashboard(job) {
  const m = job.metrics;
  const p = job.paper;
  const t = job.timings;

  els.analyzedPaperTitle.textContent = p.title || p.filename;
  els.analyzedPaperMeta.textContent =
    `${p.filename} · ${formatBytes(p.size)} · ${(p.words || 0).toLocaleString()} words extracted`;

  if (job.state === 'complete' && t) {
    const kgMs = t.knowledgeGraphMs || (t.conceptExtractionMs || 0) + (t.graphValidationMs || 0) || t.conceptExtractionMs;
    const reportChip = t.reportGenerationMs
      ? `<span class="timing-chip">PDF Report: <strong>${formatSec(t.reportGenerationMs)}</strong></span>`
      : `<span class="timing-chip">Graph &amp; Report: <strong>${formatSec(t.graphGenerationMs)}</strong></span>`;
    els.timingBreakdownRow.hidden = false;
    els.timingBreakdownRow.innerHTML = `
      <span class="timing-chip is-total">Total Processing: <strong>${formatSec(t.totalMs)}</strong></span>
      <span class="timing-chip">PDF Extraction: <strong>${formatSec(t.pdfExtractionMs)}</strong></span>
      <span class="timing-chip">Passage Extraction: <strong>${formatSec(t.passageSelectionMs)}</strong></span>
      <span class="timing-chip">Summarization: <strong>${formatSec(t.summarizationMs)}</strong></span>
      <span class="timing-chip">Knowledge Graph: <strong>${formatSec(kgMs)}</strong></span>
      ${reportChip}
    `;
  } else {
    els.timingBreakdownRow.hidden = true;
  }

  if (job.fewerThanTenNote) {
    els.passageCountNotice.textContent = job.fewerThanTenNote;
    els.passageCountNotice.hidden = false;
  } else {
    els.passageCountNotice.hidden = true;
  }

  els.kpiPaper.textContent = m.uploadedPaper || '—';
  els.kpiPaper.title = m.uploadedPaper || '';
  els.kpiPaperSub.textContent = p.status === 'extracted' ? formatBytes(p.size) : p.status;

  els.kpiPages.textContent = String(m.pagesExtracted);
  els.kpiPagesSub.textContent = m.pagesExtracted === 1 ? '1 PDF page' : `${m.pagesExtracted} PDF pages`;

  els.kpiPassages.textContent = String(m.extractedPassages);
  els.kpiPassagesSub.textContent =
    m.totalCandidatePassages > m.extractedPassages
      ? `Top ${m.extractedPassages} of ${m.totalCandidatePassages} paragraphs`
      : 'Verified source passages';

  els.kpiSummaries.textContent = String(m.generatedSummaries);
  els.kpiSummariesSub.textContent = `${m.generatedSummaries}/${m.extractedPassages} completed`;

  els.kpiConcepts.textContent = String(m.uniqueConcepts);
  els.kpiConceptsSub.textContent = job.graph
    ? `${job.graph.stats.multiPassageNodes} recurring across passages`
    : 'Pending graph';

  els.kpiRelations.textContent = String(m.meaningfulRelationships);
}

// ---- Section D: Simplified Research Knowledge Graph (Visual Centrepiece) --------------------

function buildStructuredDiagramLayout(graph) {
  const nodes = graph.nodes;
  const edges = graph.edges;

  const neighbors = new Map(nodes.map((n) => [n.id, []]));
  const outDeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) {
    neighbors.get(e.source)?.push(e.target);
    neighbors.get(e.target)?.push(e.source);
    outDeg.set(e.source, (outDeg.get(e.source) || 0) + 1);
  }

  const byCat = {
    domain: [],
    topic: [],
    methodology: [],
    dataset: [],
    setup: [],
    metrics: [],
    finding: [],
  };
  for (const n of nodes) {
    (byCat[n.category] || byCat.topic).push(n);
  }

  const chunkBalanced = (items, maxPerRow = 5) => {
    if (!items.length) return [];
    if (items.length <= maxPerRow) return [items];
    const numRows = Math.ceil(items.length / maxPerRow);
    const baseSize = Math.ceil(items.length / numRows);
    const out = [];
    for (let i = 0; i < items.length; i += baseSize) {
      out.push(items.slice(i, i + baseSize));
    }
    return out;
  };

  const rows = [];

  // Research Flow Tiers (only includes categories actually supported by the uploaded paper):
  // 1. Research Domain
  if (byCat.domain.length) rows.push(...chunkBalanced(byCat.domain, 4));
  // 2. Research Problem / Topic
  if (byCat.topic.length) rows.push(...chunkBalanced(byCat.topic, 4));

  // 3. Methodology / Models (separate primary hub below baseline/sub-methods when peer links exist)
  if (byCat.methodology.length >= 3) {
    const sortedMeth = [...byCat.methodology].sort(
      (a, b) => (outDeg.get(b.id) || 0) + b.degree - ((outDeg.get(a.id) || 0) + a.degree),
    );
    const hub = sortedMeth[0];
    const others = sortedMeth.slice(1);
    const hasPeerEdges = edges.some(
      (e) =>
        (e.source === hub.id && others.some((o) => o.id === e.target)) ||
        (e.target === hub.id && others.some((o) => o.id === e.source)),
    );
    if (hasPeerEdges) {
      rows.push(...chunkBalanced(others, 4));
      rows.push([hub]);
    } else {
      rows.push(...chunkBalanced(sortedMeth, 4));
    }
  } else if (byCat.methodology.length) {
    rows.push(byCat.methodology);
  }

  // 4. Dataset & Experimental Setup
  const dataAndSetup = [...byCat.dataset, ...byCat.setup];
  if (dataAndSetup.length) rows.push(...chunkBalanced(dataAndSetup, 5));

  // 5. Evaluation Metrics
  if (byCat.metrics.length) rows.push(...chunkBalanced(byCat.metrics, 5));

  // 6. Key Findings
  if (byCat.finding.length) rows.push(...chunkBalanced(byCat.finding, 5));

  // Barycenter ordering to minimize crossing arrows
  const xRank = new Map();
  const updateRanks = () => {
    rows.forEach((row) => {
      const mid = (row.length - 1) / 2;
      row.forEach((n, idx) => xRank.set(n.id, idx - mid));
    });
  };
  updateRanks();

  const avgRank = (id) => {
    const nb = neighbors.get(id) || [];
    if (!nb.length) return xRank.get(id) || 0;
    return nb.reduce((s, other) => s + (xRank.get(other) ?? 0), 0) / nb.length;
  };

  for (let pass = 0; pass < 4; pass++) {
    for (let r = 1; r < rows.length; r++) {
      rows[r].sort((a, b) => avgRank(a.id) - avgRank(b.id));
      updateRanks();
    }
    for (let r = rows.length - 2; r >= 0; r--) {
      rows[r].sort((a, b) => avgRank(a.id) - avgRank(b.id));
      updateRanks();
    }
  }

  const stepX = 282;
  const stepY = 128;
  const positions = new Map();

  rows.forEach((row, rIdx) => {
    const mid = (row.length - 1) / 2;
    row.forEach((n, cIdx) => {
      positions.set(n.id, {
        x: (cIdx - mid) * stepX,
        y: rIdx * stepY,
      });
    });
  });

  // Exact node-boundary intersection matching Cytoscape's 190x48 rounded rectangle endpoints
  const rectIntersect = (c, tgt) => {
    const vx = tgt.x - c.x;
    const vy = tgt.y - c.y;
    if (!vx && !vy) return c;
    const scale = Math.min(95 / (Math.abs(vx) || 1e-6), 24 / (Math.abs(vy) || 1e-6), 1);
    return { x: c.x + vx * scale, y: c.y + vy * scale };
  };

  const placedMidpoints = [];
  const edgeStyles = new Map();
  const sampleTs = [0.16, 0.28, 0.4, 0.5, 0.6, 0.72, 0.84];

  for (const e of edges) {
    const p1 = positions.get(e.source);
    const p2 = positions.get(e.target);
    if (!p1 || !p2) continue;

    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;

    const candidates = [0, -90, 90, -148, 148, -215, 215, -285, 285, -360, 360];
    let bestDist = 0;
    let bestPenalty = Infinity;
    const denseTs = [0.12, 0.24, 0.36, 0.5, 0.64, 0.76, 0.88];

    for (const dist of candidates) {
      const ctrl = {
        x: (p1.x + p2.x) / 2 + nx * dist,
        y: (p1.y + p2.y) / 2 + ny * dist,
      };
      const sPt = rectIntersect(p1, ctrl);
      const ePt = rectIntersect(p2, ctrl);
      const mx = 0.25 * sPt.x + 0.5 * ctrl.x + 0.25 * ePt.x;
      const my = 0.25 * sPt.y + 0.5 * ctrl.y + 0.25 * ePt.y;

      let penalty = Math.abs(dist) * 0.05;

      // Penalize curve stroke or label pill touching ANY intermediate 190x48 node box
      for (const other of nodes) {
        if (other.id === e.source || other.id === e.target) continue;
        const op = positions.get(other.id);
        if (Math.abs(mx - op.x) < 124 && Math.abs(my - op.y) < 34) {
          penalty += 1600;
        }
        for (const t of denseTs) {
          const omt = 1 - t;
          const bx = omt * omt * sPt.x + 2 * omt * t * ctrl.x + t * t * ePt.x;
          const by = omt * omt * sPt.y + 2 * omt * t * ctrl.y + t * t * ePt.y;
          if (Math.abs(bx - op.x) < 103 && Math.abs(by - op.y) < 30) {
            penalty += 1200;
          }
        }
      }

      // Penalize overlapping an already-placed relationship label
      for (const pm of placedMidpoints) {
        if (Math.abs(mx - pm.x) < 108 && Math.abs(my - pm.y) < 28) penalty += 900;
      }

      if (penalty < bestPenalty) {
        bestPenalty = penalty;
        bestDist = dist;
        if (penalty < 10) break;
      }
    }

    const finalCtrl = {
      x: (p1.x + p2.x) / 2 + nx * bestDist,
      y: (p1.y + p2.y) / 2 + ny * bestDist,
    };
    const finalSPt = rectIntersect(p1, finalCtrl);
    const finalEPt = rectIntersect(p2, finalCtrl);
    placedMidpoints.push({
      x: 0.25 * finalSPt.x + 0.5 * finalCtrl.x + 0.25 * finalEPt.x,
      y: 0.25 * finalSPt.y + 0.5 * finalCtrl.y + 0.25 * finalEPt.y,
    });

    edgeStyles.set(e.id, {
      curveStyle: bestDist === 0 ? 'bezier' : 'unbundled-bezier',
      cpDist: bestDist,
    });
  }

  return { positions, edgeStyles, rowCount: rows.length };
}

/**
 * Adapts container height to the graph's natural proportions (avoiding excessive empty space)
 * and automatically scales & centers all nodes and relationship labels across any screen size.
 */
function fitDiagramToContainer() {
  if (!state.cy) return;

  const eles = state.cy.elements();
  if (!eles.length) return;

  const bb = eles.boundingBox({ includeNodes: true, includeLabels: true, includeEdges: true });
  if (bb.w <= 0 || bb.h <= 0) return;

  const containerW = els.cyStage.clientWidth || 1200;
  const padX = containerW < 640 ? 22 : 42;
  const padY = containerW < 640 ? 24 : 34;

  // Choose a balanced stage height proportional to the graph so there is no excessive vertical whitespace
  const idealScale = clamp((containerW - padX * 2) / bb.w, 0.42, 1.05);
  const desiredH = Math.round(bb.h * idealScale + padY * 2);
  const minH = containerW < 640 ? 340 : 410;
  const maxH = containerW < 640 ? 500 : 660;
  els.cyStage.style.height = `${clamp(desiredH, minH, maxH)}px`;

  state.cy.resize();

  const w = state.cy.width();
  const h = state.cy.height();
  if (w <= 0 || h <= 0) return;

  const availW = Math.max(100, w - padX * 2);
  const availH = Math.max(100, h - padY * 2);
  const zoom = clamp(Math.min(availW / bb.w, availH / bb.h), 0.34, 1.08);

  const cx = bb.x1 + bb.w / 2;
  const cy = bb.y1 + bb.h / 2;

  state.cy.viewport({
    zoom,
    pan: {
      x: w / 2 - cx * zoom,
      y: h / 2 - cy * zoom,
    },
  });
}

function renderSupportedCategoryLegend(graph) {
  const present = new Set(graph.nodes.map((n) => n.category));
  const order = ['domain', 'topic', 'methodology', 'dataset', 'setup', 'metrics', 'finding'];
  els.graphLegend.innerHTML = order
    .filter((cat) => present.has(cat))
    .map((cat) => {
      const meta = CATEGORY_META[cat];
      return `
        <span class="legend-pill">
          <span class="legend-swatch" style="background:${meta.fill};border:2px solid ${meta.border}"></span>
          ${escapeHtml(meta.label)}
        </span>`;
    })
    .join('');
}

function initAcademicDiagramGraph(graph) {
  if (state.cy) {
    state.cy.destroy();
    state.cy = null;
  }

  const s = graph.stats;
  els.graphNote.textContent =
    `Simplified to ${s.nodes} core research concepts and ${s.edges} evidence-supported directional relationships extracted from the summarized passages.`;

  renderSupportedCategoryLegend(graph);
  if (!graph.nodes.length) return;

  const { positions, edgeStyles } = buildStructuredDiagramLayout(graph);

  const elements = [
    ...graph.nodes.map((n) => {
      const meta = CATEGORY_META[n.category] || CATEGORY_META.topic;
      const pos = positions.get(n.id) || { x: 0, y: 0 };
      return {
        group: 'nodes',
        position: pos,
        data: {
          id: n.id,
          category: n.category,
          label: shortText(n.label, 36),
          fill: meta.fill,
          border: meta.border,
          recurrent: n.recurrent ? 'yes' : 'no',
        },
      };
    }),
    ...graph.edges.map((e) => {
      const st = edgeStyles.get(e.id) || { curveStyle: 'bezier', cpDist: 0 };
      return {
        group: 'edges',
        data: {
          id: e.id,
          source: e.source,
          target: e.target,
          label: e.label,
          curveStyle: st.curveStyle,
          cpDist: st.cpDist,
        },
      };
    }),
  ];

  state.cy = window.cytoscape({
    container: els.cyContainer,
    elements,
    layout: { name: 'preset' },
    userZoomingEnabled: false,
    userPanningEnabled: false,
    boxSelectionEnabled: false,
    autoungrabify: true,
    style: [
      {
        selector: 'node',
        style: {
          shape: 'round-rectangle',
          width: 190,
          height: 48,
          'background-color': 'data(fill)',
          'border-width': 2,
          'border-color': 'data(border)',
          label: 'data(label)',
          'font-family': 'Inter, Segoe UI, system-ui, sans-serif',
          'font-size': 12.5,
          'font-weight': 700,
          color: '#f8fafc',
          'text-valign': 'center',
          'text-halign': 'center',
          'text-wrap': 'wrap',
          'text-max-width': 170,
        },
      },
      {
        selector: 'node[recurrent = "yes"]',
        style: {
          'border-width': 2.6,
        },
      },
      {
        selector: 'edge',
        style: {
          width: 2.1,
          'line-color': '#5b76a8',
          'target-arrow-color': '#7dd3fc',
          'target-arrow-shape': 'triangle',
          'arrow-scale': 1.22,
          'curve-style': 'data(curveStyle)',
          'edge-distances': 'node-position',
          'control-point-distances': 'data(cpDist)',
          'control-point-weights': 0.5,
          label: 'data(label)',
          'font-family': 'Inter, Segoe UI, sans-serif',
          'font-size': 10.5,
          'font-weight': 600,
          color: '#e2e8f0',
          'text-background-color': '#0b1328',
          'text-background-opacity': 0.95,
          'text-background-padding': 3.5,
          'text-background-shape': 'roundrectangle',
          'text-border-width': 1,
          'text-border-color': '#233256',
          'text-border-opacity': 0.9,
        },
      },
      {
        selector: 'node.is-active, node:selected',
        style: {
          'border-color': '#22d3ee',
          'border-width': 3.2,
          'overlay-color': '#22d3ee',
          'overlay-padding': 6,
          'overlay-opacity': 0.18,
          'z-index': 25,
        },
      },
      {
        selector: 'edge.is-active, edge:selected',
        style: {
          'line-color': '#22d3ee',
          'target-arrow-color': '#22d3ee',
          color: '#ecfeff',
          width: 3,
          'z-index': 22,
        },
      },
      {
        selector: '.is-dimmed',
        style: {
          opacity: 0.22,
        },
      },
    ],
  });

  state.cy.on('tap', 'node', (ev) => selectGraphNode(ev.target.id()));
  state.cy.on('tap', 'edge', (ev) => selectGraphEdge(ev.target.id()));
  state.cy.on('tap', (ev) => {
    if (ev.target === state.cy) clearGraphFocus();
  });

  fitDiagramToContainer();
}

function clearGraphFocus() {
  if (state.cy) state.cy.elements().removeClass('is-active is-dimmed').unselect();
  if (state.job?.graph) renderInspectorOverview(state.job.graph);
}

function selectGraphNode(nodeId) {
  const g = state.job?.graph;
  const node = g?.nodes.find((n) => n.id === nodeId);
  if (!node || !state.cy) return;

  const cyNode = state.cy.getElementById(nodeId);
  state.cy.elements().removeClass('is-active is-dimmed').unselect();
  const hood = cyNode.closedNeighborhood();
  state.cy.elements().not(hood).addClass('is-dimmed');
  cyNode.addClass('is-active');
  cyNode.connectedEdges().addClass('is-active');

  renderNodeInspector(node, g);
}

function selectGraphEdge(edgeId) {
  const g = state.job?.graph;
  const edge = g?.edges.find((e) => e.id === edgeId);
  if (!edge || !state.cy) return;

  const cyEdge = state.cy.getElementById(edgeId);
  state.cy.elements().removeClass('is-active is-dimmed').unselect();
  const focus = cyEdge.union(cyEdge.connectedNodes());
  state.cy.elements().not(focus).addClass('is-dimmed');
  focus.addClass('is-active');

  renderEdgeInspector(edge, g);
}

function renderInspectorOverview(graph) {
  const conceptChips = graph.nodes
    .map(
      (n) => `
      <button type="button" class="insp-chip-btn" data-node-id="${escapeHtml(n.id)}">
        <span class="cat-dot cat-${escapeHtml(n.category)}"></span>
        <span>${escapeHtml(n.label)}</span>
        <span class="page-pill">p.${escapeHtml(n.pages.join(','))}</span>
      </button>`,
    )
    .join('');

  const relChips = graph.edges
    .map((e) => {
      const src = graph.nodes.find((n) => n.id === e.source);
      const tgt = graph.nodes.find((n) => n.id === e.target);
      return `
        <button type="button" class="insp-chip-btn" data-edge-id="${escapeHtml(e.id)}">
          <span>${escapeHtml(src?.label || e.source)} <span class="rel-arrow">→ ${escapeHtml(e.label)} →</span> ${escapeHtml(tgt?.label || e.target)}</span>
          <span class="page-pill">p.${escapeHtml(e.pages.join(','))}</span>
        </button>`;
    })
    .join('');

  els.inspector.innerHTML = `
    <div>
      <span class="eyebrow">Graph Evidence Inspector</span>
      <h3 class="insp-title">Inspect Concepts &amp; Supported Relationships</h3>
      <p class="section-subtitle">
        Click any concept block or directional arrow in the graph above — or choose an item below — to view its explanation, supporting passage IDs, exact PDF page numbers, and verbatim original text.
      </p>
      <div class="insp-heading" style="margin-top:0.85rem">Research Concepts (${graph.nodes.length})</div>
      <div class="overview-chip-grid">${conceptChips}</div>
      <div class="insp-heading" style="margin-top:0.9rem">Supported Relationships (${graph.edges.length})</div>
      <div class="overview-chip-grid">${relChips}</div>
    </div>
  `;

  els.inspector.querySelectorAll('[data-node-id]').forEach((btn) => {
    btn.addEventListener('click', () => selectGraphNode(btn.dataset.nodeId));
  });
  els.inspector.querySelectorAll('[data-edge-id]').forEach((btn) => {
    btn.addEventListener('click', () => selectGraphEdge(btn.dataset.edgeId));
  });
}

function renderNodeInspector(node, graph) {
  const meta = CATEGORY_META[node.category] || CATEGORY_META.topic;
  const rels = graph.edges.filter((e) => e.source === node.id || e.target === node.id);

  const relsHtml = rels
    .map((e) => {
      const otherId = e.source === node.id ? e.target : e.source;
      const other = graph.nodes.find((n) => n.id === otherId);
      const labelHtml =
        e.source === node.id
          ? `<span class="rel-arrow">${escapeHtml(e.label)} →</span> ${escapeHtml(other?.label || otherId)}`
          : `${escapeHtml(other?.label || otherId)} <span class="rel-arrow">→ ${escapeHtml(e.label)}</span>`;
      return `
        <button type="button" class="insp-chip-btn" data-edge-id="${escapeHtml(e.id)}">
          <span>${labelHtml}</span>
          <span class="page-pill">${escapeHtml(e.passageIds.join(', '))}</span>
        </button>`;
    })
    .join('');

  const sourcesHtml = node.sources
    .map(
      (s) => `
      <li class="source-box">
        <div class="source-meta-row">
          <button type="button" class="source-jump-btn" data-jump-passage="${escapeHtml(s.passageId)}">
            Passage ${escapeHtml(s.passageId)} · ${escapeHtml(s.section)}
          </button>
          <span class="page-pill">Page ${s.page}</span>
        </div>
        ${s.formattingWarning ? `<span class="format-warn-pill">${escapeHtml(s.formattingWarning)}</span>` : ''}
        <div class="source-excerpt">“${escapeHtml(s.evidence)}”</div>
      </li>`,
    )
    .join('');

  els.inspector.innerHTML = `
    <div class="evidence-grid">
      <div>
        <div class="insp-top">
          <span class="entity-kind-pill kind-concept">Concept</span>
          <span class="cat-badge badge-${escapeHtml(node.category)}">${escapeHtml(meta.label)}</span>
          <span class="page-pill">Passage${node.passageIds.length === 1 ? '' : 's'} ${escapeHtml(node.passageIds.join(', '))}</span>
          <span class="page-pill">Page${node.pages.length === 1 ? '' : 's'} ${escapeHtml(node.pages.join(', '))}</span>
          <button type="button" class="link-clear" id="insp-clear-btn">All Concepts &amp; Links</button>
        </div>
        <h3 class="insp-title">${escapeHtml(node.label)}</h3>
        ${node.explanation ? `<div class="insp-explanation">${escapeHtml(node.explanation)}</div>` : ''}
        <div class="insp-heading">Connected Relationships (${rels.length})</div>
        <div class="overview-chip-grid" style="margin-top:0.35rem">${relsHtml || '<span class="section-subtitle">None</span>'}</div>
      </div>
      <div>
        <div class="insp-heading">Original Supporting Text (${node.sources.length})</div>
        <ul class="insp-list">${sourcesHtml}</ul>
      </div>
    </div>
  `;

  $('insp-clear-btn')?.addEventListener('click', clearGraphFocus);
  bindInspectorNavigation();
}

function renderEdgeInspector(edge, graph) {
  const src = graph.nodes.find((n) => n.id === edge.source);
  const tgt = graph.nodes.find((n) => n.id === edge.target);

  const sourcesHtml = edge.sources
    .map(
      (s) => `
      <li class="source-box">
        <div class="source-meta-row">
          <button type="button" class="source-jump-btn" data-jump-passage="${escapeHtml(s.passageId)}">
            Passage ${escapeHtml(s.passageId)} · ${escapeHtml(s.section)}
          </button>
          <span class="page-pill">Page ${s.page}</span>
        </div>
        ${s.formattingWarning ? `<span class="format-warn-pill">${escapeHtml(s.formattingWarning)}</span>` : ''}
        <div class="source-excerpt">“${escapeHtml(s.evidence)}”</div>
      </li>`,
    )
    .join('');

  els.inspector.innerHTML = `
    <div class="evidence-grid">
      <div>
        <div class="insp-top">
          <span class="entity-kind-pill kind-relationship">Relationship</span>
          <span class="page-pill">Passage${edge.passageIds.length === 1 ? '' : 's'} ${escapeHtml(edge.passageIds.join(', '))}</span>
          <span class="page-pill">Page${edge.pages.length === 1 ? '' : 's'} ${escapeHtml(edge.pages.join(', '))}</span>
          <button type="button" class="link-clear" id="insp-clear-btn">All Concepts &amp; Links</button>
        </div>
        <h3 class="insp-title">
          ${escapeHtml(src?.label || edge.source)}
          <span class="rel-arrow"> — ${escapeHtml(edge.label)} → </span>
          ${escapeHtml(tgt?.label || edge.target)}
        </h3>
        ${edge.explanation ? `<div class="insp-explanation">${escapeHtml(edge.explanation)}</div>` : ''}
      </div>
      <div>
        <div class="insp-heading">Original Supporting Text (${edge.sources.length})</div>
        <ul class="insp-list">${sourcesHtml}</ul>
      </div>
    </div>
  `;

  $('insp-clear-btn')?.addEventListener('click', clearGraphFocus);
  bindInspectorNavigation();
}

function bindInspectorNavigation() {
  els.inspector.querySelectorAll('[data-edge-id]').forEach((btn) => {
    btn.addEventListener('click', () => selectGraphEdge(btn.dataset.edgeId));
  });
  els.inspector.querySelectorAll('[data-jump-passage]').forEach((btn) => {
    btn.addEventListener('click', () => jumpToPassageCard(btn.dataset.jumpPassage));
  });
}

function jumpToPassageCard(passageId) {
  els.sectionFilterSelect.value = '';
  els.passageSearch.value = '';
  renderPassageCards();

  const card = document.getElementById(`passage-card-${passageId}`);
  if (!card) return;
  document.querySelectorAll('.passage-card.is-highlighted').forEach((el) => el.classList.remove('is-highlighted'));
  card.classList.add('is-highlighted');
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

// ---- Section E: Side-by-Side Original Passage & Individual Summary Cards --------------------

function populateSectionFilter(job) {
  const prev = els.sectionFilterSelect.value;
  const sections = [...new Set(job.passages.map((p) => p.section))];
  els.sectionFilterSelect.innerHTML =
    `<option value="">All Sections (${job.passages.length})</option>` +
    sections.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  if (sections.includes(prev)) els.sectionFilterSelect.value = prev;
}

function renderPassageCards() {
  const job = state.job;
  if (!job) return;

  const m = job.metrics;
  const p = job.paper;
  els.summariesSubtitle.textContent =
    `${p.title || p.filename} (${p.filename}) · ${m.extractedPassages} passages · ${m.generatedSummaries} individual summaries`;

  const secFilter = els.sectionFilterSelect.value;
  const query = els.passageSearch.value.trim().toLowerCase();

  const filtered = job.passages.filter((item) => {
    if (secFilter && item.section !== secFilter) return false;
    if (!query) return true;
    const hay = `${item.id} ${item.section} ${item.focusAspect || ''} p.${item.page} ${item.summary || ''} ${item.text}`.toLowerCase();
    return hay.includes(query);
  });

  if (!filtered.length) {
    els.passagesGrid.innerHTML = `<p class="section-subtitle">No passages match the selected section or search filter.</p>`;
    return;
  }

  els.passagesGrid.innerHTML = filtered
    .map((item) => {
      const linkedNodes = state.job.graph ? state.job.graph.nodes.filter((n) => n.passageIds.includes(item.id)) : [];

      const summaryBox = item.summary
        ? `
          <div class="ai-summary-box">
            <div class="col-heading">Individual Summary${item.focusAspect ? ` · ${escapeHtml(item.focusAspect)}` : ''}</div>
            <p class="ai-summary-text">${escapeHtml(item.summary)}</p>
          </div>`
        : `
          <div class="ai-pending-box">
            Individual summary pending — click Retry Failed Step above to resume.
          </div>`;

      const conceptsHtml = linkedNodes.length
        ? `
          <div class="concept-pills">
            ${linkedNodes
              .map(
                (n) => `
                <button type="button" class="concept-pill" data-focus-node="${escapeHtml(n.id)}" title="Highlight in knowledge graph">
                  <span class="cat-dot cat-${escapeHtml(n.category)}"></span>
                  ${escapeHtml(shortText(n.label, 34))}
                </button>`,
              )
              .join('')}
          </div>`
        : '';

      return `
        <article id="passage-card-${escapeHtml(item.id)}" class="glass-card passage-card">
          <div class="passage-head">
            <div class="passage-head-left">
              <span class="id-badge">${escapeHtml(item.id)}</span>
              <span class="section-pill">${escapeHtml(item.section)}</span>
              ${item.formattingWarning ? `<span class="format-warn-pill" title="${escapeHtml(item.formattingWarning)}">Verify PDF Formatting</span>` : ''}
            </div>
            <div class="passage-head-right">
              <span class="word-meta">${item.words} words</span>
              <span class="page-pill">Page ${item.page}</span>
            </div>
          </div>

          <div class="passage-split">
            <div class="original-passage-box">
              <div class="col-heading">Original Passage</div>
              <p class="original-passage-text">${escapeHtml(item.text)}</p>
            </div>
            <div class="ai-summary-col">
              ${summaryBox}
              ${conceptsHtml}
            </div>
          </div>
        </article>`;
    })
    .join('');

  els.passagesGrid.querySelectorAll('[data-focus-node]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('section-graph')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      selectGraphNode(btn.dataset.focusNode);
    });
  });
}

// ---- Section F: Persistent Per-User Research History ----------------------------------------

function formatTimestamp(isoOrMs) {
  if (!isoOrMs) return '';
  const d = new Date(isoOrMs);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function showHistoryAlert(msg) {
  if (!els.historyAlert) return;
  els.historyAlert.textContent = msg;
  els.historyAlert.hidden = !msg;
}

async function loadHistory() {
  if (!state.user || !els.historyList) {
    state.history = [];
    renderHistoryList();
    return;
  }

  try {
    const res = await fetch('/api/history');
    if (res.status === 401) {
      state.user = null;
      state.history = [];
      renderAuthUI();
      renderHistoryList();
      return;
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not load research history.');
    showHistoryAlert('');
    state.history = Array.isArray(data.items) ? data.items : [];
    renderHistoryList();
  } catch (err) {
    showHistoryAlert(err.message);
  }
}

function renderHistoryList() {
  if (!els.historyList || !els.historyEmpty) return;

  const count = state.history.length;
  if (els.historyNavBtn) {
    els.historyNavBtn.textContent = count > 0 ? `Research History (${count})` : 'Research History';
  }

  if (count === 0) {
    els.historyEmpty.hidden = false;
    els.historyList.hidden = true;
    els.historyList.innerHTML = '';
    return;
  }

  els.historyEmpty.hidden = true;
  els.historyList.hidden = false;
  const activeId = state.job?.id || '';

  els.historyList.innerHTML = state.history
    .map((item) => {
      const isCurrent = item.id === activeId;
      let statusBadge = `<span class="pill-status pill-ready">Complete</span>`;
      if (item.state === 'running') {
        statusBadge = `<span class="pill-status pill-active">In Progress</span>`;
      } else if (item.state === 'ai_incomplete') {
        statusBadge = `<span class="pill-status pill-warn">Interrupted · Retryable</span>`;
      } else if (item.state === 'failed') {
        statusBadge = `<span class="pill-status pill-err">Failed</span>`;
      }

      const activeBadge = isCurrent ? `<span class="pill-status pill-active">Currently Viewing</span>` : '';
      const when = formatTimestamp(item.completedAt || item.createdAt);
      const metricsParts = [];
      if (item.pages > 0) metricsParts.push(`${item.pages} pages`);
      if (item.extractedPassages > 0) metricsParts.push(`${item.extractedPassages} passages`);
      if (item.generatedSummaries > 0) metricsParts.push(`${item.generatedSummaries} summaries`);
      if (item.uniqueConcepts > 0) metricsParts.push(`${item.uniqueConcepts} concepts`);
      if (item.meaningfulRelationships > 0) metricsParts.push(`${item.meaningfulRelationships} relationships`);

      const openLabel =
        item.state === 'complete'
          ? isCurrent
            ? 'Viewing'
            : 'Open Analysis'
          : item.state === 'ai_incomplete'
            ? 'Open & Resume'
            : 'View Status';

      return `
        <article class="history-item${isCurrent ? ' is-active' : ''}" data-history-id="${escapeHtml(item.id)}">
          <div class="history-info">
            <div class="history-title-row">
              <span class="history-title">${escapeHtml(item.title || item.filename)}</span>
              ${statusBadge}
              ${activeBadge}
            </div>
            <div class="history-meta">
              <span>${escapeHtml(item.filename)} (${formatBytes(item.fileSize)})</span>
              ${metricsParts.length ? `<span>${escapeHtml(metricsParts.join(' · '))}</span>` : ''}
              ${when ? `<span>${escapeHtml(when)}</span>` : ''}
            </div>
            ${item.error && item.state !== 'complete' ? `<div class="history-error-note">${escapeHtml(item.error)}</div>` : ''}
          </div>
          <div class="history-actions">
            <button type="button" class="btn btn-primary btn-sm" data-open-history="${escapeHtml(item.id)}">
              ${escapeHtml(openLabel)}
            </button>
            ${
              item.reportDownloadUrl
                ? `<a href="${escapeHtml(item.reportDownloadUrl)}" class="btn btn-outline btn-sm" download>PDF Report</a>`
                : ''
            }
            ${
              item.paperDownloadUrl
                ? `<a href="${escapeHtml(item.paperDownloadUrl)}" class="btn btn-ghost btn-sm" download>Original PDF</a>`
                : ''
            }
            ${
              item.state !== 'running'
                ? `<button type="button" class="btn btn-ghost btn-sm" data-delete-history="${escapeHtml(item.id)}" title="Remove from history">Remove</button>`
                : ''
            }
          </div>
        </article>`;
    })
    .join('');

  els.historyList.querySelectorAll('[data-open-history]').forEach((btn) => {
    btn.addEventListener('click', () => openSavedAnalysis(btn.dataset.openHistory));
  });
  els.historyList.querySelectorAll('[data-delete-history]').forEach((btn) => {
    btn.addEventListener('click', () => deleteHistoryItem(btn.dataset.deleteHistory));
  });
}

async function openSavedAnalysis(analysisId, { replaceUrl = false } = {}) {
  if (!analysisId) return;
  clearTimeout(state.pollTimer);
  showHistoryAlert('');

  try {
    const res = await fetch(`/api/history/${encodeURIComponent(analysisId)}`);
    if (res.status === 401) {
      state.user = null;
      renderAuthUI();
      requestAnalyzerAccess();
      return;
    }
    const data = await res.json();
    if (!res.ok) {
      if (replaceUrl) {
        window.history.replaceState({}, '', '/analyzer');
      } else {
        showHistoryAlert(data.error || 'Saved analysis could not be opened.');
      }
      return;
    }

    state.job = data;
    state.renderedGraphJobId = null;
    els.sectionUpload.hidden = true;
    els.newSessionBtn.hidden = false;

    const targetUrl = `/analyzer?analysis=${encodeURIComponent(data.id)}`;
    if (replaceUrl) window.history.replaceState({}, '', targetUrl);
    else window.history.pushState({}, '', targetUrl);

    renderJobState(data);
    window.scrollTo({ top: 0, behavior: 'smooth' });

    if (data.state === 'running') {
      schedulePoll(data.id);
    }
  } catch (err) {
    showHistoryAlert(`Unable to open saved analysis: ${err.message}`);
  }
}

async function deleteHistoryItem(analysisId) {
  if (!analysisId) return;
  showHistoryAlert('');
  try {
    const res = await fetch(`/api/history/${encodeURIComponent(analysisId)}`, { method: 'DELETE' });
    if (res.status === 401) {
      state.user = null;
      renderAuthUI();
      requestAnalyzerAccess();
      return;
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to remove saved analysis.');

    if (state.job?.id === analysisId) {
      resetWorkspaceForNewPaper(false);
    }
    await loadHistory();
  } catch (err) {
    showHistoryAlert(err.message);
  }
}

init();
