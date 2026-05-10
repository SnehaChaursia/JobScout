/* ═══════════════════════════════════════════════════════
   JobScout — Frontend App Logic
   Anakin Hackathon 2026
═══════════════════════════════════════════════════════ */

// Use same-origin API when frontend + backend are hosted together
const API = (window.location.origin || '') + '';
let allJobs = [];
/** Per-list job arrays so card index matches Details/Match (fixes AI Search tab bug) */
const jobLists = { jobsList: [], agenticJobs: [], freshJobs: [] };
let selectedJob = null;
let resumeText = '';
let savedResumes = [];
let selectedResumeId = null;

function normalizeCompanyInput(value) {
    return String(value || '').trim().replace(/\s+/g, ' ');
}

function isCompanyUrl(value) {
    const v = normalizeCompanyInput(value);
    return /^https?:\/\//i.test(v) || /^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(v);
}

function companyIntelPayload(value) {
    const cleaned = normalizeCompanyInput(value);
    return isCompanyUrl(cleaned) ? { companyUrl: cleaned } : { companyName: cleaned };
}

// ── Boot ──────────────────────────────────────────────────
async function boot() {
    loadResumeFromStorage();
    const h = await apiFetch('/api/health');
    const isLive = h?.mode === 'live';
    const dot = document.getElementById('modeDot');
    const modeText = document.getElementById('modeText');
    if (dot && modeText) {
        dot.className = isLive ? 'mode-dot' : 'mode-dot demo';
        modeText.textContent = isLive ? 'Anakin · live search' : 'Offline — set ANAKIN_API_KEY';
    }
    markFeature('search-api');
    await loadInitialJobs();
}

async function loadInitialJobs() {
    showLoading('searchLoading');
    const data = await apiFetch('/api/discover', 'POST', { site: 'naukri.com', role: 'software engineer' });
    hideLoading('searchLoading');
    if (data?.error) {
        toast(data.error, 'error');
        allJobs = [];
        jobLists.jobsList = [];
        renderJobs([], 'jobsList', data.error);
        updateStats([]);
        return;
    }
    allJobs = normalizeJobs(data?.jobs || []);
    jobLists.jobsList = allJobs;
    renderJobs(allJobs);
    updateStats(allJobs);
}

// ── API Helper ────────────────────────────────────────────
async function apiFetch(path, method = 'GET', body = null) {
    try {
        const opts = { method, headers: { 'Content-Type': 'application/json' } };
        if (body) opts.body = JSON.stringify(body);
        const r = await fetch(API + path, opts);
        const text = await r.text();
        let json;
        try {
            json = text ? JSON.parse(text) : {};
        } catch {
            json = { error: text || 'Invalid JSON response' };
        }
        if (!r.ok) {
            return {
                ...json,
                error: json.error || `${r.status} ${r.statusText}`
            };
        }
        return json;
    } catch (err) {
        return { error: err.message || 'Network error' };
    }
}

async function apiUpload(path, formData) {
    try {
        const r = await fetch(API + path, { method: 'POST', body: formData });
        const text = await r.text();
        let json;
        try {
            json = text ? JSON.parse(text) : {};
        } catch {
            json = { error: text || 'Invalid JSON response' };
        }
        if (!r.ok) {
            return {
                ...json,
                error: json.error || `${r.status} ${r.statusText}`
            };
        }
        return json;
    } catch (err) {
        return { error: err.message || 'Network error' };
    }
}

// ── Toast ─────────────────────────────────────────────────
function escapeHtml(str) {
    if (!str) return '';
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
}

function jsString(value) {
    return JSON.stringify(String(value || ''));
}

function toast(msg, type = 'info') {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    const icons = { success: '✓', error: '✕', info: 'ℹ' };
    el.innerHTML = `<span>${icons[type] || 'ℹ'}</span><span>${msg}</span>`;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3500);
}

function renderChipList(items = [], empty = 'Not available') {
    const list = Array.isArray(items) ? items.filter(Boolean) : [];
    if (!list.length) return `<span class="muted-value">${escapeHtml(empty)}</span>`;
    return list.map(item => `<span class="skill-tag">${escapeHtml(String(item))}</span>`).join('');
}

function renderSignalList(items = [], type = 'pro') {
    const list = Array.isArray(items) ? items.filter(Boolean) : [];
    const icon = type === 'pro' ? '✓' : '!';
    const cls = type === 'pro' ? 'pro' : 'con';
    if (!list.length) {
        return `<div class="${cls}-item"><span class="${cls}-icon">${icon}</span>No clear signal found on the scraped pages.</div>`;
    }
    return list.map(item => `<div class="${cls}-item"><span class="${cls}-icon">${icon}</span>${escapeHtml(String(item))}</div>`).join('');
}

function renderCompanyIntelHtml(data = {}, title = 'Company') {
    const label = escapeHtml(title || 'Company');
    const source = data.source_url || '#';
    const sourceLabel = source === '#' ? 'Anakin search' : source;
    return `
    <div class="intel-shell">
      <div class="intel-overview">
        <div>
          <div class="cc-label">Company Intel</div>
          <h3>${label}</h3>
          <p>${escapeHtml(data.summary || data.what_it_does || 'No company summary available.')}</p>
        </div>
        <a href="${escapeHtml(source)}" target="_blank" class="source-link">${escapeHtml(sourceLabel)}</a>
      </div>
      <div class="company-card span-2"><div class="cc-label">What It Does</div><div class="cc-sub">${escapeHtml(data.what_it_does || 'Not clearly stated on the scraped pages.')}</div></div>
      <div class="company-grid">
        <div class="company-card"><div class="cc-label">Industry</div><div class="cc-value">${escapeHtml(data.industry || 'Not clearly stated')}</div></div>
        <div class="company-card"><div class="cc-label">Customers</div><div class="cc-sub">${escapeHtml(data.customers || 'Not clearly stated')}</div></div>
        <div class="company-card"><div class="cc-label">Size</div><div class="cc-value">${escapeHtml(data.size || 'Not publicly stated')}</div></div>
        <div class="company-card"><div class="cc-label">Funding</div><div class="cc-value">${escapeHtml(data.funding || 'Not publicly stated')}</div></div>
      </div>
      <div class="company-card"><div class="cc-label">Products</div><div class="skills-row">${renderChipList(data.products, 'Not clearly listed')}</div></div>
      <div class="company-card"><div class="cc-label">Culture</div><div class="cc-sub">${escapeHtml(data.culture || 'Culture was not explicitly published on the scraped pages.')}</div></div>
      <div class="company-card"><div class="cc-label">Tech Stack</div><div class="skills-row">${renderChipList(data.tech_stack, 'Not published')}</div></div>
      <div class="company-grid">
        <div class="company-card"><div class="cc-label">Pros</div>${renderSignalList(data.pros, 'pro')}</div>
        <div class="company-card"><div class="cc-label">Cons</div>${renderSignalList(data.cons, 'con')}</div>
      </div>
      <div class="match-tip"><strong>Verdict:</strong> ${escapeHtml(data.verdict || 'Use this intel as a starting point and verify details during interviews.')}</div>
    </div>`;
}

// ── Anakin Feature Rail ───────────────────────────────────
function markFeature(id) {
    const el = document.getElementById('feat-' + id);
    if (el) el.classList.add('active');
}

// ── Views ─────────────────────────────────────────────────
function showView(name, btn) {
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
    document.getElementById('view-' + name).classList.add('active');
    if (btn) btn.classList.add('active');
    else {
        const tabs = document.querySelectorAll('.nav-tab');
        const names = ['search', 'fresh', 'company'];
        const idx = names.indexOf(name);
        if (idx !== -1 && tabs[idx]) tabs[idx].classList.add('active');
    }
    if (name === 'fresh' && !document.getElementById('freshJobs').children.length) {
        loadFreshDefault();
    }
}

// ── Normalize ─────────────────────────────────────────────
function hostToSource(url) {
    if (!url || url === '#') return 'other';
    try {
        const h = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
        if (h.includes('linkedin')) return 'linkedin';
        if (h.includes('wellfound') || h.includes('angel.co')) return 'wellfound';
        if (h.includes('naukri')) return 'naukri';
        if (h.includes('glassdoor')) return 'glassdoor';
        if (h.includes('cutshort')) return 'cutshort';
        if (h.includes('instahyre')) return 'instahyre';
        if (h.includes('greenhouse') || h.includes('lever.co')) return 'ats';
        return 'other';
    } catch {
        return 'other';
    }
}

function normalizeJob(j) {
    const url = j.apply_link || j.url || j.link || '#';
    let src = (j.source || '').toLowerCase();
    if (!src || src === 'search') {
        src = hostToSource(url);
    } else {
        if (src.includes('linkedin')) src = 'linkedin';
        else if (src.includes('wellfound') || src.includes('angel')) src = 'wellfound';
        else if (src.includes('naukri')) src = 'naukri';
        else if (src.includes('glassdoor')) src = 'glassdoor';
        else if (src.includes('cutshort')) src = 'cutshort';
        else if (src.includes('instahyre')) src = 'instahyre';
        else if (src.includes('greenhouse') || src.includes('lever')) src = 'ats';
        else src = hostToSource(url);
    }
    return {
        ...j,
        title: j.title || 'Software Engineer',
        company: j.company || 'Company',
        location: j.location || 'India',
        salary: j.salary || 'Competitive',
        skills: Array.isArray(j.skills) ? j.skills : [],
        experience: j.experience || '',
        job_type: j.job_type || 'Full-time',
        posted_date: j.posted_date || '',
        apply_link: url,
        source: src,
        fresh: !!j.fresh,
        snippet: j.snippet || j.description || ''
    };
}
function normalizeJobs(arr) { return (arr || []).map(normalizeJob); }

// ── Stats Update ──────────────────────────────────────────
function updateStats(jobs) {
    const el = id => document.getElementById(id);
    if (el('totalJobs')) el('totalJobs').textContent = jobs.length;
    if (el('statNaukri')) el('statNaukri').textContent = jobs.filter(j => j.source === 'naukri').length;
    if (el('statWellfound')) el('statWellfound').textContent = jobs.filter(j => j.source === 'wellfound').length;
    if (el('statLinkedin')) el('statLinkedin').textContent = jobs.filter(j => j.source === 'linkedin').length;
    if (el('statGlassdoor')) el('statGlassdoor').textContent = jobs.filter(j => j.source === 'glassdoor').length;
    if (el('statOther')) {
        el('statOther').textContent = jobs.filter(j =>
            ['cutshort', 'instahyre', 'ats', 'other'].includes(j.source)).length;
    }
    if (el('statFresh')) el('statFresh').textContent = jobs.filter(j => j.fresh).length;
}

// ── Source Badge ──────────────────────────────────────────
function srcBadge(src) {
    const map = {
        wellfound: 'src-wellfound',
        linkedin: 'src-linkedin',
        naukri: 'src-naukri',
        glassdoor: 'src-glassdoor',
        cutshort: 'src-cutshort',
        instahyre: 'src-instahyre',
        ats: 'src-ats',
        other: 'src-other'
    };
    const cls = map[src] || 'src-default';
    const label = src === 'ats' ? 'ATS' : src;
    return `<span class="source-badge ${cls}">${label}</span>`;
}

// ── Render Jobs ───────────────────────────────────────────
function renderJobs(jobs, containerId = 'jobsList', emptyHint = '') {
    jobLists[containerId] = jobs;
    const el = document.getElementById(containerId);
    if (!el) return;
    if (!jobs.length) {
        const msg = emptyHint || 'No jobs found. Try another search query.';
        el.innerHTML = `<div class="empty"><span class="empty-icon">🔍</span><p>${escapeHtml(msg)}</p></div>`;
        return;
    }
    el.innerHTML = jobs.map((j, i) => {
        const title = escapeHtml(j.title);
        const company = escapeHtml(j.company);
        const location = escapeHtml(j.location);
        const salary = escapeHtml(j.salary);
        const snippet = escapeHtml(j.snippet || '');
        return `
    <div class="job-card" id="jc-${containerId}-${i}">
      <div class="job-top">
        <div>
          <div class="job-title">${title}</div>
          <div class="job-company">${company}${j.location ? ` · ${location}` : ''}</div>
        </div>
        <div class="job-salary">${salary}</div>
      </div>
      <div class="job-meta">
        ${j.experience ? `<span class="meta-tag"><span class="meta-icon">⏱</span>${escapeHtml(j.experience)}</span>` : ''}
        ${j.job_type ? `<span class="meta-tag"><span class="meta-icon">💼</span>${escapeHtml(j.job_type)}</span>` : ''}
        ${srcBadge(j.source)}
        ${j.fresh ? `<span class="fresh-badge"><span class="fresh-dot"></span>Fresh</span>` : ''}
        ${j.match_score ? `<span class="match-badge ${j.match_score >= 75 ? 'mb-high' : j.match_score >= 50 ? 'mb-mid' : 'mb-low'}">⚡ ${j.match_score}% match</span>` : ''}
      </div>
      ${j.snippet ? `<div class="job-snippet">${snippet.slice(0, 170)}${snippet.length > 170 ? '...' : ''}</div>` : ''}
      ${j.skills.length ? `<div class="skills-row">${j.skills.slice(0, 6).map(s => `<span class="skill-tag">${escapeHtml(String(s))}</span>`).join('')}</div>` : ''}
      <div class="job-actions">
        <button class="btn btn-secondary btn-sm" onclick="openJobDetail(${i},'${containerId}')">📄 Details</button>
        <button class="btn btn-secondary btn-sm" onclick='openCompanyIntel(${jsString(j.company)}, ${jsString(containerId)})'>🏢 Company</button>
        <button class="btn btn-secondary btn-sm" onclick="openResumeMatch(${i},'${containerId}')">🤖 Match</button>
        ${j.verdict ? `<span class="match-badge ${j.match_score >= 75 ? 'mb-high' : j.match_score >= 50 ? 'mb-mid' : 'mb-low'}" style="font-size:11px;padding:4px 9px">${escapeHtml(j.verdict)}</span>` : ''}
        <a href="${escapeHtml(j.apply_link || j.url || '#')}" target="_blank" class="apply-btn">Apply →</a>
      </div>
    </div>`;
    }).join('');
}

// ── Search ────────────────────────────────────────────────
async function doSearch() {
    const q = document.getElementById('searchQuery').value.trim();
    if (!q) return;
    markFeature('search-api');
    showLoading('searchLoading');
    const body = { query: q };
    const r = resumeText.trim();
    if (r) body.resume = r;
    const data = await apiFetch('/api/search', 'POST', body);
    hideLoading('searchLoading');
    if (data?.error) {
        toast(data.error, 'error');
        allJobs = [];
        jobLists.jobsList = [];
        renderJobs([], 'jobsList', data.error);
        updateStats([]);
        return;
    }
    allJobs = normalizeJobs(data?.jobs || []);
    jobLists.jobsList = allJobs;
    renderJobs(allJobs);
    updateStats(allJobs);
    closeDetail();
    if (data?.summary) {
        const el = document.getElementById('searchSummary');
        if (el) { el.innerHTML = `<div class="agentic-result"><div class="agentic-label">SEARCH RESULTS</div><div class="agentic-summary">${data.summary}</div></div>`; }
    }
}

async function searchWithResume() {
    if (!savedResumes.length) {
        toast('Upload or paste a resume in Resume Lab first.', 'error');
        return;
    }
    const selected = savedResumes.find(r => r.id === selectedResumeId) || savedResumes[0];
    if (!selected || !selected.text) {
        toast('Select a valid saved resume.', 'error');
        return;
    }
    resumeText = selected.text;
    localStorage.setItem('jobscout_resume', resumeText);
    showView('search');
    showLoading('searchLoading');
    const data = await apiFetch('/api/jobs/from-resume', 'POST', { resume: resumeText });
    hideLoading('searchLoading');
    if (data?.error) {
        toast(data.error, 'error');
        return;
    }
    const jobs = normalizeJobs(data.jobs || []).sort((a, b) => (b.match_score || 0) - (a.match_score || 0));
    allJobs = jobs;
    jobLists.jobsList = jobs;
    renderJobs(jobs);
    updateStats(jobs);
    closeDetail();
    const summary = document.getElementById('searchSummary');
    if (summary) {
        summary.innerHTML = `<div class="agentic-result"><div class="agentic-label">RESUME MATCH SEARCH</div><div class="agentic-summary">${escapeHtml(data.summary || `Loaded ${jobs.length} jobs sorted by fit to the selected resume.`)}</div></div>`;
    }
    toast(jobs.length ? `Found ${jobs.length} jobs for selected resume` : 'No jobs found for selected resume', jobs.length ? 'success' : 'info');
}

function quickSearch(q) { document.getElementById('searchQuery').value = q; doSearch(); }

// ── Agentic Search ────────────────────────────────────────
async function doAgenticSearch() {
    const q = document.getElementById('agenticQuery').value.trim();
    if (!q) return;
    markFeature('agentic'); markFeature('search-api');
    showLoading('agenticLoading');
    document.getElementById('agenticResult').innerHTML = '';
    document.getElementById('agenticJobs').innerHTML = '';
    const body = { query: q };
    const r = resumeText.trim();
    if (r) body.resume = r;
    const data = await apiFetch('/api/search', 'POST', body);
    hideLoading('agenticLoading');
    if (data?.error) {
        toast(data.error, 'error');
        document.getElementById('agenticResult').innerHTML = '';
        renderJobs([], 'agenticJobs', data.error);
        return;
    }
    if (data?.summary) {
        document.getElementById('agenticResult').innerHTML = `<div class="agentic-result"><div class="agentic-label">✦ ANAKIN AGENTIC SEARCH · 20+ SOURCES</div><div class="agentic-summary">${data.summary}</div></div>`;
    }
    const agentic = normalizeJobs(data?.jobs || []);
    renderJobs(agentic, 'agenticJobs');
}

function agenticQuick(q) { document.getElementById('agenticQuery').value = q; doAgenticSearch(); }

// ── Fresh Jobs ────────────────────────────────────────────
async function loadFreshDefault() { await doFreshSearch('backend engineer'); }

async function doFreshSearch(roleOverride) {
    const role = roleOverride || document.getElementById('freshRole').value.trim() || 'software engineer';
    markFeature('fresh');
    markFeature('search-api');
    showLoading('freshLoading');
    const data = await apiFetch('/api/fresh', 'POST', { role });
    hideLoading('freshLoading');
    if (data?.error) {
        toast(data.error, 'error');
        renderJobs([], 'freshJobs', data.error);
        return;
    }
    renderJobs(normalizeJobs(data?.jobs || []), 'freshJobs');
}

// ── Filter ────────────────────────────────────────────────
function filterJobs(src, btn) {
    document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    let filtered = allJobs;
    if (src === 'fresh') filtered = allJobs.filter(j => j.fresh);
    else if (src === 'ats') filtered = allJobs.filter(j => j.source === 'ats');
    else if (src !== 'all') filtered = allJobs.filter(j => j.source === src);
    jobLists.jobsList = filtered;
    renderJobs(filtered);
}

// ── Detail Panel ──────────────────────────────────────────
function closeDetail() { const p = document.getElementById('detailPanel'); if (p) p.classList.remove('open'); }

function openDetail(containerId = 'jobsList') {
    const p = document.getElementById('detailPanel');
    const list = document.getElementById(containerId);
    if (p && list && p.parentElement !== list.parentElement) {
        list.insertAdjacentElement('afterend', p);
    }
    if (p) { p.classList.add('open'); p.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
}

function switchDetailTab(name, btn) {
    document.querySelectorAll('#detailPanel .detail-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('#detailPanel .detail-content').forEach(c => c.classList.remove('active'));
    if (btn) btn.classList.add('active');
    const c = document.getElementById('dtab-' + name);
    if (c) c.classList.add('active');
}

async function openJobDetail(i, containerId = 'jobsList') {
    const jobs = jobLists[containerId]?.length ? jobLists[containerId] : allJobs;
    selectedJob = jobs[i] || jobs[0];
    openDetail(containerId);
    switchDetailTab('jd', document.querySelector('#detailPanel .detail-tab'));
    markFeature('url-scraper');
    const url = selectedJob?.apply_link || selectedJob?.url;
    document.getElementById('dtab-jd').innerHTML = `<div class="loading show"><div class="spinner"></div> Anakin URL Scraper fetching full job description...</div>`;
    const data = await apiFetch('/api/job/detail', 'POST', { url, jobId: selectedJob?.id });
    document.getElementById('dtab-jd').innerHTML = `<div class="markdown-body">${mdToHtml(data?.markdown || 'No details available.')}</div>`;
}

async function openCompanyIntel(companyName, containerId = 'jobsList') {
    const cleaned = normalizeCompanyInput(companyName);
    openDetail(containerId);
    const tabs = document.querySelectorAll('#detailPanel .detail-tab');
    switchDetailTab('company', tabs[1]);
    markFeature('company');
    markFeature('url-scraper');
    document.getElementById('dtab-company').innerHTML = `<div class="loading show"><div class="spinner"></div> Anakin searching and scraping ${cleaned}...</div>`;
    const data = await apiFetch('/api/company', 'POST', companyIntelPayload(cleaned));
    if (!data) { document.getElementById('dtab-company').innerHTML = `<div class="empty"><span class="empty-icon">🏢</span><p>Could not load company data.</p></div>`; return; }
    document.getElementById('dtab-company').innerHTML = renderCompanyIntelHtml(data, cleaned);
}

async function openResumeMatch(i, containerId = 'jobsList') {
    const jobs = jobLists[containerId]?.length ? jobLists[containerId] : allJobs;
    selectedJob = jobs[i] || jobs[0];
    openDetail(containerId);
    markFeature('match');
    const tabs = document.querySelectorAll('#detailPanel .detail-tab');
    switchDetailTab('match', tabs[2]);
    if (!resumeText) {
        document.getElementById('dtab-match').innerHTML = `<div class="empty"><span class="empty-icon">📋</span><p>Paste or upload your resume in the <strong>Resume Lab</strong> tab first.</p></div>`;
        return;
    }
    document.getElementById('dtab-match').innerHTML = `<div class="loading show"><div class="spinner"></div> Groq AI analyzing your profile fit...</div>`;
    const data = await apiFetch('/api/match', 'POST', {
        resume: resumeText,
        jobUrl: selectedJob?.apply_link,
        jobDescription: selectedJob?.snippet || selectedJob?.title || ''
    });
    const score = data?.match_score || 0;
    const cls = score >= 75 ? 'score-high' : score >= 50 ? 'score-mid' : 'score-low';
    document.getElementById('dtab-match').innerHTML = `
    <div class="match-layout">
      <div class="match-score-ring ${cls}">${score}%</div>
      <div class="match-details">
        <div class="match-verdict">${data?.verdict || ''}</div>
        <div class="chip-label">Matched skills</div>
        <div class="chip-list">${(data?.matched_skills || []).map(s => `<span class="chip-green">${s}</span>`).join('')}</div>
        <div class="chip-label">Missing skills</div>
        <div class="chip-list">${(data?.missing_skills || []).map(s => `<span class="chip-red">${s}</span>`).join('')}</div>
      </div>
    </div>
    ${data?.tip ? `<div class="match-tip">💡 <strong>Tip:</strong> ${data.tip}</div>` : ''}`;
}

// ── Resume Lab ────────────────────────────────────────────
function persistSavedResumes() {
    localStorage.setItem('jobscout_saved_resumes', JSON.stringify(savedResumes));
    if (selectedResumeId) {
        localStorage.setItem('jobscout_selected_resume_id', selectedResumeId);
    }
}

function loadResumeFromStorage() {
    const list = localStorage.getItem('jobscout_saved_resumes');
    if (list) {
        try {
            savedResumes = JSON.parse(list) || [];
        } catch {
            savedResumes = [];
        }
    }
    selectedResumeId = localStorage.getItem('jobscout_selected_resume_id');
    if (selectedResumeId && savedResumes.length) {
        const selected = savedResumes.find(r => r.id === selectedResumeId);
        if (selected) {
            resumeText = selected.text;
            const ta = document.getElementById('resumeTA');
            if (ta) ta.value = resumeText;
        } else {
            selectedResumeId = null;
        }
    }
    if (!selectedResumeId && savedResumes.length) {
        selectedResumeId = savedResumes[0].id;
        resumeText = savedResumes[0].text;
        const ta = document.getElementById('resumeTA');
        if (ta) ta.value = resumeText;
    }
    updateResumeMenu();
    updateResumeStatus();
}

function updateResumeMenu() {
    const select = document.getElementById('resumeSelect');
    if (!select) return;
    select.innerHTML = savedResumes.length
        ? `<option value="">Choose a saved resume...</option>${savedResumes.map(r => `<option value="${r.id}">${escapeHtml(r.name || 'Resume')}</option>`).join('')}`
        : `<option value="">No saved resume available</option>`;
    if (selectedResumeId) select.value = selectedResumeId;
}

function saveResumeEntry(name, text) {
    const cleanText = String(text || '').trim();
    if (!cleanText) return;
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    savedResumes = [{ id, name: name || `Resume ${savedResumes.length + 1}`, text }, ...savedResumes];
    selectedResumeId = id;
    persistSavedResumes();
    updateResumeMenu();
    updateResumeStatus();
}

function handleResumeSelect(id) {
    selectedResumeId = id || null;
    const selected = savedResumes.find(r => r.id === id);
    resumeText = selected?.text || '';
    const ta = document.getElementById('resumeTA');
    if (ta) ta.value = resumeText;
    persistSavedResumes();
    updateResumeMenu();
    updateResumeStatus();
}

function deleteSelectedResume() {
    if (!selectedResumeId) return;
    savedResumes = savedResumes.filter(r => r.id !== selectedResumeId);
    selectedResumeId = savedResumes[0]?.id || null;
    if (selectedResumeId) {
        resumeText = savedResumes[0].text;
        const ta = document.getElementById('resumeTA');
        if (ta) ta.value = resumeText;
    }
    persistSavedResumes();
    updateResumeMenu();
    updateResumeStatus();
}

function saveResumeFromTextarea() {
    const ta = document.getElementById('resumeTA');
    resumeText = ta?.value.trim() || '';
    if (resumeText) {
        saveResumeEntry('Pasted resume', resumeText);
        toast('Resume saved ✓', 'success');
    }
}

function updateResumeStatus() {
    const el = document.getElementById('resumeStatus');
    if (el) {
        const words = resumeText.split(/\s+/).filter(Boolean).length;
        const selected = savedResumes.find(r => r.id === selectedResumeId);
        el.textContent = resumeText
            ? `Selected resume: ${selected?.name || 'Saved resume'} · ~${words} words`
            : 'No resume loaded';
    }
}

// Resume drag-drop
function setupDrop() {
    const zone = document.getElementById('dropZone');
    if (!zone) return;
    zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', e => {
        e.preventDefault(); zone.classList.remove('dragover');
        const file = e.dataTransfer.files[0];
        if (file) readResumeFile(file);
    });
    zone.addEventListener('click', () => document.getElementById('resumeFileInput').click());
}

function handleFileInput(e) {
    const file = e.target.files[0];
    if (file) readResumeFile(file);
    e.target.value = '';
}

async function readResumeFile(file) {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

    if (isPdf) {
        toast('Extracting text from PDF…', 'info');
        const fd = new FormData();
        fd.append('resume', file);
        const data = await apiUpload('/api/resume/parse', fd);
        if (!data || data.error) {
            toast(data?.error || 'Could not read PDF', 'error');
            return;
        }
        resumeText = (data.text || '').trim();
        saveResumeEntry(file.name, resumeText);
        const ta = document.getElementById('resumeTA');
        if (ta) ta.value = resumeText;
        renderResumeInsights(data);
        toast(`Loaded PDF: ${file.name}`, 'success');
        return;
    }

    const reader = new FileReader();
    reader.onload = e => {
        let text = e.target.result;
        if (file.name.endsWith('.json')) {
            try {
                const obj = JSON.parse(text);
                text = obj.text || obj.resume || obj.content || Object.values(obj).filter(v => typeof v === 'string').join('\n') || text;
            } catch { }
        }
        resumeText = text.trim();
        saveResumeEntry(file.name, resumeText);
        const ta = document.getElementById('resumeTA');
        if (ta) ta.value = resumeText;
        toast(`Loaded: ${file.name}`, 'success');
    };
    reader.readAsText(file);
}

function handleQuickResumeUpload(e) {
    const file = e.target.files[0];
    if (file) readResumeFile(file);
    e.target.value = '';
}

function renderResumeInsights(data) {
    const el = document.getElementById('resumeInsights');
    if (!el) return;
    const g = data.apply_guidance;
    const p = data.profile;
    if (!g && !p) {
        el.innerHTML = '<p class="resume-hint">Server has no GROQ_API_KEY — upload still works; add Groq key for AI profile & apply tips.</p>';
        return;
    }
    let html = '';
    if (p?.headline) {
        html += `<div class="insight-card"><div class="agentic-label">Profile from resume</div><p><strong>${escapeHtml(p.headline)}</strong></p>`;
        if (p.skills?.length) {
            html += `<div class="skills-row" style="margin-top:8px">${p.skills.slice(0, 14).map(s => `<span class="skill-tag">${escapeHtml(String(s))}</span>`).join('')}</div>`;
        }
        html += '</div>';
    }
    if (g?.pitch) {
        html += `<div class="insight-card"><div class="agentic-label">How to position yourself</div><p>${escapeHtml(g.pitch)}</p></div>`;
    }
    if (g?.best_search_queries?.length) {
        html += `<div class="insight-card"><div class="agentic-label">Try these searches</div><ul class="insight-list">`;
        for (const item of g.best_search_queries) {
            const q = typeof item === 'object' ? item.query : item;
            const why = typeof item === 'object' ? item.reason : '';
            if (!q) continue;
            const enc = encodeURIComponent(q);
            html += `<li><button type="button" class="link-query" data-q="${enc}">${escapeHtml(q)}</button>${why ? ` <span style="color:var(--text3)">— ${escapeHtml(why)}</span>` : ''}</li>`;
        }
        html += '</ul></div>';
    }
    if (g?.apply_tips?.length) {
        html += `<div class="insight-card"><div class="agentic-label">Application tips</div><ul class="insight-list">${g.apply_tips.map(t => `<li>${escapeHtml(String(t))}</li>`).join('')}</ul></div>`;
    }
    if (g?.highlight_in_cover?.length) {
        html += `<div class="insight-card"><div class="agentic-label">Emphasize when applying</div><ul class="insight-list">${g.highlight_in_cover.map(t => `<li>${escapeHtml(String(t))}</li>`).join('')}</ul></div>`;
    }
    el.innerHTML = html || '';
}

function quickSearchFromInsight(encodedQuery) {
    const q = decodeURIComponent(encodedQuery);
    document.getElementById('searchQuery').value = q;
    showView('search');
    doSearch();
}

// ── Loading ───────────────────────────────────────────────
function showLoading(id) { const el = document.getElementById(id); if (el) el.classList.add('show'); }
function hideLoading(id) { const el = document.getElementById(id); if (el) el.classList.remove('show'); }

// ── Init ──────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
    boot();
});
