// LeadsVault — static frontend (GitHub Pages). Plain JS, no build step.
// Talks to the Cloudflare Worker API (see config.js for the base URL).
// LeadsVault branding only; nothing here mentions any other product.

const API = (window.LEADSVAULT_CONFIG && window.LEADSVAULT_CONFIG.API_BASE_URL || '').replace(/\/$/, '');

const SOURCES = ['₹2Lakh+ ad', 'Meta lead form', 'Threads magnet', 'WhatsApp inbound', 'Follow-up / old chat', 'Other'];
const NEEDS = ['Performance marketing', 'Ads + funnels', 'Landing page', 'ERP / CRM + AI', 'Hiring / closer', 'Other'];
const AI_STATUSES = ['AI responding', 'Needs human reply', 'Call booked', 'Fee discussed', 'Waiting on partner', 'Cold / no reply'];
const LEAD_STATUSES = ['New', 'Contacted', 'Follow-up', 'No Response', 'Qualified', 'Disqualified', 'Spam', 'Lost', 'Won - Client'];
const REASONS = ['Budget', 'No budget', 'Not ready', 'Wrong audience', 'Spam/test', 'Competitor', 'Duplicate', 'Test / dummy data', 'Other'];
const NEXT_ACTIONS = ['Call', 'WhatsApp message', 'Send proposal', 'Book discovery call', 'Follow up', 'Send trial details', 'Mark qualified', 'Mark lost', 'Other'];
const DEAL_STAGES = ['New', 'Contacted', 'Discovery call', 'Proposal', 'Negotiation', 'Won', 'Lost'];
// Conversion chain for the deal funnel (Lost is terminal, not a step).
const FUNNEL_CHAIN = ['New', 'Contacted', 'Discovery call', 'Proposal', 'Negotiation', 'Won'];
const ROLES = ['Superadmin', 'Admin', 'Manager', 'Closer', 'Pre-qualifier'];
const DEPARTMENTS = ['Closing', 'Pre-qualification', 'Operations', 'Management'];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const token = () => localStorage.getItem('lv_token') || '';
// A corrupt lv_viewer value must never break the whole app (JSON.parse
// throws) — treat it as "not logged in" and drop the bad value.
const viewer = () => {
  try { return JSON.parse(localStorage.getItem('lv_viewer') || 'null'); }
  catch { localStorage.removeItem('lv_viewer'); return null; }
};
// Role helpers — hierarchy: Superadmin > Admin > Manager > Closer /
// Pre-qualifier. Superadmin has every option Admin has, plus it is the
// ONLY role that manages roles (see renderTeam). These only hide UI;
// the Worker enforces every gate server-side.
const isSuperadmin = () => viewer() && viewer().role === 'Superadmin';
const isAdminOrSuperadmin = () => viewer() && (viewer().role === 'Superadmin' || viewer().role === 'Admin');
const isManagerOrAbove = () => viewer() && (viewer().role === 'Superadmin' || viewer().role === 'Admin' || viewer().role === 'Manager');

// --- Theme: light (default) + dark, remembered per device. The
// pre-paint script in index.html sets data-theme before the CSS
// loads, so there is no flash of the wrong theme; these helpers keep
// the toggle buttons in sync and persist the choice.
const THEME_KEY = 'lv_theme';
function currentTheme() {
  try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; }
  catch { return 'light'; }
}
function applyTheme(t) {
  const theme = t === 'dark' ? 'dark' : 'light';
  const de = typeof document !== 'undefined' ? document.documentElement : null;
  if (de && de.setAttribute) de.setAttribute('data-theme', theme);
  try { localStorage.setItem(THEME_KEY, theme); } catch {}
  updateThemeButtons();
}
function updateThemeButtons() {
  const label = currentTheme() === 'dark' ? '☀ Light' : '☾ Dark';
  document.querySelectorAll('.js-theme-toggle').forEach((b) => { b.textContent = label; });
}
function toggleTheme() { applyTheme(currentTheme() === 'dark' ? 'light' : 'dark'); }

// --- NEW marking: a lead is "new" while it is freshly arrived or
// still sitting in New status. The badge clears the moment its status
// moves off New.
function isNewLead(l) { return !!l && (!!l.isNew || l.leadStatus === 'New'); }
function newBadgeHtml() { return '<span class="pill new-pill">NEW</span>'; }

let leadsCache = [];
// Batch 29: the lead whose detail modal is open (for the Meeting
// logs refresh after a sync) and the meetings shown in its Meeting
// logs (the attach form's meeting selector reads this list).
let openLeadId = null;
let openLeadRecord = null;
let meetingLogsMeetings = [];
let leadsView = 'all';
let leadsMode = 'table';
let leadsFilters = { search: '', status: '', aiStatus: '', source: '', need: '', date: '', dealStage: '' };

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  setTimeout(() => { t.hidden = true; }, 3500);
}

async function api(path, method = 'GET', body) {
  const res = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token() ? { authorization: 'Bearer ' + token() } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// --- Auth ------------------------------------------------------------
async function showLogin() {
  updateThemeButtons();
  $('#login-view').hidden = false;
  $('#main-view').hidden = true;
}

async function showApp() {
  updateThemeButtons();
  $('#login-view').hidden = true;
  $('#main-view').hidden = false;
  const v = viewer();
  $('#viewer-info').textContent = v ? `${v.name || v.email} (${v.role})` : '';
  // Role gating: Team/Settings are Admin + Superadmin in the UI (the
  // server enforces it too). Superadmin sees everything Admin sees.
  document.querySelectorAll('[data-admin-only]').forEach((el) => {
    el.style.display = isAdminOrSuperadmin() ? '' : 'none';
  });
  // The Activity Log is Admin + Manager + Superadmin only (server
  // enforces too); closers and pre-qualifiers never see it, so hide
  // the nav item for them.
  document.querySelectorAll('[data-admin-manager-only]').forEach((el) => {
    el.style.display = isManagerOrAbove() ? '' : 'none';
  });
  // Closers and pre-qualifiers work queues — they never add leads or
  // sync the sheet (the server enforces it too); hide the buttons.
  const canWrite = isManagerOrAbove();
  $('#btn-add-lead').style.display = canWrite ? '' : 'none';
  $('#btn-sync').style.display = canWrite ? '' : 'none';
  // A pre-qualifier opens straight onto their queue (unassigned leads).
  if (v && v.role === 'Pre-qualifier') leadsView = 'prequal';
  route();
  // First load after login: show the one-time "What's new" popup if
  // this browser has never dismissed it. Never on the login screen —
  // showApp only runs after a successful login.
  maybeShowFeaturePopup();
}

$('#btn-request-code').addEventListener('click', async () => {
  const email = $('#login-email').value.trim();
  const errEl = $('#login-error');
  errEl.hidden = true;
  if (!email) { errEl.textContent = 'Enter your work email.'; errEl.hidden = false; return; }
  try {
    await api('/api/auth/request-code', 'POST', { email });
    $('#login-email-shown').textContent = email;
    $('#login-step-email').hidden = true;
    $('#login-step-code').hidden = false;
    $('#login-code').focus();
  } catch (e) { errEl.textContent = e.message; errEl.hidden = false; }
});

$('#btn-verify-code').addEventListener('click', async () => {
  const email = $('#login-email').value.trim();
  const code = $('#login-code').value.trim();
  const errEl = $('#login-error');
  errEl.hidden = true;
  try {
    const data = await api('/api/auth/verify-code', 'POST', { email, code });
    localStorage.setItem('lv_token', data.token);
    localStorage.setItem('lv_viewer', JSON.stringify(data.viewer));
    await showApp();
  } catch (e) { errEl.textContent = e.message; errEl.hidden = false; }
});

$('#btn-back-email').addEventListener('click', () => {
  $('#login-error').hidden = true;
  $('#login-step-code').hidden = true;
  $('#login-step-email').hidden = false;
});

// Enter submits the login steps, like any login form.
$('#login-email').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#btn-request-code').click(); } });
$('#login-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#btn-verify-code').click(); } });

$('#btn-logout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', 'POST', {}); } catch {}
  localStorage.removeItem('lv_token');
  localStorage.removeItem('lv_viewer');
  location.hash = '';
  showLogin();
});

// Theme toggle — one button in the topbar, one on the login screen;
// both carry .js-theme-toggle and stay in sync via applyTheme.
document.querySelectorAll('.js-theme-toggle').forEach((b) => b.addEventListener('click', toggleTheme));

// --- Router ----------------------------------------------------------
function currentRoute() {
  return (location.hash || '#/dashboard').replace('#/', '').split('?')[0] || 'dashboard';
}

document.querySelectorAll('#nav .nav-item').forEach((btn) => {
  btn.addEventListener('click', () => { document.body.classList.remove('sidebar-open'); location.hash = '#/' + btn.dataset.route; });
});
window.addEventListener('hashchange', route);

// Mobile drawer: hamburger toggles the sidebar, tapping the backdrop
// (or picking a nav item) closes it.
$('#btn-menu').addEventListener('click', () => document.body.classList.toggle('sidebar-open'));
$('#sidebar-backdrop').addEventListener('click', () => document.body.classList.remove('sidebar-open'));

$('#global-search').addEventListener('input', (e) => {
  leadsFilters.search = e.target.value;
  if (currentRoute() === 'leads') renderLeads();
  // The search box sits in the topbar on every screen, so typing in it
  // must actually search — jump to Leads on the first keystroke
  // instead of silently doing nothing until the user navigates there.
  else if (e.target.value.trim()) location.hash = '#/leads';
});

$('#btn-sync').addEventListener('click', () => syncNow());

$('#btn-add-lead').addEventListener('click', () => openAddLead());

document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => { document.getElementById(btn.dataset.close).hidden = true; });
});

// Modals also close on backdrop click and on Escape — previously the
// only way out was the × button, and a stuck modal was a real bug here.
document.querySelectorAll('.modal').forEach((m) => {
  m.addEventListener('click', (e) => { if (e.target === m) m.hidden = true; });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') document.querySelectorAll('.modal').forEach((m) => { m.hidden = true; });
});

// --- In-app confirmation dialog --------------------------------------
// Replaces the native confirm dialog, which automation (and some mobile
// flows) cannot answer — the Delete-lead button did nothing when
// clicked because the native dialog never got an answer. This one is
// a real modal in the page: mouse, touch, and keyboard all work.
//   confirmDialog({ title, message, okLabel }) -> Promise<boolean>
// OK resolves true; Cancel, the × button, backdrop click, and Escape
// all resolve false. Only one confirm is ever open at a time — opening
// a second one cancels the first (resolves false) instead of stacking.
let confirmResolve = null;
let confirmOnKey = null;
function confirmDialog({ title, message, okLabel }) {
  const modal = $('#confirm-modal');
  if (!modal) return Promise.resolve(false);
  if (confirmResolve) {
    if (confirmOnKey) document.removeEventListener('keydown', confirmOnKey);
    confirmOnKey = null;
    confirmResolve(false);
  }
  $('#confirm-title').textContent = title || 'Confirm';
  $('#confirm-message').textContent = message || '';
  const okBtn = $('#confirm-ok');
  okBtn.textContent = okLabel || 'Delete';
  modal.hidden = false;
  return new Promise((resolve) => {
    confirmResolve = resolve;
    const onKey = (e) => { if (e.key === 'Escape') close(false); };
    // The backdrop listener must NOT be { once: true }: a click inside
    // the card bubbles to the modal too, and once would consume the
    // listener without closing — backdrop-cancel would silently stop
    // working for that open. Remove it explicitly in close() instead.
    const onBackdrop = (e) => { if (e.target === modal) close(false); };
    const close = (result) => {
      if (!confirmResolve) return;
      const r = confirmResolve;
      confirmResolve = null;
      document.removeEventListener('keydown', onKey);
      modal.removeEventListener('click', onBackdrop);
      confirmOnKey = null;
      modal.hidden = true;
      r(result);
    };
    confirmOnKey = onKey;
    okBtn.addEventListener('click', () => close(true), { once: true });
    $('#confirm-cancel').addEventListener('click', () => close(false), { once: true });
    $('#confirm-close').addEventListener('click', () => close(false), { once: true });
    modal.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
    // Safe default for destructive actions: focus Cancel, so Enter
    // never confirms by accident.
    const cancelBtn = $('#confirm-cancel');
    if (cancelBtn && cancelBtn.focus) cancelBtn.focus();
  });
}

// --- "What's new" one-time feature popup (Batch 22) -------------------
// Announces the v30 changes (redesigned layout, Upcoming meetings on
// the Dashboard, Past meetings in their own menu section, View info on
// every meeting, compact meeting rows) exactly once per browser, on
// the first load after login. New key (lv-feature-popup-v30) so it
// shows once even for browsers that already dismissed the v23 popup.
// Dismiss is deliberately boring: either button hides the popup
// immediately AND records the dismissal in localStorage. There is NO
// "Later", no reload, no logout, and no way back — once dismissed it
// never shows again in this browser.
//
// A previous version-update popup did the opposite (its dismiss didn't
// work and it logged users out), so this one is built to not repeat
// it: the popup is NOT a generic .modal and its buttons do NOT use
// [data-close] — the shared modal handlers (backdrop click, Escape,
// [data-close]) hide without recording, which would let the popup
// come back after a user had already closed it. Both dismiss buttons
// go through dismissFeaturePopup() and nothing else hides it.
const FEATURE_POPUP_KEY = 'lv-feature-popup-v30';
function featurePopupSeen() {
  try { return localStorage.getItem(FEATURE_POPUP_KEY) !== null; }
  catch { return true; } // localStorage broken -> fail open: never show.
}
function dismissFeaturePopup() {
  try { localStorage.setItem(FEATURE_POPUP_KEY, '1'); } catch {}
  const modal = $('#feature-modal');
  if (modal) modal.hidden = true;
}
function maybeShowFeaturePopup() {
  if (featurePopupSeen()) return;
  const modal = $('#feature-modal');
  if (!modal) return;
  modal.hidden = false;
}
$('#feature-gotit').addEventListener('click', dismissFeaturePopup);
$('#feature-close').addEventListener('click', dismissFeaturePopup);

// --- Stale-sync highlight (Batch 15) ---------------------------------
// The ERP only updates when someone clicks Sync, so a stale last-sync
// must be impossible to miss: the Sync button pulses amber and a short
// note appears next to it. Highlight only — nothing here ever triggers
// a sync on its own.
const SYNC_STALE_MS = 15 * 60 * 1000; // 15 minutes
function isSyncStale(lastSyncAt, nowMs = Date.now()) {
  if (!lastSyncAt) return true;
  const t = new Date(lastSyncAt).getTime();
  if (isNaN(t)) return true;
  return nowMs - t > SYNC_STALE_MS;
}
function applySyncStale(lastSyncAt, nowMs = Date.now()) {
  const btn = $('#btn-sync');
  const note = $('#sync-stale-note');
  if (!btn || !note) return;
  // Roles that cannot sync never see the button (showApp hides it) —
  // never highlight something they cannot act on.
  const stale = isManagerOrAbove() && isSyncStale(lastSyncAt, nowMs);
  btn.classList.toggle('sync-stale', stale);
  note.hidden = !stale;
  if (stale) note.textContent = lastSyncAt ? `Sync needed — last sync ${fmtDate(lastSyncAt)}` : 'Sync needed — never synced';
}

// Batch 17: applySyncStale only ran inside renderDashboard, so a tab
// left open never re-evaluated — at 12:41 IST the Dashboard showed a
// 27-minute-old last sync with a calm Sync button, and at 12:56 the
// same with a 15-minute-old one. The last known sync time is kept
// here and re-checked every 60 s while the Dashboard is open, with
// no reload; the timer stops on navigation away from the Dashboard.
// After any sync completes the fresh time is applied at once
// (refreshSyncStale), not at the next tick. The timer never triggers
// a sync itself — highlight only, as before.
let lastKnownSyncAt = null;
let syncStaleTimer = null;
const SYNC_STALE_CHECK_MS = 60 * 1000;
function startSyncStaleTimer() {
  stopSyncStaleTimer();
  syncStaleTimer = setInterval(() => applySyncStale(lastKnownSyncAt), SYNC_STALE_CHECK_MS);
}
function stopSyncStaleTimer() {
  if (syncStaleTimer !== null) { clearInterval(syncStaleTimer); syncStaleTimer = null; }
}
function refreshSyncStale(lastSyncAt) {
  if (lastSyncAt !== undefined) lastKnownSyncAt = lastSyncAt || null;
  applySyncStale(lastKnownSyncAt);
}

// --- Batch 26: Sync button feedback + in-place refresh ----------------
// Clicking Sync sheet used to give no feedback while the POST ran, and
// the "Sync needed" note only refreshed when the Dashboard re-rendered
// — on any other view the note kept showing the old last-sync time
// until the next 60-second tick (Monish's screenshot: "Sync needed —
// last sync 01 Dec 2026, 04:58 pm" after a sync). Now the button shows
// Syncing… (label + spinner, disabled) while the sync runs; on success
// the fresh sync status is applied at once (the note updates on every
// view) and the current view re-renders from fresh data in place —
// no page reload, no "Loading…" flash (rerenderCurrentView calls the
// view's render function directly instead of route()). On failure the
// button is restored and the error is toasted; the note is left as-is
// (still "Sync needed" when stale — which is true). Double clicks
// while a sync is in flight are ignored. Purely the frontend button
// state + refresh; the Worker's pull-then-push sync is unchanged.
let syncInFlight = false;
async function syncNow() {
  const btn = $('#btn-sync');
  if (!btn || syncInFlight) return;
  syncInFlight = true;
  const origLabel = btn.textContent;
  btn.disabled = true;
  btn.classList.add('syncing');
  btn.textContent = 'Syncing…';
  try {
    const data = await api('/api/sync', 'POST', {});
    try {
      const st = await api('/api/sync-status', 'GET');
      if (st && st.lastSyncAt) refreshSyncStale(st.lastSyncAt);
    } catch {}
    toast(`Sync done: ${data.inserted} new, ${data.updated} updated, ${data.totalLeads} total.${syncPushSuffix(data)}`);
    await rerenderCurrentView();
    // Batch 29: the lead modal stays open across a sync — refresh
    // its Meeting logs in place so a just-synced meeting or status
    // change shows without reopening the lead. The form fields are
    // untouched; only the #lm-timeline section re-fetches.
    if (openLeadId && openLeadRecord && !$('#lead-modal').hidden) {
      loadMeetingLogs(openLeadId, openLeadRecord).catch(() => {});
    }
  } catch (e) {
    toast(e.message);
  } finally {
    syncInFlight = false;
    btn.disabled = false;
    btn.classList.remove('syncing');
    btn.textContent = origLabel;
  }
}

// Re-render the current view from fresh data without blanking it to
// "Loading…" and without touching the route — the view's render
// function replaces its own content when the fetch lands, so the old
// content stays visible until the fresh content is ready. Mirrors
// route()'s dispatch; navigation still goes through route().
async function rerenderCurrentView() {
  const r = currentRoute();
  const view = $('#view');
  if (!view) return;
  try {
    if (r === 'dashboard') await renderDashboard(view);
    else if (r === 'leads') await renderLeads(view);
    else if (r === 'briefing') await renderBriefing(view);
    else if (r === 'activity') await renderActivity(view);
    else if (r === 'pipeline') await renderPipeline(view);
    else if (r === 'contacts') await renderContacts(view);
    else if (r === 'activities') await renderActivities(view);
    else if (r === 'todo') await renderTodo(view);
    else if (r === 'calendar') await renderCalendar(view);
    else if (r === 'past-meetings') await renderPastMeetings(view);
    else if (r === 'reports') await renderReports(view);
    else if (r === 'team') await renderTeam(view);
    else if (r === 'settings') await renderSettings(view);
    else await renderDashboard(view);
  } catch (e) {
    if (/Login required/i.test(e.message)) { localStorage.removeItem('lv_token'); localStorage.removeItem('lv_viewer'); showLogin(); return; }
    view.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

// --- Batch 17: calendar target + 30-minute gap -----------------------
// Monish's rule: 30 minutes clear between the end of one meet and
// the start of the next. The Worker enforces it server-side
// (findBufferConflict in calendar.js); these are the frontend
// mirrors — the inline warning in the Schedule form and the Today
// agenda use them, so a clash is visible before submit, not only as
// a server error after it.
const MEET_BUFFER_MS = 30 * 60 * 1000;
const CAL_FILTER_KEY = 'lv-cal-filter';

// Pure: same 30-minute-gap rule as the Worker's findBufferConflict —
// an event ending exactly `bufferMs` before the slot (or starting
// exactly `bufferMs` after it) is OK; anything closer is a clash.
// All-day (date-only) events never clash. Returns the first
// conflicting event, or null.
function findMeetConflict(events, startMs, endMs, bufferMs = MEET_BUFFER_MS) {
  const lo = startMs - bufferMs;
  const hi = endMs + bufferMs;
  for (const e of events || []) {
    if (!e || !e.start || !String(e.start).includes('T')) continue;
    const s = Date.parse(e.start);
    const en = e.end && String(e.end).includes('T') ? Date.parse(e.end) : s;
    if (Number.isNaN(s) || Number.isNaN(en)) continue;
    if (s < hi && en > lo) return e;
  }
  return null;
}

// The calendar an event came from, for chips, detail, and agenda.
// Never shows a raw calendar id (the Performance Marketing id is a
// long @group.calendar.google.com string) — an event the server did
// not label shows as "Calendar".
function calendarNameOf(e) {
  if (!e) return 'Calendar';
  if (e.calendarName) return e.calendarName;
  if (e.calendarId === 'primary') return 'Primary';
  return 'Calendar';
}

// Unique calendars present in an event list, in first-seen order.
function calendarsFromEvents(events) {
  const seen = new Map();
  for (const e of events || []) {
    const id = (e && e.calendarId) || 'unknown';
    if (!seen.has(id)) seen.set(id, { id, name: calendarNameOf(e) });
  }
  return [...seen.values()];
}

// Which calendar the picker shows: an explicit stored choice wins
// (including 'all'); otherwise the meet target when it is among the
// loaded calendars; otherwise all calendars.
function resolveCalendarFilter(stored, availableIds, targetId) {
  if (stored === 'all') return 'all';
  if (stored && availableIds.includes(stored)) return stored;
  if (targetId && availableIds.includes(targetId)) return targetId;
  return 'all';
}

// Events visible under a filter. Unlabelled events (no calendarId —
// e.g. from an older server) show under every filter rather than
// vanishing from a filtered view.
function filterCalendarEvents(events, filterId) {
  if (!filterId || filterId === 'all') return events || [];
  return (events || []).filter((e) => !e.calendarId || e.calendarId === filterId);
}

// The picked slot as epoch ms, or null when the form is incomplete.
function meetSlotTimes(date, time, durMin) {
  if (!date || !time || !(durMin > 0)) return null;
  const startMs = Date.parse(`${date}T${time}:00+05:30`);
  if (Number.isNaN(startMs)) return null;
  return { startMs, endMs: startMs + durMin * 60000 };
}

// Pure: today's agenda — the day's timed events in time order, with
// the gap after each one spelled out. Gaps under 30 min and
// overlaps are flagged (the month grid hides them behind "+N
// more"). `events` are the already-filtered visible events.
function dayAgendaHtml(events, todayKey) {
  const timed = (events || [])
    .filter((e) => e && e.start && String(e.start).includes('T') && istDateKey(e.start) === todayKey)
    .map((e) => ({ e, s: Date.parse(e.start), en: e.end && String(e.end).includes('T') ? Date.parse(e.end) : Date.parse(e.start) }))
    .filter((x) => !Number.isNaN(x.s) && !Number.isNaN(x.en))
    .sort((a, b) => a.s - b.s);
  const allDay = (events || []).filter((e) => e && e.start && !String(e.start).includes('T') && istDateKey(e.start) === todayKey);
  if (!timed.length && !allDay.length) return '<p class="muted">Nothing scheduled today.</p>';
  const gapLabel = (gapMs) => {
    const mins = Math.round(gapMs / 60000);
    if (gapMs < 0) return { cls: 'agenda-gap-bad', text: `OVERLAP — ${-mins} min` };
    if (gapMs === 0) return { cls: 'agenda-gap-bad', text: 'NO GAP — back-to-back' };
    if (gapMs < MEET_BUFFER_MS) return { cls: 'agenda-gap-bad', text: `Only ${mins} min gap — 30 min required` };
    return { cls: 'agenda-gap-ok', text: `${mins} min gap` };
  };
  const rows = [];
  allDay.forEach((e) => rows.push(`<div class="agenda-row"><span class="agenda-time">All day</span><span class="agenda-title">${esc(e.summary || '(No title)')}</span><span class="agenda-cal">${esc(calendarNameOf(e))}</span></div>`));
  timed.forEach((x, i) => {
    rows.push(`<div class="agenda-row"><span class="agenda-time">${esc(istTime(x.e.start))} – ${esc(istTime(x.e.end))}</span><span class="agenda-title">${esc(x.e.summary || '(No title)')}</span><span class="agenda-cal">${esc(calendarNameOf(x.e))}</span></div>`);
    if (i < timed.length - 1) {
      const g = gapLabel(timed[i + 1].s - x.en);
      rows.push(`<div class="agenda-gap ${g.cls}">${esc(g.text)}</div>`);
    }
  });
  return `<div class="agenda-list">${rows.join('')}</div>`;
}

// The calendar picker row for the Calendar view header.
function calendarFilterHtml(availableCals, calFilter) {
  if (!availableCals.length) return '';
  const opts = [`<option value="all"${calFilter === 'all' ? ' selected' : ''}>All calendars</option>`]
    .concat(availableCals.map((c) => `<option value="${esc(c.id)}"${calFilter === c.id ? ' selected' : ''}>${esc(c.name)}</option>`));
  return `<p class="cal-filter-row"><label for="cal-filter">Calendar:</label> <select id="cal-filter" data-cal-filter>${opts.join('')}</select></p>`;
}

// Pure: the "Pending edits" card for Settings > Sheet sync — each
// pending lead with its recorded changes (what changed, who changed
// it, when). A lead with no audit entries at all gets the explicit
// fallback line instead of an empty list — the flag came from the
// sheet sync, not from a recorded edit.
// Four states, kept distinct on purpose: a failed load must NEVER
// render the all-clear text — that hid a real pending edit (Fida,
// 1 Dec) while the Worker had no /api/pending-edits endpoint and
// the fetch 404'd. loadState is 'loading' | 'loaded' | 'failed';
// when omitted it is derived from edits (null/undefined edits =
// failed, an array = loaded).
function pendingEditsHtml(edits, loadState) {
  const state = loadState || (edits ? 'loaded' : 'failed');
  if (state === 'failed') return '<p class="muted">Couldn\'t load pending edits — check after the next sync.</p>';
  if (state === 'loading') return '<p class="muted">Loading pending edits…</p>';
  const list = edits || [];
  if (!list.length) return '<p class="muted">No pending edits — everything in the ERP has reached the sheet.</p>';
  const rows = list.map(({ lead, changes }) => {
    const first = (changes && changes[0]) || null;
    const who = first ? `${esc(first.actorName || first.actorEmail || 'Unknown')}${first.actorRole ? ` (${esc(first.actorRole)})` : ''}` : '';
    const when = first && first.at ? esc(fmtDate(first.at)) : '';
    const changeLines = (changes && changes.length)
      ? changes.map((c) => `<div class="pending-change">${esc(c.action)} — ${esc(c.detail || '')}${c.at ? ` <span class="muted">(${esc(fmtDate(c.at))})</span>` : ''}</div>`).join('')
      : '<div class="pending-change">No change recorded — flagged by the sheet sync.</div>';
    return `<div class="pending-item"><button class="btn-link pending-lead" data-lead="${esc(lead.id)}">${esc(lead.fullName || lead.whatsappNumber || '(No name)')} · ${esc(lead.whatsappNumber || '')}</button>
      <span class="muted">${esc(lead.leadStatus || '')}${lead.owner ? ` · Owner: ${esc(lead.owner)}` : ''}${who ? ` · ${who}` : ''}${when ? ` · ${when}` : ''}</span>
      <div class="pending-changes">${changeLines}</div></div>`;
  });
  return `<p><strong>${list.length} lead(s) with local edits waiting to push.</strong> <button class="btn-link" data-action="pending-edits">View in Leads</button></p><div class="pending-list">${rows.join('')}</div>`;
}

// Pure: the push half of a sync/push response, appended to the
// "Sync done" toast — so a sync that also pushed edits says so, and
// a push failure is reported, never silently swallowed.
function syncPushSuffix(d) {
  if (!d) return '';
  const parts = [];
  if (d.pushed) parts.push(`${d.pushed} edit(s) pushed`);
  if (d.pendingPush) parts.push(`${d.pendingPush} edit(s) still pending`);
  if (d.pushFailed) parts.push(`push failed: ${d.pushErrors && d.pushErrors[0] ? d.pushErrors[0] : 'see Activity Log'}`);
  return parts.length ? ' ' + parts.join(' · ') + '.' : '';
}

async function route() {
  if (!viewer()) { showLogin(); return; }
  const r = currentRoute();
  // Batch 17: the stale-sync timer only runs while the Dashboard is
  // open — stop it on navigation away so it never fires on other
  // screens (renderDashboard restarts it).
  if (r !== 'dashboard') stopSyncStaleTimer();
  // Role-gated screens: bounce to the dashboard instead of rendering a
  // bare API error (the server enforces the same gates — this is only
  // the friendly face of the rejection).
  if ((r === 'team' || r === 'settings') && !isAdminOrSuperadmin()) { location.hash = '#/dashboard'; return; }
  if (r === 'activity' && !isManagerOrAbove()) { location.hash = '#/dashboard'; return; }
  document.querySelectorAll('#nav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.route === r));
  const view = $('#view');
  view.innerHTML = '<p class="muted">Loading…</p>';
  try {
    if (r === 'dashboard') await renderDashboard(view);
    else if (r === 'leads') await renderLeads(view);
    else if (r === 'briefing') await renderBriefing(view);
    else if (r === 'activity') await renderActivity(view);
    else if (r === 'pipeline') await renderPipeline(view);
    else if (r === 'contacts') await renderContacts(view);
    else if (r === 'activities') await renderActivities(view);
    else if (r === 'todo') await renderTodo(view);
    else if (r === 'calendar') await renderCalendar(view);
    else if (r === 'past-meetings') await renderPastMeetings(view);
    else if (r === 'reports') await renderReports(view);
    else if (r === 'team') await renderTeam(view);
    else if (r === 'settings') await renderSettings(view);
    else await renderDashboard(view);
  } catch (e) {
    if (/Login required/i.test(e.message)) { localStorage.removeItem('lv_token'); localStorage.removeItem('lv_viewer'); showLogin(); return; }
    view.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

// --- Shared bits -----------------------------------------------------
function pillFor(tier) {
  // A lead with no tier (null/undefined) used to throw here and break
  // the whole view — default to the lowest tier instead.
  const t = tier || 'Low - Review';
  const cls = t.startsWith('Hot') ? 'hot' : t === 'Warm' ? 'warm' : t.startsWith('Cold') ? 'cold' : 'low';
  return `<span class="pill ${cls}">${esc(t)}</span>`;
}
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  // The year was missing, so a date from another year read the same as
  // this year's — include it.
  return isNaN(d) ? esc(iso) : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function daysSince(iso) {
  if (!iso) return 999;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}
function firstNameOf(l) {
  return (l.fullName || '').trim().split(/\s+/)[0] || 'this lead';
}
// Talk track for the Team Briefing view — mirrors the server brief
// logic (worker/src/scoring.js generateBrief) so no schema change or
// extra endpoint is needed.
function talkTrackFor(l) {
  const name = firstNameOf(l);
  if (l.briefFlag === 'No response yet') return `Open with a short re-engagement to ${name}, ask what they need help with, then push to book the discovery call.`;
  if (l.briefFlag === 'Low info') return `Open by asking ${name} what their business does and what outcome they want, then push to book the discovery call.`;
  if (l.aiStatus === 'Fee discussed') return `Pick up the fee conversation with ${name}, confirm budget and timeline early, then push to book the discovery call.`;
  if (l.aiStatus === 'Call booked') return `Confirm the call slot with ${name}, then run the discovery call and map their funnel.`;
  return `Open on what ${name} said they need, confirm budget and timeline early, and push to book the discovery call.`;
}

// --- Batch 28: recommended follow-up ----------------------------------
// The ERP NEVER sends a message from Monish's WhatsApp session. It
// recommends the next message; the team member copies it (or opens
// wa.me) and sends it from their own WhatsApp. Nothing here calls a
// send endpoint, and there is no auto-send path anywhere in this
// feature — the handoff is a Copy button plus a wa.me deep link.
// Drafts follow the Meta agent instructions: 30–35 words, no emojis,
// English, performance-marketer voice, and the Cal.com booking-link
// line ONLY when all four qualification answers are positive AND a
// case study/portfolio is on record (Monish's 30 Nov rule).

// The booking-link line is instruction 5 of the Meta agent, verbatim
// — it is the only draft that carries the Cal.com link, and it is
// only recommended once the full qualification gate has passed.
const BOOKING_LINK_LINE = "I've shared your details and portfolio with our team. To get started, you can also pick a time for a discovery call here: https://cal.com/agency-pipeline/30min. Someone will be with you shortly.";

// Qualification evidence is read ONLY from the team's notes. Two
// things are deliberately NOT treated as evidence:
// - lastAiMessage is the AI's own question, not the lead's answer —
//   a lead whose last AI message asks the ticket question has NOT
//   answered it.
// - the brief echoes the ad source ("came in via ₹2Lakh+ ad"), which
//   would fake a ticket answer for every ad lead.
// Status-derived evidence: Qualified means the four questions were
// answered positively (the pre-qualification rule); Fee discussed
// means budget was talked about.
// Batch 28b — four guards between the notes and the booking gate.
// The bare-keyword scan read the team's own meta-notes as answers:
// Sujal Kadam's correction note ("budget/challenge/₹50k never
// asked", "booking link sent 21:26 per portfolio rule") matched all
// five patterns, and his ₹40,000 ticket (below the ₹1L bar) counted
// as a pass — so the ERP recommended "Send booking link" for the
// lead where the premature link was the original problem.
//  1. Question guard — sentences ending in "?" are a question, not
//     the lead's answer; they are stripped before matching. A "?"
//     followed by a word character is a URL query string ("?dl=1"),
//     not a question mark, and is left alone.
//  2. Negation guard — a note saying a step was "never asked" /
//     "not answered" / "unanswered" / "awaiting answers" forces that
//     step to UNANSWERED, unless an answer-shaped record for that
//     step exists elsewhere in the notes (a stated amount, a
//     "challenge:" description, "ready to invest"). A written
//     correction is deliberate human judgment, so it wins over a
//     bare keyword match and over the status implications below.
//  3. Below-bar ticket — the ticket amount is parsed when stated; a
//     ticket below ₹1,00,000 is NOT a positive answer (Monish's
//     rule: ticket < ₹1L is not positive) and blocks the booking
//     gate. The recommendation becomes a polite close-out.
//  4. Portfolio artefact — a shared artefact (a URL, a .pdf/.pptx
//     filename, or a sharing verb next to portfolio / case study /
//     link / pdf / website), not the bare word "portfolio" ("per
//     portfolio rule" matches nothing).
const TICKET_BAR_RUPEES = 100000;
// Ticket is NOT a bare-keyword pattern any more (batch 28c): a ticket
// answer is a stated amount, read by parseTicketAmount below. The
// bare word "ticket" in "asked ticket value" is the team asking the
// question, not the lead answering it, and must not advance the
// sequence. Portfolio is likewise not a bare keyword — see
// hasPortfolioEvidence below (batch 28b).
const QUAL_EVIDENCE_PATTERNS = {
  budget: /budget|ad spend|advertising budget|monthly spend/i,
  challenge: /challenge|outbound|biggest.{0,30}acquisition/i,
  ready: /ready to invest|50k|50,?000\s*(per month|\/ ?month|\bpm\b|monthly)/i,
  // portfolio is NOT a bare-keyword pattern any more — see
  // hasPortfolioEvidence below (batch 28b).
};
// Strip question sentences: a "?" followed by whitespace, a pipe, or
// end of text is a question mark; the match runs from the last
// sentence boundary (".", "|", newline) to the "?", so the question
// and its intro ("AI asked: ...?") go together and any answer after
// it survives. A "?" followed by a word character (URL query string)
// is not a question mark and is left alone.
function stripQuestionSentences(text) {
  return String(text || '').replace(/[^.|\n]*\?(?=[\s|]|$)/g, '');
}
function formatRupees(n) { return '₹' + Number(n).toLocaleString('en-IN'); }
// Words that belong to another qualification step (or to a negation):
// an amount found past one of these does not belong to the keyword
// being measured — "ticket never asked, budget ₹1L" never reads the
// budget as the ticket.
const STEP_WORDS_RE = /ticket|order value|customer value|\baov\b|budget|ad spend|challenge|outbound|acquisition|ready|invest|50k|50,?000|portfolio|case[- ]study|never asked|not asked|not answered|unanswered|awaiting/i;
function rupeesFrom(num, unit) {
  const n = parseFloat(String(num).replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const u = String(unit || '').toLowerCase();
  if (u === 'lakh' || u === 'lac' || u === 'lakhs' || u === 'lacs' || u === 'l') return n * 100000;
  if (u === 'k' || u === 'thousand') return n * 1000;
  return n;
}
// Batch 28c — an amount is only money when it carries a currency
// marker (₹, Rs, INR) or a unit (lakh/lac/l/k/thousand). A bare
// number is a date, a time or a count: "01 Dec" after "ticket" read
// as ₹1 closed out Aayush Panchal in v36, for a lead with a ₹2.5
// lakh AOV and a call booked that night. Bare numbers are skipped
// and the scan keeps looking for a real amount.
const AMOUNT_RE = /(?:₹|Rs\.?|INR)?\s*([\d,.]+)\s*(lakh|lakhs|lac|lacs|l|k|thousand)?\b/gi;
function isMoneyAmount(am) {
  return /^(?:₹|Rs\.?|INR)/i.test(am[0]) || !!am[2];
}
// Find an amount stated as the value of `keywordRe`: the first money
// amount within 60 chars after the keyword, rejected when another
// step's word or a negation sits between keyword and amount. Returns
// rupees or null.
function amountAfter(text, keywordRe) {
  const t = String(text || '');
  const km = keywordRe.exec(t);
  if (!km) return null;
  const after = t.slice(km.index + km[0].length, km.index + km[0].length + 60);
  AMOUNT_RE.lastIndex = 0;
  let am;
  while ((am = AMOUNT_RE.exec(after)) !== null) {
    // The keyword's own words do not count as "another step" — a
    // repeated "ticket" before the amount is still ticket context.
    // Anything else (budget, challenge, a negation) means the amount
    // belongs to that step, not this one.
    const guardText = after.slice(0, am.index).replace(new RegExp(keywordRe.source, 'gi'), ' ');
    if (STEP_WORDS_RE.test(guardText)) return null;
    if (!isMoneyAmount(am)) continue;
    return rupeesFrom(am[1], am[2]);
  }
  return null;
}
function amountBefore(text, keywordRe) {
  const t = String(text || '');
  const m = /₹\s*([\d,.]+)\s*(lakh|lakhs|lac|lacs|l|k|thousand)?\b[^.|\n]{0,20}?(?:ticket|order value|customer value|\baov\b)/i.exec(t);
  if (!m) return null;
  return rupeesFrom(m[1], m[2]);
}
// Parse the stated ticket amount (rupees) when one is written in
// ticket context. A bare ₹ amount with no ticket keyword is NOT
// parsed — it could be any figure (a budget, a fee); the old bare
// pattern still counts a ₹-lakh amount as ticket evidence, but the
// below-bar judgment needs ticket context.
function parseTicketAmount(text) {
  const t = String(text || '');
  const after = amountAfter(t, /ticket|order value|customer value|\baov\b/i);
  if (after !== null) return after;
  const before = amountBefore(t);
  if (before !== null) return before;
  // Standalone ₹-lakh amount ("₹5L" with no ticket keyword): only
  // when no other step's word precedes it in the same segment, so a
  // budget's ₹1L is never read as the ticket.
  const m = /₹\s*([\d,.]+)\s*(lakh|lakhs|lac|lacs|l)\b/i.exec(t);
  if (!m) return null;
  const segStart = Math.max(t.lastIndexOf('|', m.index), t.lastIndexOf('\n', m.index), t.lastIndexOf(';', m.index)) + 1;
  if (/budget|challenge|ready|portfolio|50k|never asked|not asked|not answered|unanswered/i.test(t.slice(segStart, m.index))) return null;
  return rupeesFrom(m[1], m[2]);
}
// A shared artefact, not the bare word "portfolio": a URL, a
// .pdf/.pptx filename, or a sharing verb ("shared", "sent",
// "attached", "provided") next to portfolio / case study / link /
// pdf / website. "per portfolio rule" matches none of these — and
// the booking link is stripped first, so "booking link sent ... per
// portfolio rule" can never read as a shared portfolio: the link
// that was sent there is OUR Cal.com link, not the lead's artefact.
// The verb and the noun must be close, with only small connector
// words between them ("shared their website", "link shared") — a
// time stamp or "per" in between ("sent 21:26 per portfolio")
// breaks the construction.
function hasPortfolioEvidence(text) {
  const t = String(text || '')
    .replace(/booking[- ]link/gi, ' ')
    .replace(/https?:\/\/cal\.com\S*/gi, ' ');
  if (/https?:\/\/(?!cal\.com)\S+/i.test(t)) return true;
  if (/\b(?!cal\.com)[\w-]+\.(com|in|co|io|ai|net|org|dev|app)\b/i.test(t)) return true;
  if (/\.(pdf|pptx?)\b/i.test(t)) return true;
  const small = String.raw`(?:(?:a|an|the|their|his|her|its|us|with|me|over|was|is|has|been)\s+){0,3}`;
  if (new RegExp(`(shared|sent|attached|provided|gave|give|share)\\s+${small}(portfolio|case[- ]study|pdf|pptx?|website|link|deck|brochure)\\b`, 'i').test(t)) return true;
  if (new RegExp(`(portfolio|case[- ]study|pdf|pptx?|website|link|deck|brochure)\\s+${small}(shared|sent|attached|provided)\\b`, 'i').test(t)) return true;
  return false;
}
// Negation phrases: the question was never put to the lead, or the
// answer never came back. Scoped per step: the phrase and the step's
// keyword must be in the same note segment (segments split on "|",
// ";", newlines and ". " sentence boundaries, so a correction about
// budget cannot leak into the ticket record, and "₹2.5 lakh" is not
// split at its decimal point).
const NEGATION_PHRASES = /never asked|not asked|not answered|never answered|unanswered|awaiting answers?|not yet asked|not yet answered|not been asked|no answer yet/i;
const NEGATION_KEYWORDS = {
  ticket: /ticket|order value|customer value|\baov\b/i,
  budget: /budget|ad spend|advertising budget|monthly spend/i,
  challenge: /challenge|outbound|acquisition/i,
  ready: /ready|50k|50,?000|invest/i,
  portfolio: /portfolio|case[- ]study|website|link/i,
};
function negatedSteps(notes) {
  const out = {};
  const segments = String(notes || '').split(/[|;\n]+/).flatMap((s) => s.split(/\. +/));
  for (const seg of segments) {
    if (!NEGATION_PHRASES.test(seg)) continue;
    for (const [step, re] of Object.entries(NEGATION_KEYWORDS)) {
      if (re.test(seg)) out[step] = true;
    }
  }
  return out;
}
// Answer-shaped evidence: a record that reads like the lead's
// answer, not a bare keyword mention. A negation only overrides a
// bare keyword match — never a real answer.
function hasAnswerShaped(step, text) {
  const t = String(text || '');
  switch (step) {
    case 'ticket': return parseTicketAmount(t) !== null;
    case 'budget': return /no budget|no ad budget/i.test(t) || amountAfter(t, /budget|ad spend|advertising budget|monthly spend/i) !== null;
    case 'challenge': return /challenge\s*[:—–-]/i.test(t) || /challenge[^.|\n]{0,40}(pipeline|outbound|leads|sales|acquisition|customers|growth)/i.test(t);
    case 'ready': return /ready to invest/i.test(t) || /50,?000\s*(per month|\/ ?month|\bpm\b|monthly)/i.test(t) || /ready[^.|\n]{0,20}50k/i.test(t);
    case 'portfolio': return hasPortfolioEvidence(t);
    default: return false;
  }
}
function qualificationEvidence(l) {
  const notes = String((l && l.notes) || '');
  const answerText = stripQuestionSentences(notes);
  const ev = {};
  for (const [k, re] of Object.entries(QUAL_EVIDENCE_PATTERNS)) ev[k] = re.test(answerText);
  ev.portfolio = hasPortfolioEvidence(answerText);
  // Display-only: "no budget" is an answered budget (none), not an
  // unasked question — the sequence advances, and the note says so.
  ev.budgetNone = /no budget|no ad budget/i.test(answerText);
  // Below-bar ticket: a stated amount under ₹1L is not a positive
  // answer and blocks the booking gate (batch 28b).
  ev.ticketAmount = parseTicketAmount(answerText);
  ev.ticketBelowBar = ev.ticketAmount !== null && ev.ticketAmount < TICKET_BAR_RUPEES;
  // Ticket evidence is answer-shaped only (batch 28c): the bare word
  // "ticket" in "asked ticket value" is the team asking, not the lead
  // answering. A ticket answer needs a stated amount (see
  // parseTicketAmount). The Qualified implication below can still
  // set it, and the negation guard / below-bar rule can still clear
  // it afterwards.
  ev.ticket = ev.ticketAmount !== null;
  if (l && l.leadStatus === 'Qualified') { ev.ticket = true; ev.budget = true; ev.challenge = true; ev.ready = true; }
  if (l && l.aiStatus === 'Fee discussed') ev.budget = true;
  // Negation guard: an explicit "never asked" / "not answered" in
  // the notes wins over a bare keyword match and over the status
  // implications above — but never over a real answer. A below-bar
  // ticket always clears the ticket answer, status or not.
  const neg = negatedSteps(notes);
  if (neg.ticket && !hasAnswerShaped('ticket', answerText)) ev.ticket = false;
  if (neg.budget && !hasAnswerShaped('budget', answerText)) ev.budget = false;
  if (neg.challenge && !hasAnswerShaped('challenge', answerText)) ev.challenge = false;
  if (neg.ready && !hasAnswerShaped('ready', answerText)) ev.ready = false;
  if (neg.portfolio && !hasAnswerShaped('portfolio', answerText)) ev.portfolio = false;
  if (ev.ticketBelowBar) ev.ticket = false;
  return ev;
}
function nextQualStep(ev) {
  if (!ev.ticket) return 'ticket';
  if (!ev.budget) return 'budget';
  if (!ev.challenge) return 'challenge';
  if (!ev.ready) return 'ready';
  if (!ev.portfolio) return 'portfolio';
  return 'booking';
}
// The AI has really spoken to this lead (not just the ad-start notice
// or an unreadable-message placeholder). Mirrors the server's
// cleanMessage in worker/src/scoring.js.
function hasRealAiMessage(l) {
  const msg = String((l && l.lastAiMessage) || '').trim();
  if (!msg) return false;
  if (/^This chat started from an ad on Meta/i.test(msg)) return false;
  if (/version of WhatsApp Web doesn't support it/i.test(msg)) return false;
  return true;
}
// Silent after the AI's last message: no reply to re-engage. A lead
// the AI never messaged is NOT silent — they are brand-new.
function isSilentLead(l) {
  return (l && l.briefFlag === 'No response yet') || (l && l.leadStatus === 'No Response') || (l && l.aiStatus === 'Cold / no reply');
}
function followUpHi(l) {
  const first = String((l && l.fullName) || '').trim().split(/\s+/)[0];
  return first ? `Hi ${first},` : 'Hi,';
}
// One question sentence per qualification step, used by the nudge
// drafts (the plain drafts carry their own fuller wording).
const QUAL_QUESTIONS = {
  ticket: 'What is the typical value of a new customer for your business?',
  budget: 'What monthly advertising budget are you prepared to invest to acquire new customers?',
  challenge: 'What is your biggest customer acquisition challenge right now so we can target the fix?',
  ready: 'Are you ready to invest ₹50,000 or more per month if the strategy fits?',
  portfolio: 'Could you share a case study or portfolio link for our team to review?',
};
const QUAL_STEP_LABELS = {
  ticket: 'Ask ticket value',
  budget: 'Ask budget',
  challenge: 'Ask challenge',
  ready: 'Ask ₹50k readiness',
  portfolio: 'Ask for portfolio',
};
// Every draft is 30–35 words with a one-word first name (a nameless
// lead loses one word — "Hi," instead of "Hi Name," — and still
// lands in range). No emojis anywhere.
function followUpDrafts(l) {
  const hi = followUpHi(l);
  return {
    ticket: `${hi} we're Agency Pipeline — we help B2B firms bring in qualified leads and strengthen their pipeline. What is the typical value of a new customer for your business?`,
    budget: `${hi} thanks for sharing that — with your ticket size, the next step is sizing the plan. What monthly advertising budget are you prepared to invest to acquire new customers?`,
    challenge: `${hi} noted on the budget — that gives us room to build a solid plan around your goals. What is your biggest customer acquisition challenge right now so we can target the fix?`,
    ready: `${hi} thanks — your challenge is exactly what our system is built to fix. Are you ready to invest ₹50,000 or more per month in performance marketing if the strategy fits your business?`,
    portfolio: `${hi} thanks — you're a strong fit for what we do. Could you share a case study, portfolio or website link so our team can review it before the discovery call?`,
    booking: BOOKING_LINK_LINE,
    preCall: `${hi} looking forward to our discovery call. Could you share where you're based and what a typical project is worth, so we can come prepared with a plan for you?`,
    fee: `${hi} picking up on the fee discussion — once we lock the budget and timeline, we can start building your pipeline. Shall we book the discovery call this week?`,
    proposal: `${hi} checking in on the proposal we sent — happy to walk through the plan and numbers on a quick call. What time works for you this week to go over it?`,
    negotiation: `${hi} let's close the loop on the proposal — tell me what needs to change for us to start, and I'll get the updated plan across to you today.`,
    partner: `${hi} checking in — did you get a chance to speak with your partner about the plan? Happy to answer any questions they had, so you can decide together.`,
    welcome: `${hi} welcome aboard — we're excited to start building your pipeline together. Our team will share the onboarding plan and the first steps shortly, so we can get moving this week.`,
    // Batch 28b — below-bar close-out: the ticket is already known
    // and below the ₹1L bar, so the paid offer does not fit whatever
    // the other answers say. A polite close-out beats dragging the
    // lead through qualification or ghosting them; the door stays
    // open if their ticket grows.
    'below-bar': `${hi} thanks for sharing — with a client value below ₹1 lakh, our plans are built for larger tickets, so we're not the right fit right now. If that grows, we'd love to reconnect.`,
  };
}
function nudgeDraft(l, step) {
  return `${followUpHi(l)} following up — we help B2B firms turn cold traffic into qualified opportunities with ads and funnels. ${QUAL_QUESTIONS[step]}`;
}
// Pure: the recommendation for a lead, recomputed from the record on
// every call — openLead and the To-do renders call it fresh each
// time, so a drag or an edit can never leave a stale draft on
// screen. Returns { state, label, note, draft } — draft is null when
// no follow-up should be sent. Precedence: dead statuses first, then
// the most specific live state (call booked / partner / proposal /
// negotiation / fee), then the qualification sequence.
function recommendFollowUp(l) {
  const lead = l || {};
  const ev = qualificationEvidence(lead);
  const evidenceNote = `On record — ticket ${ev.ticketBelowBar ? 'below-bar' : ev.ticket ? '✓' : '—'} · budget ${ev.budget ? (ev.budgetNone ? 'none' : '✓') : '—'} · challenge ${ev.challenge ? '✓' : '—'} · ₹50k ${ev.ready ? '✓' : '—'} · portfolio ${ev.portfolio ? '✓' : '—'}`;
  const drafts = followUpDrafts(lead);
  if (DEAD_STATUSES.includes(lead.leadStatus)) {
    return {
      state: 'none', label: 'No follow-up',
      note: `No follow-up recommended — this lead is ${lead.leadStatus}${lead.reason ? ` (${lead.reason})` : ''}. The team already worked this lead; messaging again would re-open a closed thread.`,
      draft: null, evidence: ev,
    };
  }
  if (lead.leadStatus === 'Won - Client') {
    return { state: 'welcome', label: 'Welcome message', note: 'Won client — send a short welcome, then move to onboarding.', draft: drafts.welcome, evidence: ev };
  }
  if (lead.aiStatus === 'Call booked' || lead.dealStage === 'Discovery call') {
    return { state: 'pre-call', label: 'Pre-call message', note: 'A call is booked — confirm the slot and ask what to prepare.', draft: drafts.preCall, evidence: ev };
  }
  if (lead.aiStatus === 'Waiting on partner') {
    return { state: 'partner', label: 'Partner check-in', note: 'They are waiting on their partner — a polite check-in keeps the call on the table.', draft: drafts.partner, evidence: ev };
  }
  if (lead.dealStage === 'Proposal') {
    return { state: 'proposal', label: 'Proposal follow-up', note: 'A proposal is out — check in and offer to walk through it.', draft: drafts.proposal, evidence: ev };
  }
  if (lead.dealStage === 'Negotiation') {
    return { state: 'negotiation', label: 'Negotiation close', note: 'In negotiation — ask what needs to change to start.', draft: drafts.negotiation, evidence: ev };
  }
  if (lead.aiStatus === 'Fee discussed') {
    return { state: 'fee', label: 'Fee follow-up', note: 'Fees were discussed — confirm budget and timeline, then push to book the call.', draft: drafts.fee, evidence: ev };
  }
  // Batch 28b — below-bar ticket: the ticket is already known and
  // under the ₹1L bar, so the booking gate is closed whatever the
  // other answers say — never the booking link. This sits after the
  // stage branches on purpose: a booked call, a proposal, a
  // negotiation or a fee conversation already exists, so the
  // stage-specific follow-up wins there; the gate protects the
  // qualification sequence only.
  if (ev.ticketBelowBar) {
    return { state: 'below-bar', label: 'Below ticket bar — polite close-out', note: `Ticket ${formatRupees(ev.ticketAmount)} is below the ₹1 lakh bar, so the paid performance offer does not fit — a polite close-out keeps the door open instead of pushing qualification. ${evidenceNote}`, draft: drafts['below-bar'], evidence: ev };
  }
  if (!lead.leadStatus || !LEAD_STATUSES.includes(lead.leadStatus)) {
    return { state: 'unknown', label: 'Ask ticket value', note: 'Lead status is not recorded, so the next step cannot be determined from the record — asking the first qualification question is the safe default.', draft: drafts.ticket, evidence: ev };
  }
  const step = nextQualStep(ev);
  if (step === 'booking') {
    return { state: 'booking-link', label: 'Send booking link', note: 'All four qualification answers and a portfolio are on record — the booking link can go now (Meta instruction 5).', draft: drafts.booking, evidence: ev };
  }
  if (!hasRealAiMessage(lead)) {
    return { state: 'ask-' + step, label: QUAL_STEP_LABELS[step], note: `Brand-new lead — the AI has not messaged them yet. First message: greeting + ${QUAL_STEP_LABELS[step].toLowerCase()}. ${evidenceNote}`, draft: drafts[step], evidence: ev };
  }
  if (isSilentLead(lead)) {
    return { state: 'nudge-' + step, label: 'Nudge — ' + QUAL_STEP_LABELS[step].toLowerCase(), note: `No reply yet — a short re-engagement that re-asks the next question. ${evidenceNote}`, draft: nudgeDraft(lead, step), evidence: ev };
  }
  return { state: 'ask-' + step, label: QUAL_STEP_LABELS[step], note: `Next question in the qualification sequence. ${evidenceNote}`, draft: drafts[step], evidence: ev };
}
// Short label for the To-do card hint (one muted line, no draft text
// on the card — the full draft lives in the lead detail).
function todoFollowUpLabel(l) { return recommendFollowUp(l).label; }
// Pure HTML for the lead-detail section. Copy + wa.me only; there is
// deliberately no send button and no API call in this section.
// `idSuffix` lets the meeting-info panel reuse this section without
// duplicating the copy button's id (both modals live in the DOM).
function followUpSectionHtml(l, idSuffix = '') {
  const rec = recommendFollowUp(l);
  if (!rec.draft) {
    return `<div class="card followup-rec"><h3>Recommended follow-up</h3>
      <p><strong>${esc(rec.label)}</strong></p>
      <p class="muted">${esc(rec.note)}</p>
      <p class="muted">Nothing to send — the team sends follow-ups from their own WhatsApp when they choose to.</p></div>`;
  }
  const wa = waHrefWithText(l.whatsappNumber, rec.draft);
  return `<div class="card followup-rec"><h3>Recommended follow-up</h3>
    <p><strong>${esc(rec.label)}</strong> <span class="muted">— ${esc(rec.note)}</span></p>
    <p class="followup-draft">${esc(rec.draft)}</p>
    <div class="modal-actions">
      <button class="btn-secondary" id="lm-copy-followup${idSuffix}" type="button">Copy message</button>
      ${wa ? `<a class="btn-wa" href="${esc(wa)}" target="_blank" rel="noopener">Open in WhatsApp</a>` : '<span class="muted">No WhatsApp number on this lead.</span>'}
    </div>
    <p class="muted">Suggestion only — nothing is sent from here. Copy it or open WhatsApp and send it from your own WhatsApp.</p></div>`;
}
// Pure: wa.me link with the draft pre-filled (same +91 rule as
// waHref). The whole draft is one URL-encoded text param, so a link
// inside the draft (the Cal.com URL) stays inside the message.
function waHrefWithText(number, text) {
  const base = waHref(number);
  if (!base) return '';
  return base + '?text=' + encodeURIComponent(text || '');
}
// Copy the recommended draft to the clipboard. Returns true on
// success; false when the browser offers no clipboard (the team can
// still select the text by hand — the draft is on screen).
async function copyFollowUpDraft(text) {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      toast('Message copied.');
      return true;
    }
  } catch (_) { /* fall through to the textarea fallback */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast('Message copied.');
    return true;
  } catch (_) {
    toast('Copy failed — select the text manually.');
    return false;
  }
}
// Conversion between two consecutive deal stages, count-based:
// "X% (n/m)" where m is the previous stage's count and n this stage's.
// "—" when the previous stage is empty (nothing to convert from).
function stageConversion(n, m) {
  if (!m) return '—';
  return `${Math.round((n / m) * 100)}% (${n}/${m})`;
}
function selectOptions(list, current) {
  // If the stored value is not in the dropdown (e.g. a sheet value
  // spelled differently), keep it as an option instead of silently
  // resetting the field to the first option on the next save.
  const opts = list.slice();
  if (current && !opts.includes(current)) opts.unshift(current);
  return opts.map((v) => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(v)}</option>`).join('');
}

// --- Dashboard (Pipeline layout) — pure helpers, tested in
// test-dashboard.mjs. Every number comes from the lead rows the
// Worker returns; this ERP holds lead data only, so no ad-spend
// figure is ever invented.
let dashPeriod = 30; // days shown: 7 / 30 / 90
// Render token: the dashboard re-renders from three API calls, so a
// slow render started by an earlier tap must not overwrite a newer
// one — each render bails out once a newer render has started.
let dashRenderToken = 0;
const OPEN_STAGES = ['New', 'Contacted', 'Discovery call', 'Proposal', 'Negotiation'];
// IST calendar-day key (YYYY-MM-DD). firstContactAt is UTC ISO; a UTC
// bucket would put a 2am-IST lead on the previous day.
function istDayKey(ms) {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}
function inPeriod(iso, days, nowMs) {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return !isNaN(t) && t >= nowMs - days * 86400000 && t <= nowMs;
}
// ₹1.9 L / ₹67k / ₹752 — the reference dashboard's compact money form.
function fmtINR(n) {
  const v = Math.round(Number(n) || 0);
  if (v >= 100000) return '₹' + ((v / 100000).toFixed(1).replace(/\.0$/, '')) + ' L';
  if (v >= 1000) return '₹' + ((v / 1000).toFixed(1).replace(/\.0$/, '')) + 'k';
  return '₹' + v.toLocaleString('en-IN');
}
// Open deal value: deal values on stages that can still close.
// Batch 23: a deal is open only while its stage can still close
// AND the lead itself is not dead — a Disqualified / Lost / Spam
// lead still sits on dealStage 'New' (the pull's default), so
// without this the Dashboard counted all 89 leads as "open deals"
// and their values as pipeline.
const DEAD_STATUSES = ['Disqualified', 'Lost', 'Spam'];
function isOpenDeal(l) {
  return !!l && OPEN_STAGES.includes(l.dealStage) && !DEAD_STATUSES.includes(l.leadStatus);
}
function openPipelineValue(leads) {
  return (leads || []).reduce((a, l) => a + (isOpenDeal(l) ? (Number(l.dealValue) || 0) : 0), 0);
}
// Leads → Qualified → Calls booked → Won, with each step as a share
// of the previous step (— when there is nothing to convert from).
function funnelStats(leads) {
  const list = leads || [];
  const total = list.length;
  const qualified = list.filter((l) => l.leadStatus === 'Qualified').length;
  const callBooked = list.filter((l) => l.aiStatus === 'Call booked').length;
  const won = list.filter((l) => l.dealStage === 'Won').length;
  const pct = (n, m) => (m ? Math.round((n / m) * 100) : null);
  return { total, qualified, callBooked, won, qualifiedPct: pct(qualified, total), callBookedPct: pct(callBooked, qualified), wonPct: pct(won, callBooked) };
}
function sourceStats(leads) {
  const map = {};
  for (const l of leads || []) {
    const s = l.source || 'Other';
    const row = map[s] || (map[s] = { source: s, leads: 0, qualified: 0, pipeline: 0 });
    row.leads += 1;
    if (l.leadStatus === 'Qualified') row.qualified += 1;
    if (isOpenDeal(l)) row.pipeline += Number(l.dealValue) || 0;
  }
  return Object.values(map).sort((a, b) => b.pipeline - a.pipeline || b.leads - a.leads);
}
// One bucket per day in the period (oldest → newest), counting all
// leads and qualified leads by first-contact day.
function dailySeries(leads, days, nowMs) {
  const buckets = new Map();
  for (let i = days - 1; i >= 0; i--) {
    const key = istDayKey(nowMs - i * 86400000);
    buckets.set(key, { date: key, total: 0, qualified: 0 });
  }
  for (const l of leads || []) {
    if (!l.firstContactAt) continue;
    const b = buckets.get(istDayKey(new Date(l.firstContactAt).getTime()));
    if (!b) continue;
    b.total += 1;
    if (l.leadStatus === 'Qualified') b.qualified += 1;
  }
  return [...buckets.values()];
}
// Batch 31: "1 Dec 2026" for a YYYY-MM-DD IST day key — chart
// tooltip + Leads date chip.
function chartDayLabel(key) {
  return new Date(key + 'T00:00:00+05:30').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}
// Batch 31: the tooltip line for one chart day.
function chartDayTip(d) {
  return `${chartDayLabel(d.date)} — ${d.total} lead${d.total === 1 ? '' : 's'} · ${d.qualified} qualified`;
}
// Batch 31: one tap/click on a chart day. A mouse click opens the
// filtered Leads view at once (the hover already showed the numbers);
// a touch tap shows the tooltip first and opens on the second tap of
// the same day, so the numbers are readable on a phone before the
// view changes. Returns the action + the new armed day.
function chartDayTap(armedDay, dayKey, pointerType) {
  if (pointerType === 'mouse' || pointerType === 'pen' || armedDay === dayKey) return { action: 'open', armedDay: '' };
  return { action: 'tip', armedDay: dayKey };
}
// Batch 32: emphasise one chart day's dots — the only hover / tap /
// focus indication on the chart (no background band). Passing '' (or
// a day with no dots) clears every dot. The dots carry data-day so
// the two dots of a day are found without touching the hit rects.
function setChartActiveDay(chartWrap, dayKey) {
  if (!chartWrap) return;
  chartWrap.querySelectorAll('.chart-dot-all').forEach((dot) => dot.classList.toggle('chart-dot-active', dot.dataset.day === dayKey));
  chartWrap.querySelectorAll('.chart-dot-qual').forEach((dot) => dot.classList.toggle('chart-dot-active', dot.dataset.day === dayKey));
}
// Two-line SVG chart (grey = all leads, blue + fill = qualified).
// Pure string output — no chart library, no network.
// Batch 31: each day gets an invisible hit rect (the tap target) and
// a visible dot on each line, so the chart is interactive: hover /
// tap a day for its numbers, click / second tap to open the Leads
// view filtered to leads created that day.
function dailyChartSvg(series) {
  if (!series || !series.length) return '';
  const W = 600, H = 200, PL = 34, PB = 22, PT = 10, PR = 8;
  const max = Math.max(1, ...series.map((d) => d.total));
  const x = (i) => PL + (series.length <= 1 ? 0 : (i * (W - PL - PR)) / (series.length - 1));
  const y = (v) => PT + (1 - v / max) * (H - PB - PT);
  const line = (key) => series.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(d[key]).toFixed(1)}`).join(' ');
  const area = `${line('qualified')} L${x(series.length - 1).toFixed(1)},${y(0).toFixed(1)} L${x(0).toFixed(1)},${y(0).toFixed(1)} Z`;
  const label = (d) => new Date(d.date + 'T00:00:00+05:30').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  const mid = Math.floor((series.length - 1) / 2);
  const gridVals = [0, Math.ceil(max / 2), max];
  // Hit rect per day: half a day-step each side (whole width for a
  // single-day series), full chart height — a finger-width target
  // even when two days sit a few pixels apart.
  const step = series.length <= 1 ? 0 : (W - PL - PR) / (series.length - 1);
  const hit = series.map((d, i) => {
    const x0 = series.length <= 1 ? PL : Math.max(PL, x(i) - step / 2);
    const x1 = series.length <= 1 ? W - PR : Math.min(W - PR, x(i) + step / 2);
    return `<rect class="chart-hit" data-day="${esc(d.date)}" x="${x0.toFixed(1)}" y="0" width="${Math.max(1, x1 - x0).toFixed(1)}" height="${H}" tabindex="0" role="button" aria-label="${esc(chartDayTip(d))} — tap to open those leads"/>`;
  }).join('');
  // Batch 32: each dot carries its day (data-day) so the active-day
  // emphasis can find a day's two dots without touching the hit rects.
  const dots = series.map((d, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(d.total).toFixed(1)}" r="3" class="chart-dot-all" data-day="${esc(d.date)}"/><circle cx="${x(i).toFixed(1)}" cy="${y(d.qualified).toFixed(1)}" r="3" class="chart-dot-qual" data-day="${esc(d.date)}"/>`).join('');
  return `<svg class="dash-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Leads and qualified leads per day">${gridVals.map((v) => `<line x1="${PL}" y1="${y(v)}" x2="${W - PR}" y2="${y(v)}" class="chart-grid"/><text x="${PL - 6}" y="${y(v) + 4}" class="chart-axis" text-anchor="end">${v}</text>`).join('')}<path d="${area}" class="chart-area"/><path d="${line('total')}" class="chart-line-all" fill="none"/><path d="${line('qualified')}" class="chart-line-qual" fill="none"/>${dots}${hit}<text x="${x(0)}" y="${H - 6}" class="chart-axis">${esc(label(series[0]))}</text><text x="${x(mid)}" y="${H - 6}" class="chart-axis" text-anchor="middle">${esc(label(series[mid]))}</text><text x="${x(series.length - 1)}" y="${H - 6}" class="chart-axis" text-anchor="end">${esc(label(series[series.length - 1]))}</text></svg>`;
}

// --- Dashboard -------------------------------------------------------
// Batch 16: synchronous hero update for the period toggle. The
// per-day figure is total-for-period / period, recomputed from the
// leads the last render already loaded (loadLeads caches them in
// leadsCache), so the number on screen matches the newly selected
// period at once instead of waiting for the async re-render (three
// API calls) — on a slow connection the old figure stayed visible
// and read as the previous period's rate. The async re-render that
// follows still refreshes everything from the server.
function updatePeriodHero(view) {
  if (!Array.isArray(leadsCache)) return;
  const totalEl = view.querySelector('[data-hero-total-num]');
  const perDayEl = view.querySelector('[data-per-day]');
  if (!totalEl && !perDayEl) return;
  const total = leadsCache.filter((l) => inPeriod(l.firstContactAt, dashPeriod, Date.now())).length;
  if (totalEl) totalEl.textContent = String(total);
  if (perDayEl) perDayEl.textContent = `${(total / dashPeriod).toFixed(1)} per day`;
}

// --- Batch 21: upcoming meetings on the Dashboard -------------------
// The people with upcoming meets, at the very top of the Dashboard:
// name, day + time, business / status / deal value when the meet
// matches a lead, and Call + WhatsApp buttons when a phone is known.
// Data comes from the SAME endpoint the Calendar view already uses
// (GET /api/calendar/google?month=) — this month + next month, so the
// 7-day window survives a month boundary. No new Worker endpoint:
// the live Worker is still v1.0.10 and the calendar endpoint already
// exists there. A failed fetch (calendar not connected) renders the
// empty state — it never breaks the Dashboard.
const UPCOMING_MEETINGS_DAYS = 7;
const UPCOMING_MEETINGS_MAX = 8;

// Batch 21c: dedupe calendar events by id. The Worker's month query
// is widened by 1 day on each side (worker/src/calendar.js
// listGoogleEvents), so the Dashboard's three parallel month fetches
// (previous + this + next) OVERLAP: an event starting 30 Nov–1 Dec
// is returned by BOTH the November and the December fetch. The
// Dashboard concatenated the three lists without deduping, so those
// meets rendered twice on the live Dashboard (v26, 1 Dec 15:01 IST —
// Sujal, Aayush, Saroop, Rahul, Prasad, Sahil, Jeremy doubled, while
// 28–29 Nov meets, outside the overlap, showed once). v25 never
// showed it: it fetched only two months, and the Dec/Jan overlap
// held no meets. First occurrence wins; an event with no id is keyed
// by start + summary. The render itself already replaces the whole
// Dashboard (view.innerHTML = …), so there is no append-without-clear
// anywhere on the Dashboard — the duplication was in the merged data,
// not in the DOM write.
function dedupeEvents(events) {
  const seen = new Set();
  return (events || []).filter((e) => {
    if (!e) return false;
    const key = e.id || `${e.start || ''}|${e.summary || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Batch 21c: expand/collapse state for the meetings sections —
// module-level so it survives the re-render the toggle triggers.
// Defaults collapsed (the 8-row cap); a toggle re-renders with the
// full list, a second toggle collapses back.
const meetExpanded = { upcoming: false, past: false };

// Pure: the person a calendar event is with. Event titles are
// "Call with <Name>"; anything else is matched on the whole title.
function meetingPersonName(summary) {
  const s = String(summary || '').trim();
  const m = s.match(/^call with\s+(.+)$/i);
  return m ? m[1].trim() : s;
}

// Pure: "Today" / "Tomorrow" / "Wed 2 Dec" for an event start, in IST.
function meetDayLabel(iso, nowMs) {
  const key = istDateKey(iso);
  const todayKey = new Date(nowMs).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const tomorrowKey = new Date(nowMs + 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  if (key === todayKey) return 'Today';
  if (key === tomorrowKey) return 'Tomorrow';
  try {
    return new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  } catch { return key; }
}

// Pure: timed events whose end is still in the future and whose start
// is within `days` days, in time order. An in-progress meet (started,
// not yet ended) counts — it is still upcoming for the person. All-day
// events are not meets and never appear. Returns the capped page plus
// the full count, so the section can say how many more there are.
function upcomingMeetings(events, nowMs, days = UPCOMING_MEETINGS_DAYS, max = UPCOMING_MEETINGS_MAX) {
  const horizon = nowMs + days * 86400000;
  // Batch 21c: dedupe first — the merged month fetches can carry the
  // same event twice (see dedupeEvents), and the selector must never
  // hand the section a doubled list, whatever its caller passed in.
  const all = dedupeEvents(events)
    .filter((e) => e && e.start && String(e.start).includes('T'))
    .map((e) => ({ e, s: Date.parse(e.start), en: e.end && String(e.end).includes('T') ? Date.parse(e.end) : Date.parse(e.start) }))
    .filter((x) => !Number.isNaN(x.s) && !Number.isNaN(x.en) && x.en > nowMs && x.s < horizon)
    .sort((a, b) => a.s - b.s)
    .map((x) => x.e);
  return { items: all.slice(0, max), total: all.length };
}

// Pure: match a meet to a lead by name, case-insensitively. Exact
// full-name match first (shared name: Call booked, then a next
// follow-up). Fallback: the event title is a first name — "Call with
// Saroop" links the unique lead whose first name is Saroop. A first
// name shared by two or more leads is ambiguous — return null rather
// than guess. No match returns null — the meet still shows, just
// without action buttons.
function matchLeadForMeeting(name, leads) {
  const want = String(name || '').trim().toLowerCase();
  if (!want) return null;
  const exact = (leads || []).filter((l) => String(l.fullName || '').trim().toLowerCase() === want);
  if (exact.length) {
    const rank = (l) => (l.aiStatus === 'Call booked' ? 0 : l.nextFollowUp ? 1 : 2);
    return exact.slice().sort((a, b) => rank(a) - rank(b))[0];
  }
  const firstName = (l) => String(l.fullName || '').trim().split(/\s+/)[0].toLowerCase();
  const firsts = (leads || []).filter((l) => firstName(l) && firstName(l) === want);
  return firsts.length === 1 ? firsts[0] : null;
}

// --- Batch 25: phone from the event description -----------------------
// Cal.com booking descriptions carry a labeled field — "Whatsapp
// Number: +919912526055" (value same line or next line). The ERP
// never read it, so meets with no lead record (S V Mounika) or a
// different booking name (daksh — Damah's number +916284500902)
// showed no Call / WhatsApp buttons. The Worker does the same parse
// in mapEvent and sends it as ev.phone; the frontend falls back to
// parsing the description itself when the field is absent (the live
// Worker v1.0.10 sends no phone). Both parsers share these rules,
// tested against the same fixtures: labeled field first, then any
// valid Indian mobile in the text; junk ("rrf", "vghv"), short
// numbers, dates, emails and URLs never count.
function digitsOf(s) { return String(s || '').replace(/\D/g, ''); }

// Pure: a raw candidate → canonical '+91XXXXXXXXXX', or ''. A 12-digit
// number starting 91 drops the prefix; an 11-digit number starting 0
// drops the 0; a bare 10-digit number must start 6–9. Anything else
// (short numbers, landline-looking, too long) is not a mobile.
function normalizeIndianMobile(raw) {
  const d = digitsOf(raw);
  if (!d) return '';
  let ten = '';
  if (d.length === 12 && d.startsWith('91')) ten = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) ten = d.slice(1);
  else if (d.length === 10) ten = d;
  else return '';
  if (!/^[6-9]/.test(ten)) return '';
  return '+91' + ten;
}

// Pure: the phone in a calendar event description, or ''.
function parsePhoneFromDescription(desc) {
  const text = String(desc || '');
  if (!text) return '';
  // 1. Labeled Cal.com field — value same line or next line.
  const labelIdx = text.search(/whats?app\s*number/i);
  if (labelIdx >= 0) {
    const after = text.slice(labelIdx).replace(/^whats?app\s*number\s*:?/i, '').replace(/^[\s:–-]+/, '');
    const m = after.match(/^\+?[\d][\d\s\-]{7,15}/);
    if (m) {
      const n = normalizeIndianMobile(m[0]);
      if (n) return n;
    }
    // Labeled value was junk ("rrf") — fall through to the scan.
  }
  // 2. Generic scan: first valid Indian mobile anywhere in the text.
  // The lookarounds keep a 10-digit run from matching inside a
  // longer digit string (a date, a Meet code, a booking URL).
  const re = /(?:^|[^\d])(\+?91[\s\-]*)?([6-9]\d{4}[\s\-]?\d{5})(?!\d)/g;
  let m;
  while ((m = re.exec(text))) {
    const n = normalizeIndianMobile((m[1] || '') + m[2]);
    if (n) return n;
  }
  return '';
}

// The phone for a meeting: the Worker's mapEvent phone when present
// (v1.0.12+), else parsed from the description here. Validated the
// same way either way — a junk ev.phone never becomes a button.
function meetingDescPhone(ev) {
  const fromWorker = normalizeIndianMobile(ev && ev.phone);
  if (fromWorker) return fromWorker;
  return parsePhoneFromDescription(ev && ev.description);
}

// Pure: match a lead by phone number (digits only), or null.
function matchLeadForMeetingByNumber(phone, leads) {
  const digits = digitsOf(phone);
  if (!digits) return null;
  return (leads || []).find((l) => digitsOf(l.whatsappNumber) === digits) || null;
}

// Pure: resolve a meeting to a lead AND a phone. Name first
// (unchanged behaviour); then the phone parsed from the description
// matched against lead numbers (daksh → Damah); then the parsed
// phone on its own (Mounika — no lead record, but the row still gets
// working buttons). Returns { lead, phone }.
function resolveMeetingContact(ev, leads) {
  const leadByName = matchLeadForMeeting(meetingPersonName(ev.summary), leads);
  const descPhone = meetingDescPhone(ev);
  if (leadByName) return { lead: leadByName, phone: leadByName.whatsappNumber || descPhone };
  if (!descPhone) return { lead: null, phone: '' };
  const leadByNumber = matchLeadForMeetingByNumber(descPhone, leads);
  if (leadByNumber) return { lead: leadByNumber, phone: leadByNumber.whatsappNumber || descPhone };
  return { lead: null, phone: descPhone };
}

// Pure: wa.me link for a number — same +91 rule as telHref.
function waHref(number) {
  const digits = String(number || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return 'https://wa.me/91' + digits;
  return 'https://wa.me/' + digits;
}

// Pure HTML for the section. `meetings` is upcomingMeetings() (or
// pastMeetings()) output; `leads` is the view's scoped lead
// list. Rows with a matched lead open it on click; the Call /
// WhatsApp / View info buttons stop that click. The Call button
// never dials directly — it goes through confirmAndCall, the same
// confirm the lead detail uses. There is no tel: link anywhere in
// this markup. `opts` picks the heading / empty text /
// data-attribute prefix: the default is the upcoming section
// (data-meet-call …); the past section passes prefix 'past'
// (data-past-call …) because the two sections share a page and their
// buttons need distinct attributes.
function upcomingMeetingsHtml(meetings, leads, nowMs, opts = {}) {
  const title = opts.title || 'Upcoming meetings';
  const emptyText = opts.empty || 'No upcoming meetings';
  const moreWord = opts.moreWord || 'upcoming';
  const p = opts.prefix ? opts.prefix + '-' : '';
  // Batch 21c: the "+N more" label is a real expand/collapse button
  // (it was static text, so the hidden rows — e.g. Mounika's 9pm meet
  // behind "+2 more" — were unreachable). `cap` is the collapsed page
  // size; `expanded` flips the label to "Show fewer". The button only
  // renders when there really are more meetings than the cap.
  const cap = opts.cap || UPCOMING_MEETINGS_MAX;
  const expanded = !!opts.expanded;
  if (!meetings || !meetings.items.length) {
    return `<div class="card" data-meetings><h2>${esc(title)}</h2><p class="muted empty">${esc(emptyText)}</p></div>`;
  }
  const rows = meetings.items.map((e, i) => {
    const name = meetingPersonName(e.summary);
    // Batch 25: the phone comes from the matched lead OR from the
    // event description (Mounika: no lead record; daksh: number
    // matches Damah). A row with a phone always gets Call/WhatsApp.
    const { lead, phone } = resolveMeetingContact(e, leads);
    const bits = [];
    if (lead) {
      if (lead.business) bits.push(lead.business);
      if (lead.aiStatus) bits.push(lead.aiStatus);
      if (lead.leadStatus && lead.leadStatus !== 'New') bits.push(lead.leadStatus);
      if (Number(lead.dealValue) > 0) bits.push('Deal ' + fmtINR(lead.dealValue));
    }
    const when = `${meetDayLabel(e.start, nowMs)} · ${istTime(e.start)}${e.end && String(e.end).includes('T') ? ' – ' + istTime(e.end) : ''}`;
    // Batch 21b: every row gets View info — alongside Call / WhatsApp
    // on matched rows, and on its own when there is no lead to call.
    // View info on a matched row opens the lead detail (same as the
    // row click); on an unmatched row it opens the meeting-info panel.
    const actions = `<div class="meet-actions">${phone
      ? `<button type="button" class="btn-call" data-${p}meet-call="${i}">Call</button><a class="btn-wa" href="${esc(waHref(phone))}" target="_blank" rel="noopener">WhatsApp</a>`
      : ''}<button type="button" class="btn-info" data-${p}meet-info="${i}">View info</button></div>`;
    // Batch 21d: compact two-line rows — line 1 is name + day/time on
    // one line; line 2 (muted) folds business · status · phone into a
    // single meta line. The old four-line layout (name / when / bits /
    // phone) made every meet eat ~100px of Dashboard height.
    const meta = [...bits, phone].filter(Boolean).join(' · ');
    return `<div class="meet-row${lead ? ' row-link' : ''}"${lead ? ` data-${p}meet-lead="${lead.id}"` : ''}>
      <div class="meet-info"><div class="meet-line1"><strong>${esc(name || e.summary || '(No title)')}</strong><span class="meet-when">${esc(when)}</span></div>
        ${meta ? `<div class="meet-meta muted">${esc(meta)}</div>` : ''}
      </div>${actions}</div>`;
  }).join('');
  const hidden = meetings.total - meetings.items.length;
  const more = meetings.total > cap
    ? `<button type="button" class="btn-link meet-more" data-${p}meet-more="${opts.prefix || 'upcoming'}">${expanded ? `Show fewer ${moreWord} meetings` : `+${hidden} more ${moreWord} meeting${hidden === 1 ? '' : 's'}`}</button>`
    : '';
  return `<div class="card" data-meetings><h2>${esc(title)}</h2><div class="meet-list">${rows}</div>${more}</div>`;
}

// Batch 21b — past meetings. Meets whose END is in the past, within
// the last 14 days, most recent first, capped at 8 with the full
// count kept. An in-progress meet (started, not ended) is still
// upcoming, never past. All-day events are not meets.
const PAST_MEETINGS_DAYS = 14;
const PAST_MEETINGS_MAX = 8;

function pastMeetings(events, nowMs, days = PAST_MEETINGS_DAYS, max = PAST_MEETINGS_MAX) {
  const cutoff = nowMs - days * 86400000;
  // Batch 21c: dedupe first — same overlapping-fetch cause as
  // upcomingMeetings (see dedupeEvents).
  const all = dedupeEvents(events)
    .filter((e) => e && e.start && String(e.start).includes('T'))
    .map((e) => ({ e, s: Date.parse(e.start), en: e.end && String(e.end).includes('T') ? Date.parse(e.end) : Date.parse(e.start) }))
    .filter((x) => !Number.isNaN(x.s) && !Number.isNaN(x.en) && x.en <= nowMs && x.en > cutoff)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.e);
  return { items: all.slice(0, max), total: all.length };
}

// Same rows as upcoming — same matching, same buttons, same
// View-info panel — just a different heading, window and
// data-attribute prefix.
function pastMeetingsHtml(meetings, leads, nowMs, opts = {}) {
  return upcomingMeetingsHtml(meetings, leads, nowMs, { title: 'Past meetings', empty: 'No past meetings', moreWord: 'past', prefix: 'past', cap: PAST_MEETINGS_MAX, expanded: !!opts.expanded });
}

// Batch 21b — meeting-info panel body (pure). For a meet with no ERP
// lead, View info opens this in the existing #event-modal: everything
// the calendar event carries, and nothing else. Person + day/time are
// always there; calendar, description, attendees, meeting notes and
// the Meet / Calendar links render only when the event actually has
// them — never an empty label, never invented data. The live Worker
// is still v1.0.10 (pre-batch-17), so description / attendees /
// hangoutLink / attachments may be absent from the live endpoint;
// with just a title + time the panel is still clean. The description
// is escaped plain text — formatEventDescription also pulls Cal.com
// booking fields (Average Order Value …) into a labelled grid when
// they are present.
//
// Meeting notes: one link row per event attachment
// (ev.attachments[] with title + fileUrl — the "Notes by Gemini"
// docs the calendar events carry). Batch 29 maps them in the
// Worker's mapEvent, so the link lights up once that Worker ships;
// until then the frontend renders them when present and never
// invents a link when there is none. Team-attached notes live in
// D1 (meeting_notes) and render under "Meeting notes" below — the
// old frontend-only lead.meetingNotesUrl hook is gone, replaced by
// the D1-backed attach form.
//
// Batch 29 — the meeting as a lead. A meeting with no ERP lead
// gets the same treatment as a lead: an "Add as lead" button that
// creates the lead from the meeting data through the existing
// POST /api/leads path, and a Recommended follow-up computed from
// the meeting description with the v37 evidence engine (see
// meetingPseudoLead). No email is stored on the lead: the leads
// table has no email column, and putting the booking email in the
// notes would fake portfolio evidence (its domain matches the
// portfolio check) — the email stays on the meeting record, in the
// panel's Attendees list.
// Pure: one labeled Cal.com field out of a description, or ''.
function meetingFieldValue(desc, re) {
  const m = String(desc || '').match(re);
  return m ? m[1].trim() : '';
}
// Pure: the POST /api/leads body for this meeting, or null when no
// phone parses (the ERP requires a WhatsApp number, so no button).
// Business comes from "Your Business Description:", the deal value
// from the stated AOV (a range like "2-5L" parses to its upper end
// through the shared parser — the raw text stays in the notes so
// the team can see it and correct it). Source is 'Other': there is
// no 'Cal.com booking' source, and the sheet's Source dropdown
// would reject one. First contact is the meeting time itself.
function meetingLeadBody(ev, nowMs) {
  const desc = String(ev.description || '');
  const phone = meetingDescPhone(ev);
  if (!phone) return null;
  const aov = meetingFieldValue(desc, /^Average Order Value \(ticket size\):\s*(.+)$/im);
  const business = meetingFieldValue(desc, /^Your Business Description:\s*(.+)$/im);
  const when = `${meetDayLabel(ev.start, nowMs)} · ${istTime(ev.start)}`;
  return {
    fullName: meetingPersonName(ev.summary),
    whatsappNumber: phone,
    business,
    source: 'Other', need: 'Performance marketing',
    aiStatus: 'Needs human reply', leadStatus: 'New', dealStage: 'New',
    dealValue: parseTicketAmount(desc) || 0,
    notes: `Added from Cal.com booking ${when}${aov ? ` — AOV ${aov}` : ''}.`,
    firstContactAt: ev.start || new Date().toISOString(),
  };
}
// Pure: the meeting as a pseudo-lead for the follow-up engine. The
// description is the evidence text: the AOV counts as the ticket
// (parseTicketAmount), and budget / challenge / ₹50k / portfolio
// are unanswered unless the description actually states them. The
// Meet link in the description ("Where: https://meet.google.com/…")
// is stripped first — it is our meeting link, not a portfolio the
// lead shared (the Cal.com reschedule URL is already stripped
// inside hasPortfolioEvidence).
function meetingPseudoLead(ev, nowMs) {
  const desc = String(ev.description || '');
  const business = meetingFieldValue(desc, /^Your Business Description:\s*(.+)$/im);
  const notes = desc.replace(/https?:\/\/meet\.google\.com\S*/gi, ' ');
  return {
    fullName: meetingPersonName(ev.summary),
    whatsappNumber: meetingDescPhone(ev) || '',
    business,
    source: 'Other', need: 'Performance marketing',
    aiStatus: 'Needs human reply', leadStatus: 'New', dealStage: 'New',
    dealValue: parseTicketAmount(desc) || 0,
    notes, lastAiMessage: '', briefFlag: '',
  };
}
// Pure: the title + link rows of the "Add meeting notes" form.
// `prefix` keeps the input ids distinct between the lead detail
// ('lm') and the meeting panel ('meet').
function meetingNoteFieldsHtml(prefix) {
  return `<div class="form-grid">
    ${fieldRow('Title', `<input id="${prefix}-note-title" maxlength="200" placeholder="e.g. Discovery call notes">`)}
    ${fieldRow('Link', `<input id="${prefix}-note-url" placeholder="https://…">`)}
  </div>`;
}
// Pure: the "Add meeting notes" form for ONE meeting (the meeting
// panel). The save button carries the meeting's id / title / start
// as data attributes; the lead detail's form (meetingLogsHtml) has
// a meeting selector instead and reuses meetingNoteFieldsHtml.
function meetingNotesFormHtml(ev, prefix) {
  return `<div class="card meet-notes-form" id="${prefix}-note-form"><h3>Add meeting notes</h3>
    <p class="muted">Attach a notes link to this meeting — a Google Doc, a Drive file, or any web link.</p>
    ${meetingNoteFieldsHtml(prefix)}
    <div class="modal-actions"><button type="button" class="btn-secondary" id="${prefix}-note-save" data-event-id="${esc(ev.id || '')}" data-event-title="${esc(ev.summary || '')}" data-event-start="${esc(ev.start || '')}">Add note</button></div>
  </div>`;
}
// Pure: a clickable list of D1-attached meeting notes, with the
// uploader + date on each. Delete is Admin+ only (the caller gates
// it with isAdminOrSuperadmin()).
function meetingNotesListHtml(notes, canDelete) {
  if (!notes || !notes.length) return '<p class="muted">No notes attached to this meeting yet.</p>';
  return notes.map((n) => `<div class="list-item meet-note">
    <a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}</a>
    <div class="muted">${esc(n.created_by_name || n.created_by || 'Someone')} · ${fmtDate(n.created_at)}</div>
    ${canDelete ? `<button type="button" class="btn-link meet-note-del" data-note-id="${n.id}">Remove</button>` : ''}
  </div>`).join('');
}
function meetInfoHtml(ev, nowMs, lead) {
  const name = meetingPersonName(ev.summary);
  const when = `${meetDayLabel(ev.start, nowMs)} · ${istTime(ev.start)}${ev.end && String(ev.end).includes('T') ? ' – ' + istTime(ev.end) : ''}`;
  const attendees = [...new Set((ev.attendees || []).filter((a) => a && !String(a).toLowerCase().endsWith('@group.calendar.google.com')))];
  const cal = ev.calendarName || (ev.calendarId === 'primary' ? 'Primary' : '');
  const desc = String(ev.description || '').trim();
  // Batch 25: the phone parsed from the description (Mounika's row
  // has no lead record, so the panel is where the team sees it).
  const descPhone = meetingDescPhone(ev);
  const showPhone = descPhone && (!lead || digitsOf(lead.whatsappNumber) !== digitsOf(descPhone));
  // Batch 25: when the row matched a lead, name it — the booking name
  // is not always the lead's name (daksh's booking is Damah's number),
  // and without this line the team cannot see the match.
  const matchedLeadLine = lead ? `<p class="muted">Matched lead: <strong>${esc(lead.fullName || lead.whatsappNumber || '')}</strong>${lead.whatsappNumber ? ` · ${esc(lead.whatsappNumber)}` : ''}</p>` : '';
  const noteLinks = [];
  for (const a of (ev.attachments || [])) {
    if (a && a.fileUrl) noteLinks.push({ label: a.title || 'Meeting notes', url: a.fileUrl });
  }
  // Batch 29: an unmatched meeting gets the same treatment as a
  // lead — an "Add as lead" button (only when a phone parses) and
  // the Recommended follow-up for the meeting, computed from the
  // description with the v37 evidence engine. A matched meeting
  // gets the D1-backed attach form instead (its notes list is
  // filled in by openMeetInfo); the lead detail is where the team
  // normally attaches, after Add as lead.
  const pseudo = !lead ? meetingPseudoLead(ev, nowMs) : null;
  const addLeadBtn = (!lead && descPhone)
    ? `<div class="modal-actions"><button type="button" class="btn-primary" id="meet-info-add-lead">Add as lead</button></div>`
    : '';
  return `<p><strong>${esc(name || ev.summary || '(No title)')}</strong></p>
    <p class="muted">${esc(when)}</p>
    ${cal ? `<p class="muted">Calendar: ${esc(cal)}</p>` : ''}
    ${matchedLeadLine}
    ${showPhone ? `<p>WhatsApp number: <strong>${esc(descPhone)}</strong></p>` : ''}
    ${desc ? `<div class="event-desc">${formatEventDescription(ev.description)}</div>` : ''}
    ${attendees.length ? `<h3 class="event-h">Attendees</h3><p>${attendees.map((a) => esc(a)).join('<br>')}</p>` : ''}
    ${addLeadBtn}
    ${pseudo ? followUpSectionHtml(pseudo, '-meet') : ''}
    ${noteLinks.length ? `<h3 class="event-h">Meeting notes</h3>${noteLinks.map((n) => `<p><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.label)}</a></p>`).join('')}` : ''}
    ${lead ? `<div id="meet-info-notes"><p class="muted">Loading meeting notes…</p></div>${meetingNotesFormHtml(ev, 'meet')}` : ''}
    <div class="modal-actions">
      ${descPhone ? `<button type="button" class="btn-call" id="meet-info-call">Call</button><a class="btn-wa" href="${esc(waHref(descPhone))}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
      ${ev.hangoutLink ? `<a class="btn-primary" href="${esc(ev.hangoutLink)}" target="_blank" rel="noopener">Join Meet</a>` : ''}
      ${ev.htmlLink ? `<a class="btn-secondary" href="${esc(ev.htmlLink)}" target="_blank" rel="noopener">Open in Google Calendar</a>` : ''}
    </div>`;
}

// Shared save for both "Add meeting notes" forms: reads the title
// + link, POSTs to /api/leads/:id/meeting-notes, then re-runs onDone
// (which re-renders the notes list). A missing endpoint (live Worker
// pre-1.0.12) hides the form and shows the graceful note instead of
// an error toast loop — the form only renders when the GET
// succeeded, so this is a safety net, not the normal case.
async function saveMeetingNote(prefix, leadId, ev, onDone) {
  const titleEl = document.getElementById(prefix + '-note-title');
  const urlEl = document.getElementById(prefix + '-note-url');
  const title = ((titleEl && titleEl.value) || '').trim();
  const url = ((urlEl && urlEl.value) || '').trim();
  if (!title) { toast('Give the note a title.'); return; }
  if (!url) { toast('Paste the notes link.'); return; }
  try {
    await api(`/api/leads/${leadId}/meeting-notes`, 'POST', { event_id: ev.id || '', event_title: ev.summary || '', event_start: ev.start || '', title, url });
    toast('Meeting note added.');
    if (titleEl) titleEl.value = '';
    if (urlEl) urlEl.value = '';
    if (onDone) await onDone();
  } catch (e) {
    if (/404|not found/i.test(e.message || '')) {
      const form = document.getElementById(prefix + '-note-form');
      if (form) form.style.display = 'none';
      toast('Meeting notes attach after the next update.');
    } else toast(e.message);
  }
}
// Shared delete binding for attached-note "Remove" buttons
// (Admin+ only — the buttons only render for Admin/Superadmin).
function bindMeetingNoteDeletes(container, leadId, onDone) {
  if (!container) return;
  container.querySelectorAll('.meet-note-del').forEach((btn) => btn.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Remove meeting note', message: 'Remove this attached note? The link itself is not deleted.', okLabel: 'Remove note' });
    if (!ok) return;
    try {
      await api(`/api/leads/${leadId}/meeting-notes/${btn.dataset.noteId}`, 'DELETE');
      toast('Meeting note removed.');
      if (onDone) await onDone();
    } catch (e) { toast(e.message); }
  }));
}
// The meeting panel's attached-notes list for one meeting (D1
// notes only — the event's own attachments render in meetInfoHtml).
// A failed fetch means the endpoint is unavailable on the live
// Worker: the notes attach after the next update — never an error
// toast loop, never a fake success.
async function loadMeetInfoNotes(ev, lead) {
  const box = document.getElementById('meet-info-notes');
  if (!box) return;
  try {
    const data = await api(`/api/leads/${lead.id}/meeting-notes`, 'GET');
    const mine = (data.notes || []).filter((n) => (n.event_id || '') === (ev.id || ''));
    box.innerHTML = `<h3 class="event-h">Attached notes</h3>` + meetingNotesListHtml(mine, isAdminOrSuperadmin());
    bindMeetingNoteDeletes(box, lead.id, () => loadMeetInfoNotes(ev, lead));
  } catch {
    box.innerHTML = '<p class="muted">Meeting notes attach after the next update.</p>';
    const form = document.getElementById('meet-note-form');
    if (form) form.style.display = 'none';
  }
}

function openMeetInfo(ev, nowMs, lead, leads) {
  if (!ev) return;
  document.getElementById('event-modal-title').textContent = meetingPersonName(ev.summary) || ev.summary || '(No title)';
  document.getElementById('event-modal-body').innerHTML = meetInfoHtml(ev, nowMs, lead);
  document.getElementById('event-modal').hidden = false;
  // Batch 25: the panel's Call button dials the parsed number through
  // the same confirm as every other Call button.
  const callBtn = document.getElementById('meet-info-call');
  if (callBtn) callBtn.addEventListener('click', () => {
    const phone = meetingDescPhone(ev);
    if (phone) confirmAndCall({ fullName: meetingPersonName(ev.summary), whatsappNumber: phone });
  });
  // Batch 29: the panel's Recommended follow-up copies like the
  // lead detail's (same draft, same rule — nothing is sent here).
  const copyBtn = document.getElementById('lm-copy-followup-meet');
  if (copyBtn) copyBtn.addEventListener('click', () => {
    const pseudo = meetingPseudoLead(ev, nowMs);
    if (pseudo) copyFollowUpDraft(recommendFollowUp(pseudo).draft);
  });
  // Batch 29: Add as lead — the ERP's own create path, then the new
  // lead's detail opens (with this meeting pre-selected in its
  // Meeting logs attach form). A lead that already exists for this
  // number opens directly instead of a second POST.
  const addBtn = document.getElementById('meet-info-add-lead');
  if (addBtn) addBtn.addEventListener('click', async () => {
    const body = meetingLeadBody(ev, nowMs);
    if (!body) return;
    addBtn.disabled = true;
    try {
      const known = (leads || leadsCache || []).find((l) => digitsOf(l.whatsappNumber) === digitsOf(body.whatsappNumber));
      if (known) { document.getElementById('event-modal').hidden = true; openLead(known.id, { focusEventId: ev.id }); return; }
      const data = await api('/api/leads', 'POST', body);
      const created = data.lead;
      toast('Lead added.');
      if (created && !leadsCache.some((l) => l.id === created.id)) leadsCache.push(created);
      document.getElementById('event-modal').hidden = true;
      if (created) openLead(created.id, { focusEventId: ev.id });
    } catch (e) {
      // A lead created between the check and the POST lands here as
      // "already exists" — find it and open it instead of failing.
      if (/already exists/i.test(e.message || '')) {
        try {
          const fresh = await loadLeads(true);
          const found = fresh.find((l) => digitsOf(l.whatsappNumber) === digitsOf(body.whatsappNumber));
          if (found) { document.getElementById('event-modal').hidden = true; openLead(found.id, { focusEventId: ev.id }); return; }
        } catch { /* fall through to the toast */ }
      }
      toast(e.message);
    } finally { addBtn.disabled = false; }
  });
  // Batch 29: the attach form + notes list, only when the meeting
  // already has a lead (an unmatched meeting has none — the team
  // adds the lead first, then attaches from its detail).
  if (lead) {
    loadMeetInfoNotes(ev, lead);
    const saveBtn = document.getElementById('meet-note-save');
    if (saveBtn) saveBtn.addEventListener('click', () => saveMeetingNote('meet', lead.id, ev, () => loadMeetInfoNotes(ev, lead)));
  }
}

// Wire one meetings section's buttons. `prefix` is '' for upcoming
// (data-meet-lead / data-meet-call / data-meet-info) and 'past' for
// past (data-past-lead / data-past-call / data-past-info). Row click
// opens the matched lead; Call dials through the confirm; View info
// opens the lead detail when matched, else the meeting-info panel.
function bindMeetingButtons(view, meetings, leads, nowMs, prefix = '') {
  const p = prefix ? prefix + '-' : '';
  const key = (name) => (prefix ? prefix + name[0].toUpperCase() + name.slice(1) : name);
  view.querySelectorAll(`[data-${p}meet-lead]`).forEach((el) => el.addEventListener('click', () => openLead(Number(el.dataset[key('meetLead')]))));
  view.querySelectorAll(`[data-${p}meet-call]`).forEach((btn) => btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const item = meetings.items[Number(btn.dataset[key('meetCall')])];
    if (!item) return;
    // Batch 25: the call target is the resolved contact — a matched
    // lead, or the number parsed from the description (Mounika).
    // confirmAndCall takes any { fullName, whatsappNumber }.
    const { lead, phone } = resolveMeetingContact(item, leads);
    if (lead) confirmAndCall(lead);
    else if (phone) confirmAndCall({ fullName: meetingPersonName(item.summary), whatsappNumber: phone });
  }));
  view.querySelectorAll(`[data-${p}meet-info]`).forEach((btn) => btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const item = meetings.items[Number(btn.dataset[key('meetInfo')])];
    if (!item) return;
    // Batch 25: number matching resolves daksh to Damah, so View info
    // opens the lead detail instead of the bare meeting panel.
    const { lead } = resolveMeetingContact(item, leads);
    if (lead) openLead(lead.id);
    else openMeetInfo(item, nowMs, undefined, leads);
  }));
}

// Batch 21c: wire a meetings section's "+N more / Show fewer"
// button. `prefix` is '' for upcoming (data-meet-more) and 'past'
// for past (data-past-meet-more). A tap flips the section's expanded
// state and re-renders the view that owns the section (same cost as
// the period toggle); the re-render reads meetExpanded, so the
// expanded list — or the collapsed cap — comes back. `rerender`
// defaults to the Dashboard; the Past meetings view passes its own.
function bindMeetMoreButtons(view, prefix = '', rerender) {
  const p = prefix ? prefix + '-' : '';
  const section = prefix || 'upcoming';
  const redo = rerender || (() => renderDashboard(view).catch((e) => toast(e.message)));
  view.querySelectorAll(`[data-${p}meet-more]`).forEach((btn) => btn.addEventListener('click', () => {
    meetExpanded[section] = !meetExpanded[section];
    redo();
  }));
}

// Batch 21e: the three-month calendar fetch, shared by the Dashboard
// (upcoming) and the Past meetings view. Same endpoint the Calendar
// view uses (this month + next month); the previous month is fetched
// too because the past view reaches 14 days back (e.g. 28–30 Nov
// meets seen on 1 Dec). The target calendar (Performance Marketing
// by default) wins when the server names one; otherwise every
// returned event counts. Best-effort: a failed fetch returns the
// empty list, never a broken view.
// Batch 21c: the three month windows overlap (the Worker widens
// each by a day) — dedupe by event id at the merge point, before
// the selectors run, so a meet can never render twice.
async function fetchMeetEvents() {
  let meetEvents = [];
  try {
    const monthKey = istMonthKey();
    const [cy, cm] = monthKey.split('-').map(Number);
    const nextKey = new Date(Date.UTC(cy, cm, 1)).toISOString().slice(0, 7);
    const prevKey = new Date(Date.UTC(cy, cm - 2, 1)).toISOString().slice(0, 7);
    const res = await Promise.allSettled([
      api(`/api/calendar/google?month=${prevKey}`, 'GET'),
      api(`/api/calendar/google?month=${monthKey}`, 'GET'),
      api(`/api/calendar/google?month=${nextKey}`, 'GET'),
    ]);
    let targetId = null;
    for (const r of res) {
      if (r.status !== 'fulfilled') continue;
      if (!targetId && r.value.targetCalendar) targetId = r.value.targetCalendar.id;
      meetEvents.push(...(r.value.events || []));
    }
    if (targetId) meetEvents = meetEvents.filter((e) => !e.calendarId || e.calendarId === targetId);
    meetEvents = dedupeEvents(meetEvents);
  } catch { meetEvents = []; }
  return meetEvents;
}

async function renderDashboard(view) {
  const myToken = ++dashRenderToken;
  // Pipeline data feeds the Deal funnel card (stage counts + conversions).
  // The full scoped lead list feeds the period stats (hero KPIs, daily
  // chart, funnel, sources) — the Worker has no daily-series endpoint
  // and this is frontend-only by design.
  const [d, pipe] = await Promise.all([api('/api/dashboard', 'GET'), api('/api/pipeline', 'GET')]);
  if (myToken !== dashRenderToken) return; // superseded by a newer render
  const allLeads = await loadLeads(true);
  if (myToken !== dashRenderToken) return; // superseded by a newer render
  // Batch 21: upcoming meetings — same Google Calendar endpoint the
  // Calendar view uses. Best-effort: a failed fetch renders the empty
  // state, never a broken Dashboard (see fetchMeetEvents).
  const meetEvents = await fetchMeetEvents();
  if (myToken !== dashRenderToken) return; // superseded by a newer render
  const nowMs = Date.now();
  // Batch 21c: an expanded section shows the full list (no cap);
  // collapsed, the 8-row cap. The selectors dedupe again, so a
  // doubled input can never double the rows.
  const meetings = upcomingMeetings(meetEvents, nowMs, UPCOMING_MEETINGS_DAYS, meetExpanded.upcoming ? Infinity : UPCOMING_MEETINGS_MAX);
  const periodLeads = allLeads.filter((l) => inPeriod(l.firstContactAt, dashPeriod, nowMs));
  const f = funnelStats(periodLeads);
  const pipeValue = openPipelineValue(periodLeads);
  const srcStats = sourceStats(periodLeads);
  const series = dailySeries(periodLeads, dashPeriod, nowMs);
  const totalPipe = srcStats.reduce((a, s) => a + s.pipeline, 0);
  const openDeals = periodLeads.filter(isOpenDeal).length;
  const pctLabel = (p) => (p === null ? '—' : `${p}%`);
  // Batch 23: the live Worker (v1.0.10) predates the qualified /
  // aiResponding / waitingOnPartner counts until the 1.0.11 deploy
  // lands — fall back to the freshly loaded lead list so the new
  // cards never render "undefined" in the interim. The fallback
  // counts are all-time, matching the Worker's all-time scope.
  const k = {
    ...d.kpis,
    qualified: d.kpis.qualified ?? allLeads.filter((l) => l.leadStatus === 'Qualified').length,
    aiResponding: d.kpis.aiResponding ?? allLeads.filter((l) => l.aiStatus === 'AI responding').length,
    waitingOnPartner: d.kpis.waitingOnPartner ?? allLeads.filter((l) => l.aiStatus === 'Waiting on partner').length,
  };
  const todayStr = new Date().toISOString().slice(0, 10);
  const dueHtml = (d.dueLeads || []).map((l) => {
    const dueDay = (l.nextFollowUp || '').slice(0, 10);
    const overdue = dueDay && dueDay < todayStr;
    return `<div class="list-item row-link" data-lead="${l.id}">
      <strong>${esc(l.fullName || 'No name')}</strong> · ${esc(l.whatsappNumber)}
      <span class="pill ${overdue ? 'red' : ''}">${overdue ? 'Overdue' : 'Due today'}</span>
      <div class="muted">Follow-up ${esc(dueDay)} · ${esc(l.aiStatus || '')}</div>
    </div>`;
  }).join('') || '<p class="muted empty">Nothing due.</p>';
  const unschedHtml = (d.unscheduledLeads || []).map((l) => leadRow(l)).join('') || '<p class="muted empty">Everyone has a follow-up set.</p>';
  view.innerHTML = `
    <div class="dash-head">
      <div>
        <h1>Dashboard</h1>
        <p class="sub">WhatsApp + form leads, 26 Nov 2026 onwards · Last sync: ${d.sync && d.sync.lastSyncAt ? fmtDate(d.sync.lastSyncAt) : 'never'}${d.sync && d.sync.pendingPush ? ` · <button class="btn-link" data-action="pending-edits">${d.sync.pendingPush} lead(s) with local edits waiting to push</button>` : ''}</p>
      </div>
      <div class="period-toggle" role="group" aria-label="Period">${[7, 30, 90].map((n) => `<button class="period-btn ${dashPeriod === n ? 'active' : ''}" data-period="${n}">${n} days</button>`).join('')}</div>
    </div>
    ${upcomingMeetingsHtml(meetings, allLeads, nowMs, { expanded: meetExpanded.upcoming, cap: UPCOMING_MEETINGS_MAX })}
    <div class="kpi-grid kpi-hero">
      <div class="kpi" data-hero="total"><div class="kpi-num" data-hero-total-num>${f.total}</div><div class="kpi-label">Leads</div><div class="muted" data-per-day>${(f.total / dashPeriod).toFixed(1)} per day</div></div>
      <div class="kpi" data-hero="qualified"><div class="kpi-num">${f.qualified}</div><div class="kpi-label">Qualified leads</div><div class="muted">${pctLabel(f.qualifiedPct)} of leads qualify</div></div>
      <div class="kpi" data-hero="callBooked"><div class="kpi-num">${f.callBooked}</div><div class="kpi-label">Calls booked</div><div class="muted">${pctLabel(f.callBookedPct)} of qualified</div></div>
      <div class="kpi" data-hero="won"><div class="kpi-num">${f.won}</div><div class="kpi-label">Won</div><div class="muted">${pctLabel(f.wonPct)} of calls booked</div></div>
      <div class="kpi kpi-pipeline" data-hero="pipeline"><div class="kpi-num">${fmtINR(pipeValue)}</div><div class="kpi-label">Pipeline</div><div class="muted">${openDeals} open deals</div>${pipeValue === 0 ? '<div class="kpi-hint">No deal values recorded yet — add a value when you open a lead</div>' : ''}</div>
    </div>
    <div class="action-cards">
      <button class="action-card" data-action="needsHuman"><span class="action-num">${k.needsHuman}</span><span class="action-label">Needs human reply</span><span class="action-hint">Tap to open those leads</span></button>
      <button class="action-card" data-action="hot"><span class="action-num">${k.hot}</span><span class="action-label">Hot leads</span><span class="action-hint">Tap to open those leads</span></button>
    </div>
    <div class="dash-grid">
      <div class="card"><h2>Leads and qualified leads per day</h2><div class="chart-legend"><span class="legend-qual">— Qualified</span><span class="legend-all">— All leads</span></div><div class="chart-wrap">${dailyChartSvg(series)}<div class="chart-tip" hidden></div></div></div>
      <div class="card"><h2>Funnel</h2>${[
        ['Leads', f.total, '', 'all'],
        ['Qualified', f.qualified, f.qualifiedPct === null ? '' : `${f.qualifiedPct}% of leads`, 'qualified'],
        ['Calls booked', f.callBooked, f.callBookedPct === null ? '' : `${f.callBookedPct}% of qualified`, 'callBooked'],
        ['Won', f.won, f.wonPct === null ? '' : `${f.wonPct}% of calls booked`, 'won'],
      ].map(([label, n, note, target]) => `<div class="funnel-step row-link" data-funnel="${target}"><div class="funnel-row"><span>${label}</span><strong>${n}</strong></div><div class="funnel-track"><div class="funnel-fill" style="width:${f.total ? Math.max(n > 0 ? 3 : 0, Math.round((n / f.total) * 100)) : 0}%"></div></div>${note ? `<div class="muted">${note}</div>` : ''}</div>`).join('')}</div>
    </div>
    <div class="dash-grid">
      <div class="card"><h2>Leads by source</h2><div class="src-table"><div class="src-head"><span>Source</span><span>Leads</span><span>Qualified</span><span>Pipeline</span></div>${srcStats.map((s) => `<div class="src-row row-link" data-src="${esc(s.source)}"><span>${esc(s.source)}</span><strong>${s.leads}</strong><span>${s.qualified}</span><strong>${fmtINR(s.pipeline)}</strong></div>`).join('') || '<p class="muted empty">No leads in this period.</p>'}</div></div>
      <div class="card"><h2>Pipeline by source</h2>${srcStats.filter((s) => s.pipeline > 0).map((s, i) => `<div class="pipe-src"><div class="pipe-src-row"><span>${esc(s.source)}</span><strong>${fmtINR(s.pipeline)} · ${totalPipe ? Math.round((s.pipeline / totalPipe) * 100) : 0}%</strong></div><div class="pipe-track"><div class="pipe-fill pipe-fill-${i % 3}" style="width:${totalPipe ? Math.max(2, Math.round((s.pipeline / totalPipe) * 100)) : 0}%"></div></div></div>`).join('') || '<p class="muted empty">No pipeline value yet — deal values are still ₹0 for most leads.</p>'}<p class="muted">Pipeline = open deal value by source.</p></div>
    </div>
    <h2 class="section-h">All KPIs — tap a number to open those leads</h2>
    <div class="kpi-grid">
      <div class="kpi" data-kpi="total"><div class="kpi-num">${k.total}</div><div class="kpi-label">Total leads</div></div>
      <div class="kpi" data-kpi="qualified"><div class="kpi-num">${k.qualified}</div><div class="kpi-label">Qualified</div></div>
      <div class="kpi" data-kpi="aiResponding"><div class="kpi-num">${k.aiResponding}</div><div class="kpi-label">AI responding</div></div>
      <div class="kpi hot" data-kpi="hot"><div class="kpi-num">${k.hot}</div><div class="kpi-label">Hot</div></div>
      <div class="kpi" data-kpi="warm"><div class="kpi-num">${k.warm}</div><div class="kpi-label">Warm</div></div>
      <div class="kpi" data-kpi="callBooked"><div class="kpi-num">${k.callBooked}</div><div class="kpi-label">Call booked</div></div>
      <div class="kpi" data-kpi="feeDiscussed"><div class="kpi-num">${k.feeDiscussed}</div><div class="kpi-label">Fee discussed</div></div>
      <div class="kpi" data-kpi="needsHuman"><div class="kpi-num">${k.needsHuman}</div><div class="kpi-label">Needs human reply</div></div>
      <div class="kpi" data-kpi="waitingOnPartner"><div class="kpi-num">${k.waitingOnPartner}</div><div class="kpi-label">Waiting on partner</div></div>
      <div class="kpi" data-kpi="unassigned"><div class="kpi-num">${k.unassigned}</div><div class="kpi-label">Unassigned</div></div>
      <div class="kpi" data-kpi="followUpsDue"><div class="kpi-num">${k.followUpsDue}</div><div class="kpi-label">Follow-ups due</div></div>
      <div class="kpi" data-kpi="stale"><div class="kpi-num">${k.stale}</div><div class="kpi-label">Stale (3d+)</div></div>
      <div class="kpi" data-kpi="noResponse"><div class="kpi-num">${k.noResponse}</div><div class="kpi-label">No response yet</div></div>
      <div class="kpi" data-kpi="briefsPending"><div class="kpi-num">${k.briefsPending}</div><div class="kpi-label">Briefs pending</div></div>
      <div class="kpi" data-kpi="won"><div class="kpi-num">${k.won}</div><div class="kpi-label">Won</div></div>
    </div>
    <div class="grid-2">
      <div class="card"><h2>Follow-ups due (${(d.dueLeads || []).length})</h2>${dueHtml}</div>
      <div class="card"><h2>No follow-up set (${(d.unscheduledLeads || []).length})</h2>${unschedHtml}</div>
    </div>
    <div class="grid-2">
      <div class="card"><h2>Funnel (lead status)</h2>${d.funnel.map((f) => `<div class="list-item row-link" data-funnel-status="${esc(f.status)}">${esc(f.status)} — <strong>${f.count}</strong></div>`).join('') || '<p class="muted empty">No leads yet.</p>'}</div>
      <div class="card"><h2>Sources</h2>${d.sources.map((s) => `<div class="list-item row-link" data-src="${esc(s.source)}">${esc(s.source)} — <strong>${s.count}</strong></div>`).join('') || '<p class="muted empty">No leads yet.</p>'}</div>
    </div>
    <div class="card"><h2>Deal funnel</h2><p class="muted">Count-based conversion between consecutive deal stages. Deal values are not used — most are still ₹0.</p>${FUNNEL_CHAIN.map((stage, i) => {
      const n = (pipe.stages[stage] || []).length;
      const conv = i === 0 ? '' : ` · <span class="muted">from ${esc(FUNNEL_CHAIN[i - 1])}: ${stageConversion(n, (pipe.stages[FUNNEL_CHAIN[i - 1]] || []).length)}</span>`;
      return `<div class="list-item row-link" data-deal-stage="${esc(stage)}">${esc(stage)} — <strong>${n}</strong>${conv}</div>`;
    }).join('')}</div>
    <div class="card"><h2>Hot leads — talk first</h2>${d.hotLeads.map((l) => leadRow(l)).join('') || '<p class="muted empty">No hot leads right now.</p>'}</div>
    <div class="grid-2">
      <div class="card"><h2>Needs human reply</h2>${(d.needsHumanLeads || []).slice(0, 5).map((l) => leadRow(l)).join('') || '<p class="muted empty">Nothing waiting.</p>'}</div>
      <div class="card"><h2>Stale leads (3d+)</h2>${d.staleLeads.map((l) => leadRow(l)).join('') || '<p class="muted empty">Nothing stale.</p>'}</div>
    </div>`;
  // KPI cards open the exactly-filtered Leads view.
  const kpiTarget = {
    total: { view: 'all' },
    qualified: { view: 'all', status: 'Qualified' },
    aiResponding: { view: 'all', aiStatus: 'AI responding' },
    hot: { view: 'hot' },
    warm: { view: 'warm' },
    callBooked: { view: 'all', aiStatus: 'Call booked' },
    feeDiscussed: { view: 'all', aiStatus: 'Fee discussed' },
    needsHuman: { view: 'needs-human' },
    waitingOnPartner: { view: 'all', aiStatus: 'Waiting on partner' },
    unassigned: { view: 'unassigned' },
    followUpsDue: { view: 'due' },
    stale: { view: 'stale' },
    noResponse: { view: 'no-response' },
    briefsPending: { view: 'briefs-pending' },
    won: { view: 'won' },
  };
  view.querySelectorAll('[data-kpi]').forEach((el) => el.addEventListener('click', () => {
    const t = kpiTarget[el.dataset.kpi];
    if (!t) return;
    goToLeads(t.view, t.aiStatus ? { aiStatus: t.aiStatus } : undefined);
  }));
  // Period toggle re-renders the hero stats for 7 / 30 / 90 days.
  // The re-render is async (three API calls), so on a slow connection
  // the first tap looked dead and needed a second tap: update the
  // active state at once, then re-render. A failed render toasts
  // instead of silently leaving the old numbers up.
  // Batch 16: the async re-render also left the per-day figure
  // showing the previous period until it landed — update the hero
  // total + per-day from the already-loaded leads at once (same
  // computation the render uses), then let the re-render confirm it.
  view.querySelectorAll('[data-period]').forEach((el) => el.addEventListener('click', () => {
    dashPeriod = Number(el.dataset.period) || 30;
    view.querySelectorAll('[data-period]').forEach((b) => b.classList.toggle('active', b === el));
    updatePeriodHero(view);
    renderDashboard(view).catch((e) => toast(e.message));
  }));
  // Action cards (mobile): the two numbers that need a human today.
  view.querySelectorAll('[data-action]').forEach((el) => el.addEventListener('click', () => {
    const a = el.dataset.action;
    goToLeads(a === 'hot' ? 'hot' : a === 'pending-edits' ? 'pending-edits' : 'needs-human');
  }));
  // Funnel steps open the matching Leads view.
  view.querySelectorAll('[data-funnel]').forEach((el) => el.addEventListener('click', () => {
    const t = el.dataset.funnel;
    if (t === 'qualified') goToLeads('all', { status: 'Qualified' });
    else if (t === 'callBooked') goToLeads('all', { aiStatus: 'Call booked' });
    else if (t === 'won') goToLeads('won');
    else goToLeads('all');
  }));
  // Lead-status funnel rows and every source row open the filtered
  // Leads view — same filters the KPI cards already use.
  view.querySelectorAll('[data-funnel-status]').forEach((el) => el.addEventListener('click', () => goToLeads('all', { status: el.dataset.funnelStatus })));
  view.querySelectorAll('[data-src]').forEach((el) => el.addEventListener('click', () => goToLeads('all', { source: el.dataset.src })));
  // Batch 31: Deal funnel rows open the Leads view filtered to that
  // deal stage (they looked clickable but had no handler).
  view.querySelectorAll('[data-deal-stage]').forEach((el) => el.addEventListener('click', () => goToLeads('all', { dealStage: el.dataset.dealStage })));
  // Batch 31: the per-day chart is interactive — hover shows a day's
  // numbers in a tooltip; a mouse click (or a second touch tap of
  // the same day) opens the Leads view filtered to leads created
  // that day. The tooltip follows the pointer and stays inside the
  // card.
  const chartWrap = view.querySelector('.chart-wrap');
  const chartTip = chartWrap && chartWrap.querySelector('.chart-tip');
  let chartArmedDay = '';
  const showChartTip = (dayKey, clientX, clientY) => {
    if (!chartWrap || !chartTip) return;
    const d = series.find((s) => s.date === dayKey);
    if (!d) return;
    chartTip.textContent = chartDayTip(d);
    chartTip.hidden = false;
    const r = chartWrap.getBoundingClientRect();
    const tw = chartTip.offsetWidth || 180;
    const th = chartTip.offsetHeight || 30;
    let left = clientX - r.left - tw / 2;
    left = Math.max(4, Math.min(left, r.width - tw - 4));
    let top = clientY - r.top - th - 10;
    if (top < 0) top = clientY - r.top + 14;
    chartTip.style.left = `${left}px`;
    chartTip.style.top = `${top}px`;
  };
  const hideChartTip = () => { if (chartTip) chartTip.hidden = true; };
  if (chartWrap) {
    chartWrap.querySelectorAll('.chart-hit').forEach((el) => {
      el.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') { showChartTip(el.dataset.day, e.clientX, e.clientY); setChartActiveDay(chartWrap, el.dataset.day); } });
      // Batch 32: leaving a day clears its dot emphasis (mouse only —
      // a touch pointer "leaves" right after the tap, which would
      // strip the emphasis while the tooltip is still being read).
      el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') setChartActiveDay(chartWrap, ''); });
      el.addEventListener('pointerup', (e) => {
        const res = chartDayTap(chartArmedDay, el.dataset.day, e.pointerType);
        chartArmedDay = res.armedDay;
        if (res.action === 'open') { setChartActiveDay(chartWrap, ''); goToLeads('all', { date: el.dataset.day }); }
        else { showChartTip(el.dataset.day, e.clientX, e.clientY); setChartActiveDay(chartWrap, el.dataset.day); }
      });
      // Batch 32: keyboard focus shows the same dot emphasis (the
      // focus indication — the hit rect itself never fills) plus the
      // tooltip, centred on the day; blur clears both.
      el.addEventListener('focus', () => {
        setChartActiveDay(chartWrap, el.dataset.day);
        const r = el.getBoundingClientRect();
        showChartTip(el.dataset.day, r.left + r.width / 2, r.top + r.height / 2);
      });
      el.addEventListener('blur', () => { setChartActiveDay(chartWrap, ''); hideChartTip(); });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setChartActiveDay(chartWrap, ''); goToLeads('all', { date: el.dataset.day }); }
      });
    });
    // Batch 32: pointerleave hides the tip and clears the dot
    // emphasis — mouse only. For touch the pointer "leaves" right
    // after the tap, so hiding here would flash the tooltip away
    // before it can be read; on touch the tip stays until the second
    // tap navigates (the view re-renders) or another day is tapped.
    chartWrap.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { hideChartTip(); setChartActiveDay(chartWrap, ''); } });
  }
  // Hero KPI cards open the matching view, like the KPI cards below.
  const heroTarget = {
    total: () => goToLeads('all'),
    qualified: () => goToLeads('all', { status: 'Qualified' }),
    callBooked: () => goToLeads('all', { aiStatus: 'Call booked' }),
    won: () => goToLeads('won'),
    pipeline: () => { location.hash = '#/pipeline'; },
  };
  view.querySelectorAll('[data-hero]').forEach((el) => el.addEventListener('click', () => {
    const fn = heroTarget[el.dataset.hero];
    if (fn) fn();
  }));
  // Lead rows on the dashboard open the lead — previously these looked
  // clickable (row-link) but had no handler at all.
  view.querySelectorAll('[data-lead]').forEach((el) => el.addEventListener('click', () => openLead(Number(el.dataset.lead))));
  // Batch 21: upcoming-meeting rows. The row opens the matched lead;
  // the Call button stops that click and dials through the same
  // confirm the lead detail uses (never directly); View info opens
  // the lead detail when matched, else the meeting-info panel. The
  // WhatsApp link is a plain anchor — no handler needed.
  bindMeetingButtons(view, meetings, allLeads, nowMs);
  // Batch 21c: the "+N more / Show fewer" toggle for the section.
  bindMeetMoreButtons(view);
  // Batch 15: the Dashboard is where staleness is known (d.sync came
  // from /api/dashboard) — highlight the topbar Sync button here so a
  // stale ERP is obvious the moment the Dashboard loads. Batch 17:
  // keep the last known sync time and re-check it every 60 s while
  // this view is open, so a tab left open turns amber on its own.
  refreshSyncStale(d.sync && d.sync.lastSyncAt);
  startSyncStaleTimer();
}

// Batch 21e — Past meetings as their own menu section (route
// #/past-meetings), not a Dashboard card. Same content as the old
// card: ended meets, last 14 days, most recent first, deduped,
// compact rows, same matching and buttons. No KPI/dashboard data is
// loaded here — just the scoped lead list + the calendar fetch.
async function renderPastMeetings(view) {
  const allLeads = await loadLeads(true);
  const meetEvents = await fetchMeetEvents();
  const nowMs = Date.now();
  const past = pastMeetings(meetEvents, nowMs, PAST_MEETINGS_DAYS, meetExpanded.past ? Infinity : PAST_MEETINGS_MAX);
  view.innerHTML = `
    <div class="page-head"><h1>Past meetings</h1>
    <p class="sub">Meets from the last 14 days, most recent first.</p></div>
    ${pastMeetingsHtml(past, allLeads, nowMs, { expanded: meetExpanded.past })}`;
  bindMeetingButtons(view, past, allLeads, nowMs, 'past');
  bindMeetMoreButtons(view, 'past', () => renderPastMeetings(view).catch((e) => toast(e.message)));
}

function leadRow(l) {
  const isNew = isNewLead(l);
  return `<div class="list-item row-link${isNew ? ' is-new' : ''}" data-lead="${l.id}">
    <strong>${esc(l.fullName || 'No name')}</strong>${isNew ? ' ' + newBadgeHtml() : ''} · ${esc(l.whatsappNumber)} ${pillFor(l.tier)}
    <div class="muted">${esc(l.business || 'No business')} · ${esc(l.need || 'Need not shared')} · ${esc(l.aiStatus || '')}</div>
    ${l.brief ? `<div class="brief"><span class="flag">${esc(l.briefFlag)}</span> — ${esc(l.brief)}</div>` : ''}
  </div>`;
}

// --- Leads -----------------------------------------------------------
// ignoreFilters: the Activities / Google-event forms need the FULL
// lead list for their dropdowns, not the subset left by whatever
// filters the Leads view currently has set.
async function loadLeads(ignoreFilters = false) {
  const params = new URLSearchParams();
  if (!ignoreFilters) {
    if (leadsFilters.search) params.set('search', leadsFilters.search);
    if (leadsFilters.status) params.set('status', leadsFilters.status);
    if (leadsFilters.aiStatus) params.set('aiStatus', leadsFilters.aiStatus);
    if (leadsFilters.source) params.set('source', leadsFilters.source);
    if (leadsFilters.need) params.set('need', leadsFilters.need);
  }
  const data = await api('/api/leads?' + params.toString(), 'GET');
  leadsCache = data.leads;
  return data.leads;
}

function filteredLeads() {
  let list = leadsCache;
  const today = new Date().toISOString().slice(0, 10);
  if (leadsView === 'hot') list = list.filter((l) => l.score >= 80);
  else if (leadsView === 'warm') list = list.filter((l) => l.score >= 60 && l.score < 80);
  else if (leadsView === 'needs-human') list = list.filter((l) => l.aiStatus === 'Needs human reply');
  else if (leadsView === 'unassigned') list = list.filter((l) => !l.owner);
  else if (leadsView === 'due') list = list.filter((l) => l.nextFollowUp && l.nextFollowUp.slice(0, 10) <= today);
  else if (leadsView === 'stale') list = list.filter((l) => daysSince(l.lastActivityAt || l.firstContactAt) >= 3);
  else if (leadsView === 'no-response') list = list.filter((l) => !l.lastAiMessage);
  else if (leadsView === 'briefs-pending') list = list.filter((l) => !l.brief);
  else if (leadsView === 'won') list = list.filter((l) => l.dealStage === 'Won');
  // The pre-qualification queue is the UNASSIGNED leads that still
  // need a decision — assigned New leads already have an owner, so
  // they are not queue work. (The server already scopes a
  // pre-qualifier to unassigned leads; this makes the tab mean the
  // same thing for Admin/Manager too.)
  else if (leadsView === 'prequal') list = list.filter((l) => !l.owner && l.leadStatus === 'New');
  // Batch 17: the pending-edits queue — leads with local ERP edits
  // waiting to push to the sheet.
  else if (leadsView === 'pending-edits') list = list.filter((l) => l.pendingPush);
  // Batch 31: dashboard-driven filters — a chart day (first-contact
  // day, IST) and a deal-funnel stage. Applied on top of the view;
  // never sent to the server (the Worker has no date/stage param).
  if (leadsFilters.date) list = list.filter((l) => l.firstContactAt && istDayKey(new Date(l.firstContactAt).getTime()) === leadsFilters.date);
  if (leadsFilters.dealStage) list = list.filter((l) => l.dealStage === leadsFilters.dealStage);
  return list;
}

// Jump to Leads with an exact filter — used by the clickable KPI cards.
function goToLeads(view, filters) {
  leadsView = view;
  leadsFilters = { search: '', status: '', aiStatus: '', source: '', need: '', date: '', dealStage: '', ...(filters || {}) };
  location.hash = '#/leads';
}

// --- Kanban drag & drop + sliding ---------------------------------------
// Shared by the Leads kanban (leadStatus) and the Pipeline kanban
// (dealStage).
//
// Desktop: standard HTML5 drag-and-drop — drag a card to another column.
// Mobile: press and HOLD a card (~400ms) to pick it up, then drag it.
// A plain swipe keeps scrolling the kanban: the hold timer is cancelled
// as soon as the finger moves more than ~10px, so scrolling never starts
// a drag. While a touch drag is active, dragging near the left/right edge
// auto-scrolls the kanban so far columns can be reached.
//
// A drag moves the card in the DOM optimistically (moveKanbanCardDom)
// and the PATCH confirms it after — the board never waits on the
// network, and on failure the card moves back. The status/stage
// <select> on each card keeps working as the fallback. A click that
// follows a drag is suppressed (see openLead) so the lead modal does
// not open by accident. Nothing here ever touches location.hash or
// the route: a drag only ever re-renders the board it is already on.

let kanbanSuppressClickUntil = 0;
let kanbanSettleUntil = 0;
function kanbanClickSuppressed() { return Date.now() < kanbanSuppressClickUntil || Date.now() < kanbanSettleUntil; }
function kanbanNoteDragged() { kanbanSuppressClickUntil = Date.now() + 250; }
// Batch 24: the settle window. The old code only had the 250ms note,
// but the drop's PATCH + loadLeads round trip routinely takes longer
// than that on a phone connection — a tap landing in the gap hit the
// freshly rendered card and opened the lead modal, which took the
// user off the board (the reported "drag goes to the Dashboard").
// The settle window is set only AFTER the re-render lands, so no tap
// can slip through between the drop and the settle.
function kanbanNoteSettled() { kanbanSettleUntil = Date.now() + 400; }

// Move a card element into its new column in the DOM, right now —
// the board shows the move before the server answers, and the two
// column counts move with it. Also flips the card's own <select> to
// the new stage so the card never disagrees with its column. Pure
// DOM work: no fetch, no route change, no reload.
function moveKanbanCardDom(kanbanEl, leadId, targetStage) {
  if (!kanbanEl || !kanbanEl.querySelector) return;
  const card = kanbanEl.querySelector(`[data-lead="${leadId}"]`);
  if (!card) return;
  const toCol = kanbanEl.querySelector(`[data-stage="${targetStage}"]`);
  if (!toCol) return;
  const cols = kanbanEl.querySelectorAll ? kanbanEl.querySelectorAll('[data-stage]') : [];
  let fromCol = null;
  for (const col of cols) { if (col.contains && col.contains(card)) { fromCol = col; break; } }
  const bump = (col, delta) => {
    if (!col || !col.querySelector) return;
    const h3 = col.querySelector('h3');
    if (!h3 || typeof h3.textContent !== 'string') return;
    h3.textContent = h3.textContent.replace(/\(\d+\)/, (m) => `(${Math.max(0, Number(m.slice(1, -1)) + delta)})`);
  };
  if (fromCol && fromCol !== toCol) { bump(fromCol, -1); bump(toCol, 1); }
  toCol.appendChild(card);
  const sel = card.querySelector ? card.querySelector('select') : null;
  if (sel) sel.value = targetStage;
}

async function moveKanbanCard(leadId, field, targetStage, rerender, toastMsg, kanbanEl) {
  kanbanNoteDragged();
  const lead = leadsCache.find((l) => l.id === leadId);
  const prevStage = lead ? lead[field] : undefined;
  if (lead) lead[field] = targetStage;
  moveKanbanCardDom(kanbanEl, leadId, targetStage);
  try {
    await api(`/api/leads/${leadId}`, 'PATCH', { [field]: targetStage });
    toast(toastMsg);
  } catch (e) {
    if (lead && prevStage !== undefined) lead[field] = prevStage;
    if (prevStage !== undefined) moveKanbanCardDom(kanbanEl, leadId, prevStage);
    toast(e.message);
  }
  try { await rerender(); } catch (e) { /* renderLeads/renderPipeline show their own error state */ }
  kanbanNoteSettled();
}

function kanbanScrollStep(kanbanEl) {
  const col = kanbanEl.querySelector('.kanban-col');
  return col ? col.offsetWidth + 12 : 262;
}

function updateKanbanNav(kanbanEl) {
  const wrap = kanbanEl.parentElement;
  if (!wrap) return;
  const prev = wrap.querySelector('[data-kanban-scroll="-1"]');
  const next = wrap.querySelector('[data-kanban-scroll="1"]');
  if (!prev || !next) return;
  const max = kanbanEl.scrollWidth - kanbanEl.clientWidth;
  prev.disabled = kanbanEl.scrollLeft <= 0;
  next.disabled = kanbanEl.scrollLeft >= max - 1;
}

function bindKanbanNav(kanbanEl) {
  const wrap = kanbanEl.parentElement;
  if (!wrap) return;
  wrap.querySelectorAll('[data-kanban-scroll]').forEach((btn) => {
    btn.addEventListener('click', () => {
      kanbanEl.scrollBy({ left: Number(btn.dataset.kanbanScroll) * kanbanScrollStep(kanbanEl), behavior: 'smooth' });
    });
  });
  kanbanEl.addEventListener('scroll', () => updateKanbanNav(kanbanEl), { passive: true });
  updateKanbanNav(kanbanEl);
}

// Press-and-hold to drag on touch devices. A plain swipe must keep
// scrolling, so the drag only starts after the finger has been held
// still for HOLD_MS. Moving more than MOVE_PX before the timer fires
// cancels the hold and the touch scrolls normally.
const KANBAN_HOLD_MS = 400;
const KANBAN_MOVE_PX = 10;

function bindKanbanTouch(card, kanbanEl, opts) {
  let timer = null;
  let startX = 0, startY = 0;
  let active = false;
  let ghost = null;
  let overCol = null;
  let lastX = 0, lastY = 0;
  let rafId = null;
  const leadId = Number(card.dataset.lead);
  const fromStage = () => { const c = card.closest('.kanban-col'); return c ? c.dataset.stage : null; };

  function clearOver() {
    if (overCol) overCol.classList.remove('drag-over');
    overCol = null;
  }
  function highlightAt(x, y) {
    const el = document.elementFromPoint(x, y);
    const col = el && el.closest ? el.closest('.kanban-col') : null;
    if (col !== overCol) {
      clearOver();
      overCol = col;
      if (overCol) overCol.classList.add('drag-over');
    }
  }
  function moveGhost(x, y) {
    if (!ghost) return;
    ghost.style.transform = `translate(${x - ghost.offsetWidth / 2}px, ${y - ghost.offsetHeight / 2 - 44}px)`;
  }
  function autoScroll() {
    if (!active) return;
    const r = kanbanEl.getBoundingClientRect();
    if (lastX < r.left + 56 && kanbanEl.scrollLeft > 0) kanbanEl.scrollLeft -= 12;
    else if (lastX > r.right - 56 && kanbanEl.scrollLeft < kanbanEl.scrollWidth - kanbanEl.clientWidth) kanbanEl.scrollLeft += 12;
    rafId = requestAnimationFrame(autoScroll);
  }
  function startDrag(x, y) {
    active = true;
    lastX = x; lastY = y;
    kanbanEl.style.scrollBehavior = 'auto';
    card.classList.add('dragging');
    ghost = card.cloneNode(true);
    ghost.classList.add('kanban-drag-ghost');
    ghost.classList.remove('dragging');
    ghost.removeAttribute('draggable');
    ghost.style.width = card.offsetWidth + 'px';
    document.body.appendChild(ghost);
    moveGhost(x, y);
    highlightAt(x, y);
    rafId = requestAnimationFrame(autoScroll);
    if (navigator.vibrate) { try { navigator.vibrate(15); } catch (_) { /* ignore */ } }
  }
  function endDrag(commit) {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
    if (ghost) { ghost.remove(); ghost = null; }
    card.classList.remove('dragging');
    kanbanEl.style.scrollBehavior = '';
    const target = overCol ? overCol.dataset.stage : null;
    clearOver();
    active = false;
    kanbanNoteDragged();
    if (commit && target && target !== fromStage()) {
      if (opts.onMove) opts.onMove(leadId, target, fromStage(), kanbanEl);
      else moveKanbanCard(leadId, opts.field, target, opts.rerender, opts.toastMsg, kanbanEl);
    }
  }

  card.addEventListener('touchstart', (e) => {
    // Batch 25: same guard as dragstart — a hold starting on a
    // button / link / input is a tap on that control, not a drag.
    if (e.target.closest('select,button,a,input')) return;
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    startX = t.clientX; startY = t.clientY;
    timer = setTimeout(() => { timer = null; startDrag(startX, startY); }, KANBAN_HOLD_MS);
  }, { passive: true });

  card.addEventListener('touchmove', (e) => {
    if (!active) {
      if (timer) {
        const t = e.touches[0];
        if (Math.abs(t.clientX - startX) > KANBAN_MOVE_PX || Math.abs(t.clientY - startY) > KANBAN_MOVE_PX) {
          clearTimeout(timer); timer = null;
        }
      }
      return;
    }
    e.preventDefault();
    const t = e.touches[0];
    lastX = t.clientX; lastY = t.clientY;
    moveGhost(lastX, lastY);
    highlightAt(lastX, lastY);
  }, { passive: false });

  card.addEventListener('touchend', () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (active) endDrag(true);
  });
  card.addEventListener('touchcancel', () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (active) endDrag(false);
  });
}

function enableKanban(kanbanEl, opts) {
  // opts: { field: 'leadStatus' | 'dealStage', rerender: () => void, toastMsg: string,
  //         onMove?: (leadId, targetStage, fromStage, kanbanEl) => void }
  // onMove replaces the default single-field PATCH (the To-do board
  // PATCHes different fields per column — see moveTodoCard). Without
  // it the board behaves exactly as the Leads / Pipeline kanbans.
  if (!kanbanEl) return;
  const doMove = (leadId, target, from) => {
    if (opts.onMove) opts.onMove(leadId, target, from, kanbanEl);
    else moveKanbanCard(leadId, opts.field, target, opts.rerender, opts.toastMsg, kanbanEl);
  };
  bindKanbanNav(kanbanEl);
  const cols = [...kanbanEl.querySelectorAll('.kanban-col')];
  const cards = [...kanbanEl.querySelectorAll('.kanban-card')];
  const clearHighlights = () => cols.forEach((c) => c.classList.remove('drag-over'));

  let dragLeadId = null;
  let dragFromStage = null;
  cards.forEach((card) => {
    card.setAttribute('draggable', 'true');
    card.addEventListener('dragstart', (e) => {
      // Batch 25: buttons / links / inputs inside a card are tapped,
      // never dragged — the To-do cards carry Call / WhatsApp buttons.
      if (e.target.closest('select,button,a,input')) { e.preventDefault(); return; }
      dragLeadId = Number(card.dataset.lead);
      const col = card.closest('.kanban-col');
      dragFromStage = col ? col.dataset.stage : null;
      e.dataTransfer.setData('text/plain', String(dragLeadId));
      e.dataTransfer.effectAllowed = 'move';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      clearHighlights();
      dragLeadId = null;
      kanbanNoteDragged();
    });
    bindKanbanTouch(card, kanbanEl, opts);
  });
  cols.forEach((col) => {
    col.addEventListener('dragover', (e) => {
      if (dragLeadId == null) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      clearHighlights();
      col.classList.add('drag-over');
    });
    col.addEventListener('dragleave', (e) => {
      if (col.contains(e.relatedTarget)) return;
      col.classList.remove('drag-over');
    });
    col.addEventListener('drop', (e) => {
      e.preventDefault();
      clearHighlights();
      const target = col.dataset.stage;
      if (dragLeadId == null || target === dragFromStage) return;
      kanbanNoteDragged();
      doMove(dragLeadId, target, dragFromStage);
    });
  });
}

// --- To-do (batch 24) --------------------------------------------------
// Two sections, one list, no page refresh anywhere.
//
// Section 1 — Follow-ups: derived from the leads themselves (no new
// storage, works against the live Worker today). Every lead with a
// next follow-up date (col Q) or a next action (col V), grouped
// Overdue / Today / Upcoming. Call and WhatsApp reuse the existing
// buttons; Mark done clears the follow-up AND the action (so the lead
// leaves the list) and the server logs it in the Activity Log as
// "Updated: Next action, Next follow-up"; Snooze moves the date to
// tomorrow (IST) and keeps the action.
//
// Section 2 — Day-to-day team tasks: free tasks not tied to a lead,
// stored in the Worker D1 `tasks` table (batch 24, Worker 1.0.12).
// The live Worker is still 1.0.10, so GET /api/tasks 404s there —
// loadTasks swallows that and the section shows one plain note
// ("Team tasks sync with the next ERP update.") instead of the list.
// No toast, no crash, and the follow-ups section is unaffected.
let tasksCache = [];
let tasksLoaded = false;
let tasksUnavailable = false;

// Batch 25: leads marked done on the To-do board this session.
// Done is session state, not a lead field — a lead has no "done"
// flag, done just means its follow-up was cleared. The set is what
// puts a card in the Done column; any action that gives the lead a
// fresh follow-up (snooze, a board drag out of Done, the lead-detail
// save) removes it again, so a revived card never sticks in Done.
const todoDoneIds = new Set();

// Pure: group follow-up leads into Overdue / Today / Upcoming.
// todayStr is YYYY-MM-DD in IST. A lead with an action but no date
// lands in Upcoming (shown as "No date").
function followUpsFor(leads, todayStr) {
  const groups = { overdue: [], today: [], upcoming: [] };
  for (const l of leads || []) {
    const d = String(l.nextFollowUp || '').slice(0, 10);
    const a = String(l.nextAction || '');
    if (!d && !a) continue;
    const item = { lead: l, date: d, action: a };
    if (!d) groups.upcoming.push(item);
    else if (d < todayStr) groups.overdue.push(item);
    else if (d === todayStr) groups.today.push(item);
    else groups.upcoming.push(item);
  }
  groups.overdue.sort((x, y) => (x.date || '').localeCompare(y.date || ''));
  groups.today.sort((x, y) => (x.lead.fullName || '').localeCompare(y.lead.fullName || ''));
  groups.upcoming.sort((x, y) => (x.date || '9999').localeCompare(y.date || '9999'));
  return groups;
}

// Today / tomorrow in IST (YYYY-MM-DD). toISOString is UTC — between
// 00:00 and 05:29 IST it would land on the previous day.
function todayIstStr() { return istParts(new Date()).date; }
function tomorrowIstStr() { return istParts(new Date(Date.now() + 24 * 60 * 60 * 1000)).date; }
function yesterdayIstStr() { return istParts(new Date(Date.now() - 24 * 60 * 60 * 1000)).date; }

async function loadTasks() {
  if (tasksLoaded) return tasksCache;
  try {
    const d = await api('/api/tasks');
    tasksCache = Array.isArray(d.tasks) ? d.tasks : [];
    tasksUnavailable = false;
  } catch (e) {
    // The live Worker (1.0.10) has no /api/tasks yet — degrade to the
    // plain note. Deliberately no toast: this is expected until the
    // Worker deploy lands, not an error the team should chase.
    tasksCache = [];
    tasksUnavailable = true;
  }
  tasksLoaded = true;
  return tasksCache;
}

function todoFollowUpRow(item) {
  const l = item.lead;
  const wa = waHref(l.whatsappNumber);
  return `<div class="todo-row" data-todo-lead="${l.id}">
    <div class="todo-main">
      <strong>${esc(l.fullName || l.whatsappNumber || 'Unnamed')}</strong>
      <span class="muted">${esc(l.whatsappNumber || '')}</span>
      ${item.action ? `<span class="muted">· ${esc(item.action)}</span>` : ''}
      <div class="muted followup-hint">Suggested: ${esc(todoFollowUpLabel(l))}</div>
    </div>
    <div class="todo-when">${item.date ? esc(item.date) : 'No date'}</div>
    <div class="todo-actions">
      <button class="btn-call" data-todo-call="${l.id}">Call</button>
      ${wa ? `<a class="btn-wa" href="${wa}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
      <button class="btn-secondary" data-todo-snooze="${l.id}">Snooze to tomorrow</button>
      <button class="btn-secondary" data-todo-done="${l.id}">Mark done</button>
    </div>
  </div>`;
}

function todoFollowUpsHtml() {
  const groups = followUpsFor(leadsCache, todayIstStr());
  const total = groups.overdue.length + groups.today.length + groups.upcoming.length;
  const groupHtml = (title, items, emptyNote) => items.length
    ? `<h3>${title} (${items.length})</h3><div class="todo-list">${items.map(todoFollowUpRow).join('')}</div>`
    : `<h3>${title} (0)</h3><p class="muted">${emptyNote}</p>`;
  return `<h2>Follow-ups${total ? ` (${total})` : ''}</h2>
    ${groupHtml('Overdue', groups.overdue, 'Nothing overdue.')}
    ${groupHtml('Today', groups.today, 'Nothing due today.')}
    ${groupHtml('Upcoming', groups.upcoming, 'Nothing scheduled.')}`;
}

function todoTaskRow(t) {
  const lead = t.lead_id ? leadsCache.find((l) => l.id === t.lead_id) : null;
  return `<div class="todo-row ${t.done ? 'done' : ''}" data-task="${t.id}">
    <label class="todo-check"><input type="checkbox" data-task-done="${t.id}" ${t.done ? 'checked' : ''}> <span>${esc(t.title)}</span></label>
    <div class="todo-meta">
      <input type="date" data-task-due="${t.id}" value="${esc(t.due_date || '')}" aria-label="Due date">
      <input type="text" data-task-owner="${t.id}" value="${esc(t.owner || '')}" placeholder="Assignee" aria-label="Assignee">
      ${lead ? `<span class="muted">· ${esc(lead.fullName || lead.whatsappNumber)}</span>` : ''}
    </div>
    <button class="btn-secondary" data-task-del="${t.id}">Delete</button>
  </div>`;
}

function todoTasksHtml() {
  if (tasksUnavailable) return '<h2>Team tasks</h2><p class="muted">Team tasks sync with the next ERP update.</p>';
  const open = tasksCache.filter((t) => !t.done).sort((a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999'));
  const done = tasksCache.filter((t) => t.done);
  const leadOptions = '<option value="">No lead</option>' + leadsCache.map((l) => `<option value="${l.id}">${esc(l.fullName || l.whatsappNumber || '')}</option>`).join('');
  return `<h2>Team tasks${tasksCache.length ? ` (${open.length} open)` : ''}</h2>
    <div class="todo-add">
      <input id="todo-new-title" placeholder="New task…">
      <input id="todo-new-due" type="date" value="${todayIstStr()}">
      <input id="todo-new-owner" placeholder="Assignee">
      <select id="todo-new-lead">${leadOptions}</select>
      <button class="btn-primary" id="todo-add">Add task</button>
    </div>
    ${open.length ? `<div class="todo-list">${open.map(todoTaskRow).join('')}</div>` : '<p class="muted">No open tasks.</p>'}
    ${done.length ? `<h3>Done (${done.length})</h3><div class="todo-list">${done.map(todoTaskRow).join('')}</div>` : ''}`;
}

// --- Batch 25: To-do board (task types, not dates) --------------------
// --- Batch 26: eleven columns — the full organisational process -------
// --- Batch 29: nine columns — "New leads" and "Needs human reply"
//     removed from the To-do board only (Monish, 1 Dec, from the
//     board screenshot). They are intake states, not work stages: a
//     brand-new lead and a lead waiting on a human reply have no
//     task yet, so they get no To-do card and never leak into
//     another column. They still live in the system — Leads list,
//     Leads kanban and Dashboard are untouched. A lead in either
//     state WITH an outstanding follow-up / action still shows in
//     Follow-ups (the chase is the task); a lead with a live AI
//     signal (Call booked, Fee discussed, Waiting on partner) sits
//     in that signal's column as before.
// The full #/todo view is a Kanban board organised by the TASK the
// team has to do — not by due date. Columns are the ERP's real
// workflow stages, never invented values: lead statuses (Follow-up,
// Won - Client), deal stages (Discovery call, Proposal,
// Negotiation, Won), AI statuses (Waiting on partner, Call booked,
// Fee discussed, AI responding). Every card
// still shows its due date with an overdue / due-today highlight, so
// urgency is visible inside every column instead of being the
// columns. Team tasks will join the board later as their own lane
// (cards with data-task); the board container carries
// data-todo-board for that, but no team-task cards are built here.
//
// Not columns, and why:
// - "New leads" and "Needs human reply" are intake states, not
//   work — removed in batch 29 (see above). New leads surface in
//   the Leads view and on the Dashboard; a lead waiting on a human
//   reply surfaces in the Leads view's Needs-human filter and in
//   the Dashboard's Needs-human card.
// - "Cold / no reply" is a non-response state, not a work stage —
//   those leads surface in the Leads view's No-response filter, and
//   a cold lead with a follow-up due still shows in Follow-ups.
// - "Qualified" has no column of its own: a qualified lead's next
//   step IS its deal stage (Discovery / Proposal / Negotiation), and
//   a qualified lead with nothing outstanding has no task to show.
// - Disqualified / Spam / Lost are terminal, not work — a lead there
//   only appears when a live AI signal (e.g. Call booked)
//   still claims it, which the team resolves by clearing the signal.
// - "Contacted" is a lead status nobody uses in the sheet (0 leads)
//   — not a stage the team works through.
const TODO_BOARD_COLS = [
  { stage: 'follow-ups', title: 'Follow-ups' },
  { stage: 'discovery', title: 'Discovery call' },
  { stage: 'call-booked', title: 'Call booked' },
  { stage: 'proposal', title: 'Proposal sent' },
  { stage: 'negotiation', title: 'Negotiation' },
  { stage: 'fee-discussed', title: 'Fee discussed' },
  { stage: 'pending', title: 'Pending' },
  { stage: 'won', title: 'Won' },
  { stage: 'done', title: 'Done' },
];

// Pure: which board column a lead belongs in. Precedence is the task
// type, most specific first: Done (marked done this session) >
// "Waiting on partner" > "Call booked" >
// "Fee discussed" > an outstanding follow-up / action >
// Discovery call > Proposal sent > Negotiation > Won.
// A proposal with a follow-up due sits in Follow-ups (the chase is
// the task); once the follow-up is done it falls back to Proposal
// sent. A won deal with a live follow-up sits in Follow-ups (the
// follow-up — e.g. onboarding — is the work); a won deal with
// nothing outstanding sits in Won. A lead in none of these has no
// outstanding task and is not on the board — that includes a plain
// New lead and a lead whose only signal is Needs human reply
// (batch 29: no card, no reassignment to another column).
function todoBoardColumn(lead, doneIds) {
  if (!lead) return '';
  if (doneIds && doneIds.has(lead.id)) return 'done';
  if (lead.aiStatus === 'Waiting on partner') return 'pending';
  if (lead.aiStatus === 'Call booked') return 'call-booked';
  if (lead.aiStatus === 'Fee discussed') return 'fee-discussed';
  if (String(lead.nextFollowUp || '').slice(0, 10) || String(lead.nextAction || '') || lead.leadStatus === 'Follow-up') return 'follow-ups';
  if (lead.dealStage === 'Discovery call') return 'discovery';
  if (lead.dealStage === 'Proposal') return 'proposal';
  if (lead.dealStage === 'Negotiation') return 'negotiation';
  if (lead.dealStage === 'Won' || lead.leadStatus === 'Won - Client') return 'won';
  return '';
}

// Pure: the PATCH body a board drag performs. Every column's PATCH
// sets the COMPLETE state for that column — leadStatus, aiStatus,
// nextFollowUp and nextAction (plus dealStage where the stage IS the
// column) — so a drag there and back round-trips exactly: the return
// drag re-asserts the origin column's full state instead of leaving
// the first move's changes behind (batch 25's partial PATCHes did
// exactly that — Soham dragged Pending → Follow-ups → Pending came
// back with Status Follow-up and a follow-up date he never had).
// The four asserted fields are the round-trip contract; dealStage is
// set only by the stage columns (Discovery / Proposal /
// Negotiation / Won set their stage) and is otherwise left alone, so
// a Proposal lead dragged to Follow-ups keeps its Proposal stage.
// Key order is fixed (leadStatus, aiStatus, dealStage, nextFollowUp,
// nextAction) so the tests can assert exact bodies.
//
// Canonical leadStatus per column, from the live sheet (1 Dec,
// 91 leads): the three AI-status columns all use 'New' — 5 of 6
// Fee-discussed leads are New, the one Pending lead was New, Call
// booked is tied 2 New / 2 Qualified (the tie breaks to New — it
// never fires CAPI and never qualifies by accident). The pipeline
// columns use 'Qualified' — discovery, proposal and negotiation
// only happen with qualified leads. A drag that moves a lead TO
// Qualified fires the Worker's CompleteRegistration CAPI event (only
// if it was not already Qualified); a drag TO Won - Client fires
// Purchase; dragging away from Qualified sends nothing. All explicit
// team drags, recorded in the Activity Log.
function todoDropPatch(target, lead) {
  if (!target || !lead) return null;
  switch (target) {
    case 'done': return { nextFollowUp: '', nextAction: '' };
    case 'follow-ups': {
      const patch = { leadStatus: 'Follow-up', aiStatus: 'AI responding' };
      if (!String(lead.nextFollowUp || '').slice(0, 10)) patch.nextFollowUp = todayIstStr();
      if (!String(lead.nextAction || '')) patch.nextAction = 'Follow up';
      return patch;
    }
    case 'discovery': return { leadStatus: 'Qualified', aiStatus: 'AI responding', dealStage: 'Discovery call', nextFollowUp: '', nextAction: '' };
    case 'call-booked': return { leadStatus: 'New', aiStatus: 'Call booked', nextFollowUp: '', nextAction: '' };
    case 'proposal': return { leadStatus: 'Qualified', aiStatus: 'AI responding', dealStage: 'Proposal', nextFollowUp: '', nextAction: '' };
    case 'negotiation': return { leadStatus: 'Qualified', aiStatus: 'AI responding', dealStage: 'Negotiation', nextFollowUp: '', nextAction: '' };
    case 'fee-discussed': return { leadStatus: 'New', aiStatus: 'Fee discussed', nextFollowUp: '', nextAction: '' };
    case 'pending': return { leadStatus: 'New', aiStatus: 'Waiting on partner', nextFollowUp: '', nextAction: '' };
    case 'won': return { leadStatus: 'Won - Client', aiStatus: 'AI responding', dealStage: 'Won', nextFollowUp: '', nextAction: '' };
    default: return null;
  }
}

// Pure: the due-date line on a board card. Overdue and due-today get
// a highlight pill; a future date shows as-is; no date is muted.
function todoCardWhen(lead, todayStr) {
  const d = String(lead.nextFollowUp || '').slice(0, 10);
  if (!d) return { text: 'No date', cls: '' };
  if (d < todayStr) return { text: `Overdue · ${d}`, cls: 'pill red' };
  if (d === todayStr) return { text: 'Due today', cls: 'pill warm' };
  return { text: d, cls: '' };
}

function todoBoardCard(l) {
  const wa = waHref(l.whatsappNumber);
  const when = todoCardWhen(l, todayIstStr());
  return `<div class="kanban-card todo-card" data-lead="${l.id}">
    <div class="todo-card-main"><strong>${esc(l.fullName || l.whatsappNumber || 'Unnamed')}</strong>
      <span class="muted">${esc(l.whatsappNumber || '')}</span>
      ${l.nextAction ? `<span class="muted">· ${esc(l.nextAction)}</span>` : ''}
      <span class="muted followup-hint">Suggested: ${esc(todoFollowUpLabel(l))}</span></div>
    <div class="todo-when">${when.cls ? `<span class="${when.cls}">${esc(when.text)}</span>` : `<span class="muted">${esc(when.text)}</span>`}</div>
    <div class="todo-actions">
      <button class="btn-call" data-todo-call="${l.id}">Call</button>
      ${wa ? `<a class="btn-wa" href="${wa}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
      <button class="btn-secondary" data-todo-snooze="${l.id}">Snooze to tomorrow</button>
      <button class="btn-secondary" data-todo-done="${l.id}">Mark done</button>
    </div>
  </div>`;
}

// Pure HTML for the board: all nine columns always render (an empty
// column is a workflow stage with nothing in it, not a missing
// column). Cards sort most urgent first inside a column — overdue,
// then today, then dated, then undated, then by name.
function todoBoardHtml() {
  const groups = {};
  for (const c of TODO_BOARD_COLS) groups[c.stage] = [];
  for (const l of leadsCache) {
    const col = todoBoardColumn(l, todoDoneIds);
    if (col) groups[col].push(l);
  }
  const byUrgency = (a, b) => {
    const da = String(a.nextFollowUp || '').slice(0, 10) || '9999-99-99';
    const db = String(b.nextFollowUp || '').slice(0, 10) || '9999-99-99';
    return da.localeCompare(db) || String(a.fullName || '').localeCompare(String(b.fullName || ''));
  };
  for (const c of TODO_BOARD_COLS) groups[c.stage].sort(byUrgency);
  return `<div class="kanban-wrap"><div class="kanban-nav-row">
      <span class="muted">Drag a card to another column to move it · on mobile, press and hold a card to drag</span>
      <span class="kanban-nav-btns">
        <button class="kanban-nav" data-kanban-scroll="-1" aria-label="Scroll columns left">‹</button>
        <button class="kanban-nav" data-kanban-scroll="1" aria-label="Scroll columns right">›</button>
      </span>
    </div>
    <div class="kanban" data-todo-board>${TODO_BOARD_COLS.map((c) => `
      <div class="kanban-col" data-stage="${c.stage}"><h3>${c.title} (${groups[c.stage].length})</h3>
      ${groups[c.stage].length ? groups[c.stage].map(todoBoardCard).join('') : '<p class="muted empty">Nothing here.</p>'}</div>`).join('')}</div></div>`;
}

// Render the board into a container and wire it: the same row
// actions as the list (bindTodoActions), card click opens the lead
// (clicks on buttons / links / inputs never do — they are taps on
// those controls), and the shared kanban drag with the board's own
// move handler. No reload, no route change, ever.
function renderTodoBoardInto(el) {
  if (!el) return;
  el.innerHTML = `${todoBoardHtml()}<section class="todo-section">${todoTasksHtml()}</section>`;
  bindTodoActions(el);
  el.querySelectorAll('.todo-card').forEach((card) => card.addEventListener('click', (e) => {
    if (e.target.closest('button,a,input,select')) return;
    openLead(Number(card.dataset.lead));
  }));
  enableKanban(el.querySelector('.kanban'), {
    onMove: (leadId, target, from, kanbanEl) => moveTodoCard(leadId, target, from, kanbanEl),
    rerender: () => rerenderTodoRoots(),
    toastMsg: 'Follow-up updated.',
  });
}

// Move a board card between columns: optimistic in-place DOM move
// (shared moveKanbanCardDom — card + column counts move at once),
// then the PATCH from todoDropPatch, then a re-render from the
// cache. On a failed save the cache and the DOM roll back and the
// error is toasted. The Done set moves with the card: into Done adds
// it, out of Done removes it (a fresh follow-up revives the card).
// A Pre-qualifier dragging here gets the server's 403 (they may only
// set leadStatus/reason) and the card rolls back, same as the Leads
// kanban. Nothing here touches the route or reloads the page.
async function moveTodoCard(leadId, targetStage, fromStage, kanbanEl) {
  const lead = leadsCache.find((l) => l.id === leadId);
  if (!lead || targetStage === fromStage) return;
  const patch = todoDropPatch(targetStage, lead);
  if (!patch) return;
  kanbanNoteDragged();
  const prev = { nextFollowUp: lead.nextFollowUp, nextAction: lead.nextAction, leadStatus: lead.leadStatus, aiStatus: lead.aiStatus, dealStage: lead.dealStage };
  const wasDone = todoDoneIds.has(leadId);
  Object.assign(lead, patch);
  if (targetStage === 'done') todoDoneIds.add(leadId);
  else todoDoneIds.delete(leadId);
  moveKanbanCardDom(kanbanEl, leadId, targetStage);
  try {
    const d = await api(`/api/leads/${leadId}`, 'PATCH', patch);
    if (d && d.lead) Object.assign(lead, d.lead);
    toast(targetStage === 'done' ? 'Marked done.' : 'Follow-up updated.');
  } catch (e) {
    Object.assign(lead, prev);
    if (wasDone) todoDoneIds.add(leadId); else todoDoneIds.delete(leadId);
    moveKanbanCardDom(kanbanEl, leadId, fromStage);
    toast(e.message);
  }
  rerenderTodoRoots();
  kanbanNoteSettled();
}

// Render the whole To-do (both sections) into any container — the
// full To-do view and the panel on the Kanban board share this one
// function, so an action in either place updates the same way. Re-
// renders only the container it is given: the board, the route and
// the rest of the page are never touched.
function renderTodoInto(el, opts) {
  if (!el) return;
  // Batch 25: the full view is the board; only the compact panel
  // under the Leads kanban stays a list.
  if (!opts || !opts.panel) { renderTodoBoardInto(el); return; }
  el.innerHTML = `
    <div class="page-head"><h2>To-do</h2><p class="sub"><a href="#/todo">Open full to-do</a></p></div>
    <section class="todo-section">${todoFollowUpsHtml()}</section>
    <section class="todo-section">${todoTasksHtml()}</section>`;
  bindTodoActions(el);
}

function bindTodoActions(el) {
  el.querySelectorAll('[data-todo-call]').forEach((b) => b.addEventListener('click', () => {
    const lead = leadsCache.find((l) => l.id === Number(b.dataset.todoCall));
    if (lead) confirmAndCall(lead);
  }));
  el.querySelectorAll('[data-todo-snooze]').forEach((b) => b.addEventListener('click', () => todoSnooze(Number(b.dataset.todoSnooze))));
  el.querySelectorAll('[data-todo-done]').forEach((b) => b.addEventListener('click', () => todoMarkDone(Number(b.dataset.todoDone))));
  const addBtn = el.querySelector('#todo-add');
  if (addBtn) addBtn.addEventListener('click', () => {
    const titleEl = el.querySelector('#todo-new-title');
    const dueEl = el.querySelector('#todo-new-due');
    const ownerEl = el.querySelector('#todo-new-owner');
    const leadEl = el.querySelector('#todo-new-lead');
    todoCreateTask({
      title: titleEl ? titleEl.value.trim() : '',
      due_date: dueEl ? dueEl.value : '',
      owner: ownerEl ? ownerEl.value.trim() : '',
      lead_id: leadEl && leadEl.value ? Number(leadEl.value) : null,
    });
  });
  el.querySelectorAll('[data-task-done]').forEach((cb) => cb.addEventListener('change', () => todoToggleTask(Number(cb.dataset.taskDone), cb.checked)));
  el.querySelectorAll('[data-task-due]').forEach((inp) => inp.addEventListener('change', () => todoPatchTask(Number(inp.dataset.taskDue), { due_date: inp.value })));
  el.querySelectorAll('[data-task-owner]').forEach((inp) => inp.addEventListener('change', () => todoPatchTask(Number(inp.dataset.taskOwner), { owner: inp.value.trim() })));
  el.querySelectorAll('[data-task-del]').forEach((b) => b.addEventListener('click', () => todoDeleteTask(Number(b.dataset.taskDel))));
}

// Re-render every To-do container on screen (the full view and/or
// the Kanban panel) from the caches — in place, no reload, no route
// change. If none is on screen there is nothing to do.
function rerenderTodoRoots() {
  if (typeof document === 'undefined' || !document.querySelectorAll) return;
  document.querySelectorAll('[data-todo-root]').forEach((el) => renderTodoInto(el, { panel: el.dataset && el.dataset.todoPanel === '1' }));
}

// Mark done: clears the follow-up date AND the action, so the lead
// leaves the list. The server records the change in the Activity Log
// ("Updated: Next action, Next follow-up") and marks the lead
// pendingPush, so it syncs to the sheet like any other edit.
async function todoMarkDone(leadId) {
  const lead = leadsCache.find((l) => l.id === leadId);
  if (!lead) return;
  try {
    const d = await api(`/api/leads/${leadId}`, 'PATCH', { nextFollowUp: '', nextAction: '' });
    if (d && d.lead) Object.assign(lead, d.lead);
    else { lead.nextFollowUp = ''; lead.nextAction = ''; lead.pendingPush = 1; }
    // Batch 25: the card moves into the board's Done column.
    todoDoneIds.add(leadId);
    rerenderTodoRoots();
  } catch (e) { toast(e.message); }
}

// Snooze: same action, tomorrow (IST). The lead stays in the list,
// now under Tomorrow / Upcoming. A snoozed lead is live work again,
// so it leaves the board's Done column when it was there.
async function todoSnooze(leadId) {
  const lead = leadsCache.find((l) => l.id === leadId);
  if (!lead) return;
  const tomorrow = tomorrowIstStr();
  try {
    const d = await api(`/api/leads/${leadId}`, 'PATCH', { nextFollowUp: tomorrow });
    if (d && d.lead) Object.assign(lead, d.lead);
    else { lead.nextFollowUp = tomorrow; lead.pendingPush = 1; }
    todoDoneIds.delete(leadId);
    rerenderTodoRoots();
  } catch (e) { toast(e.message); }
}

async function todoCreateTask(body) {
  const title = String(body.title || '').trim();
  if (!title) { toast('Give the task a title.'); return; }
  try {
    const d = await api('/api/tasks', 'POST', { title, due_date: body.due_date || '', owner: body.owner || '', lead_id: body.lead_id || null });
    if (d && d.task) tasksCache.unshift(d.task);
    else { tasksLoaded = false; await loadTasks(); }
    rerenderTodoRoots();
  } catch (e) { toast(e.message); }
}

async function todoToggleTask(id, done) {
  try {
    const d = await api(`/api/tasks/${id}`, 'PATCH', { done });
    const t = tasksCache.find((x) => x.id === id);
    if (t) { if (d && d.task) Object.assign(t, d.task); else t.done = !!done; }
    rerenderTodoRoots();
  } catch (e) { toast(e.message); rerenderTodoRoots(); }
}

async function todoPatchTask(id, patch) {
  try {
    const d = await api(`/api/tasks/${id}`, 'PATCH', patch);
    const t = tasksCache.find((x) => x.id === id);
    if (t) { if (d && d.task) Object.assign(t, d.task); else Object.assign(t, patch); }
    rerenderTodoRoots();
  } catch (e) { toast(e.message); rerenderTodoRoots(); }
}

async function todoDeleteTask(id) {
  try {
    await api(`/api/tasks/${id}`, 'DELETE');
    tasksCache = tasksCache.filter((x) => x.id !== id);
    rerenderTodoRoots();
  } catch (e) { toast(e.message); }
}

async function renderTodo(view) {
  view = view || $('#view');
  await loadLeads();
  await loadTasks();
  view.innerHTML = `<div class="page-head"><h1>To-do</h1>
    <p class="sub">Follow-ups, calls, proposals, negotiations and closes — drag a card to move it.</p></div>
    <div data-todo-root></div>`;
  renderTodoInto(view.querySelector('[data-todo-root]'));
}

async function renderLeads(view) {
  view = view || $('#view');
  await loadLeads();
  const list = filteredLeads();
  const pendingCount = leadsCache.filter((l) => l.pendingPush).length;
  const tabs = [['all', 'All'], ['hot', 'Hot'], ['warm', 'Warm'], ['needs-human', 'Needs human reply'], ['unassigned', 'Unassigned'], ['due', 'Follow-ups due'], ['stale', 'Stale'], ['no-response', 'No response'], ['briefs-pending', 'Briefs pending'], ['won', 'Won'], ['prequal', 'Pre-qualify'], ['pending-edits', `Has local edits${pendingCount ? ` (${pendingCount})` : ''}`]];
  view.innerHTML = `
    <div class="page-head"><h1>Leads</h1>
    <p class="sub">${list.length} leads shown · ${leadsCache.length} total</p></div>
    <div class="view-tabs">
      ${tabs.map(([v, label]) => `<button class="view-tab ${leadsView === v ? 'active' : ''}" data-view="${v}">${label}</button>`).join('')}
      <button class="view-tab ${leadsMode === 'table' ? 'active' : ''}" data-mode="table">Table</button>
      <button class="view-tab ${leadsMode === 'kanban' ? 'active' : ''}" data-mode="kanban">Kanban</button>
    </div>
    <div class="filters">
      <select id="f-status"><option value="">All statuses</option>${selectOptions(LEAD_STATUSES, leadsFilters.status)}</select>
      <select id="f-ai"><option value="">All AI statuses</option>${selectOptions(AI_STATUSES, leadsFilters.aiStatus)}</select>
      <select id="f-source"><option value="">All sources</option>${selectOptions(SOURCES, leadsFilters.source)}</select>
      <select id="f-need"><option value="">All needs</option>${selectOptions(NEEDS, leadsFilters.need)}</select>
    </div>
    ${(leadsFilters.date || leadsFilters.dealStage) ? `<div class="active-filters">${leadsFilters.date ? `<button class="filter-chip" data-clear-date>Created ${esc(chartDayLabel(leadsFilters.date))} ×</button>` : ''}${leadsFilters.dealStage ? `<button class="filter-chip" data-clear-stage>Stage: ${esc(leadsFilters.dealStage)} ×</button>` : ''}</div>` : ''}
    <div id="leads-body"></div>`;
  view.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { leadsView = b.dataset.view; renderLeads(); }));
  view.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { leadsMode = b.dataset.mode; renderLeads(); }));
  const bindFilter = (id, key) => { const el = view.querySelector(id); el.addEventListener('change', () => { leadsFilters[key] = el.value; renderLeads(); }); };
  bindFilter('#f-status', 'status'); bindFilter('#f-ai', 'aiStatus'); bindFilter('#f-source', 'source'); bindFilter('#f-need', 'need');
  // Batch 31: the dashboard-driven filters (chart day, deal stage)
  // show as chips so the list never looks filtered for no reason.
  const clearDateBtn = view.querySelector('[data-clear-date]');
  if (clearDateBtn) clearDateBtn.addEventListener('click', () => { leadsFilters.date = ''; renderLeads(); });
  const clearStageBtn = view.querySelector('[data-clear-stage]');
  if (clearStageBtn) clearStageBtn.addEventListener('click', () => { leadsFilters.dealStage = ''; renderLeads(); });
  const body = view.querySelector('#leads-body');
  if (leadsMode === 'table') {
    body.innerHTML = `<div class="card"><table>
      <thead><tr><th>Name</th><th>Number</th><th>Business</th><th>Need</th><th>AI status</th><th>Score</th><th>Tier</th><th>Status</th><th>Owner</th><th>Next follow-up</th><th>Local edits</th></tr></thead>
      <tbody>${list.map((l) => `<tr class="row-link${isNewLead(l) ? ' row-new' : ''}" data-lead="${l.id}">
        <td><strong>${esc(l.fullName || '—')}</strong>${isNewLead(l) ? ' ' + newBadgeHtml() : ''}</td><td>${esc(l.whatsappNumber)}</td><td>${esc(l.business || '—')}</td>
        <td>${esc(l.need || '—')}</td><td>${esc(l.aiStatus || '—')}</td><td>${l.score}</td><td>${pillFor(l.tier)}</td>
        <td>${esc(l.leadStatus)}</td><td>${esc(l.owner || '—')}</td><td>${l.nextFollowUp ? esc(l.nextFollowUp.slice(0, 10)) : '—'}</td><td>${l.pendingPush ? '<strong>Yes</strong>' : '—'}</td></tr>`).join('')}</tbody>
    </table>${list.length === 0 ? '<p class="muted">No leads match.</p>' : ''}</div>`;
  } else {
    const cols = {};
    for (const s of LEAD_STATUSES) cols[s] = [];
    for (const l of list) (cols[l.leadStatus] || (cols[l.leadStatus] = [])).push(l);
    body.innerHTML = `<div class="kanban-nav-row">
      <span class="muted">Drag a card to another column to move it · on mobile, press and hold a card to drag</span>
      <span class="kanban-nav-btns">
        <button class="kanban-nav" data-kanban-scroll="-1" aria-label="Scroll columns left">‹</button>
        <button class="kanban-nav" data-kanban-scroll="1" aria-label="Scroll columns right">›</button>
      </span>
    </div>
    <div class="kanban">${Object.entries(cols).map(([stage, items]) => `
      <div class="kanban-col" data-stage="${esc(stage)}"><h3>${esc(stage)} (${items.length})</h3>
      ${items.map((l) => `<div class="kanban-card row-link${isNewLead(l) ? ' is-new' : ''}" data-lead="${l.id}">
        <div class="name">${esc(l.fullName || 'No name')}${isNewLead(l) ? ' ' + newBadgeHtml() : ''}</div>
        <div class="meta">${esc(l.whatsappNumber)} · ${l.score} · ${esc(l.aiStatus || '')}${l.pendingPush ? ' · <strong>Local edits</strong>' : ''}</div>
        <select data-move="${l.id}" onclick="event.stopPropagation()">${selectOptions(LEAD_STATUSES, l.leadStatus)}</select>
      </div>`).join('')}</div>`).join('')}</div>
      <div data-todo-root data-todo-panel="1" class="todo-panel"></div>`;
    body.querySelectorAll('[data-move]').forEach((sel) => sel.addEventListener('change', async () => {
      try { await api(`/api/leads/${sel.dataset.move}`, 'PATCH', { leadStatus: sel.value }); toast('Status updated.'); renderLeads(); }
      catch (e) { toast(e.message); }
    }));
    enableKanban(body.querySelector('.kanban'), { field: 'leadStatus', rerender: () => renderLeads(), toastMsg: 'Status updated.' });
    // The To-do panel lives under the board (same content as the full
    // To-do view). loadTasks is cached after the first call, so this
    // adds no fetch on later renders; until the Worker deploy lands
    // the team-tasks section shows its plain note instead.
    await loadTasks();
    renderTodoInto(body.querySelector('[data-todo-root]'), { panel: true });
  }
  view.querySelectorAll('[data-lead]').forEach((el) => el.addEventListener('click', () => openLead(Number(el.dataset.lead))));
}

function fieldRow(label, inner) {
  return `<div><label>${label}</label>${inner}</div>`;
}

// --- Batch 29: Meeting logs ------------------------------------------
// The lead detail's "Timeline" is now "Meeting logs": the Activity
// Log entries AND the lead's past meetings, merged newest first —
// so the section is never empty for a lead with meetings even when
// the log has nothing yet, and a logged call shows up next to the
// meet it was about. Two things made it empty before: the sync pull
// adopted status changes with no Activity Log entry at all (batch
// 29 logs those as 'lead.sync' in the Worker), and the log-call
// endpoint is not live yet (batch 19 Worker, still undeployed), so
// no 'lead.call' entries could exist. The meetings half of this
// merge does not depend on either — a lead with a booked meet shows
// it here as soon as the calendar feed returns it.
// Pure: does this calendar event belong to this lead? Number match
// first (the daksh → Damah case), then an exact full-name match.
// Deliberately NO first-name-only fallback here: with a single lead
// there is no list to check uniqueness against, and a first-name
// match would false-positive on any other lead sharing the name.
function meetingBelongsToLead(ev, lead) {
  if (!ev || !lead) return false;
  const phone = meetingDescPhone(ev);
  if (phone && digitsOf(phone) && digitsOf(phone) === digitsOf(lead.whatsappNumber)) return true;
  const want = String(meetingPersonName(ev.summary) || '').trim().toLowerCase();
  const name = String(lead.fullName || '').trim().toLowerCase();
  return !!want && want === name;
}
// Pure: merge activity entries + past meetings into one
// newest-first list. `activities` are audit_log rows; `meetings`
// are the lead's past calendar events; `notes` are the lead's D1
// meeting notes (each meeting carries its own).
function meetingLogEntries(activities, meetings, notes) {
  const out = [];
  for (const e of (activities || [])) {
    out.push({ kind: 'activity', ts: e.created_at || '', actor: e.actor_name || e.actor_email || 'Someone', role: e.actor_role || '', action: e.action || '', detail: e.detail || '' });
  }
  for (const ev of (meetings || [])) {
    out.push({ kind: 'meeting', ts: ev.start || '', ev, notes: (notes || []).filter((n) => (n.event_id || '') === (ev.id || '')) });
  }
  out.sort((a, b) => (Date.parse(b.ts || '') || 0) - (Date.parse(a.ts || '') || 0));
  return out;
}
// Pure HTML for one merged entry.
function meetingLogEntryHtml(entry, canDeleteNote, nowMs) {
  if (entry.kind === 'activity') {
    return `<div class="list-item">
      <strong>${esc(entry.actor)}</strong> <span class="muted">(${esc(entry.role)})</span> · ${esc(entry.action)}
      <div class="muted">${fmtDate(entry.ts)}</div>
      ${entry.detail ? `<div>${esc(entry.detail)}</div>` : ''}
    </div>`;
  }
  const ev = entry.ev;
  const when = `${meetDayLabel(ev.start, nowMs)} · ${istTime(ev.start)}${ev.end && String(ev.end).includes('T') ? ' – ' + istTime(ev.end) : ''}`;
  const links = [];
  if (ev.hangoutLink) links.push(`<a href="${esc(ev.hangoutLink)}" target="_blank" rel="noopener">Join Meet</a>`);
  for (const a of (ev.attachments || [])) {
    if (a && a.fileUrl) links.push(`<a href="${esc(a.fileUrl)}" target="_blank" rel="noopener">${esc(a.title || 'Meeting notes')}</a>`);
  }
  return `<div class="list-item meet-log">
    <strong>${esc(meetingPersonName(ev.summary) || ev.summary || '(No title)')}</strong> <span class="muted">· ${esc(when)}</span>
    ${links.length ? `<div>${links.join(' · ')}</div>` : ''}
    ${entry.notes && entry.notes.length ? `<div class="meet-log-notes">${meetingNotesListHtml(entry.notes, canDeleteNote)}</div>` : ''}
  </div>`;
}
// Pure HTML for the whole Meeting logs section, including the
// attach form (or the graceful note when the notes endpoint is
// unavailable). `meetings` are the lead's past meetings for the
// form's selector; `focusEventId` pre-selects one — the meeting
// the lead was just added from. When the Activity Log fetch failed
// but meetings exist, the meetings still render with a short note;
// when everything failed, the section says so instead of sitting
// on "Loading…".
function meetingLogsHtml(entries, meetings, notesAvailable, focusEventId, canDeleteNote, nowMs, activityFailed) {
  let body = '';
  if (activityFailed && !entries.length) {
    body = '<p class="muted">Could not load the meeting logs.</p>';
  } else {
    body = (activityFailed ? '<p class="muted">Activity log could not be loaded — meetings below.</p>' : '')
      + (entries.length
        ? entries.map((e) => meetingLogEntryHtml(e, canDeleteNote, nowMs)).join('')
        : '<p class="muted">No meetings or activity recorded yet.</p>');
  }
  const form = !notesAvailable
    ? '<p class="muted">Meeting notes attach after the next update.</p>'
    : (meetings && meetings.length
      ? `<div class="card meet-notes-form" id="lm-note-form"><h3>Add meeting notes</h3>
        <p class="muted">Attach a notes link to one of this lead's meetings — a Google Doc, a Drive file, or any web link.</p>
        <div class="form-grid">
          ${fieldRow('Meeting', `<select id="lm-note-meeting">${meetings.map((ev) => `<option value="${esc(ev.id || '')}" ${ev.id === focusEventId ? 'selected' : ''}>${esc(meetingPersonName(ev.summary) || ev.summary || '(No title)')} — ${esc(meetDayLabel(ev.start, nowMs))} ${esc(istTime(ev.start))}</option>`).join('')}</select>`)}
          ${fieldRow('Title', `<input id="lm-note-title" maxlength="200" placeholder="e.g. Discovery call notes">`)}
          ${fieldRow('Link', `<input id="lm-note-url" placeholder="https://…">`)}
        </div>
        <div class="modal-actions"><button type="button" class="btn-secondary" id="lm-note-save">Add note</button></div>
      </div>`
      : '');
  return `<h3>Meeting logs</h3>${body}${form}`;
}
// Load + render the Meeting logs section for an open lead detail.
// Three best-effort fetches in parallel: the Activity Log, the
// calendar feed (past meetings for this lead), and the D1 meeting
// notes. Any one failing still renders the rest — the section never
// toasts on load and never sits on "Loading…". Re-run after a save
// / delete / sync to refresh in place.
async function loadMeetingLogs(id, lead, focusEventId) {
  const el = $('#lm-timeline');
  if (!el) return;
  const nowMs = Date.now();
  const [acts, events, notesRes] = await Promise.allSettled([
    api(`/api/activity-log?lead_id=${id}&limit=100`, 'GET'),
    fetchMeetEvents(),
    api(`/api/leads/${id}/meeting-notes`, 'GET'),
  ]);
  const el2 = $('#lm-timeline');
  if (!el2) return;
  const activityFailed = acts.status === 'rejected';
  const activities = activityFailed ? [] : ((acts.value && acts.value.entries) || []);
  const allEvents = events.status === 'fulfilled' ? (events.value || []) : [];
  const meetings = pastMeetings(allEvents, nowMs).items.filter((ev) => meetingBelongsToLead(ev, lead));
  meetingLogsMeetings = meetings;
  const notesAvailable = notesRes.status === 'fulfilled';
  const notes = notesAvailable ? ((notesRes.value && notesRes.value.notes) || []) : [];
  const entries = meetingLogEntries(activities, meetings, notes);
  el2.innerHTML = meetingLogsHtml(entries, meetings, notesAvailable, focusEventId || '', isAdminOrSuperadmin(), nowMs, activityFailed);
  // Attach form (only rendered when the endpoint is available and
  // the lead has past meetings).
  const saveBtn = $('#lm-note-save');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const sel = $('#lm-note-meeting');
    const ev = meetingLogsMeetings.find((m) => (m.id || '') === (sel ? sel.value : ''));
    if (!ev) { toast('Pick a meeting first.'); return; }
    await saveMeetingNote('lm', id, ev, () => loadMeetingLogs(id, lead, ev.id));
  });
  bindMeetingNoteDeletes(el2, id, () => loadMeetingLogs(id, lead, focusEventId || ''));
}

async function openLead(id, opts = {}) {
  // A click that follows a kanban drag (desktop or touch) must not open
  // the lead — the user was moving the card, not tapping it.
  if (kanbanClickSuppressed()) return;
  const data = await api(`/api/leads/${id}`, 'GET');
  const l = data.lead;
  // Batch 29: remember the open lead so a sync can refresh its
  // Meeting logs in place (see syncNow).
  openLeadId = id;
  openLeadRecord = l;
  $('#lead-modal-title').innerHTML = `${esc(l.fullName || 'No name')} · ${esc(l.whatsappNumber)}${isNewLead(l) ? ' ' + newBadgeHtml() : ''}`;
  const team = isManagerOrAbove()
    ? await api('/api/team', 'GET').catch(() => ({ members: [] }))
    : { members: [] };
  // If the lead's owner is not on the roster any more (renamed or
  // removed member, or an owner set in the sheet), keep them as an
  // option — otherwise the select defaults to "Unassigned" and the
  // next save silently unassigns the lead.
  const ownerOptions = ['<option value="">Unassigned</option>'].concat(
    (l.owner && !team.members.some((m) => m.name === l.owner))
      ? [`<option value="${esc(l.owner)}" selected>${esc(l.owner)} (not on roster)</option>`]
      : [],
    team.members.map((m) => `<option value="${esc(m.name)}" ${m.name === l.owner ? 'selected' : ''}>${esc(m.name)}</option>`),
  ).join('');
  // A pre-qualifier sees a slim form: only Qualified / Not qualified +
  // Reason. Every other field is Admin/Manager/Closer territory, and
  // the server rejects anything else from this role anyway.
  const isPrequal = viewer() && viewer().role === 'Pre-qualifier';
  const formHtml = isPrequal ? `
    <div class="form-grid">
      ${fieldRow('WhatsApp number', phoneFieldHtml(l))}
      ${fieldRow('Lead status', `<select id="lm-status"><option value="Qualified" ${l.leadStatus === 'Qualified' ? 'selected' : ''}>Qualified</option><option value="Disqualified" ${l.leadStatus === 'Disqualified' ? 'selected' : ''}>Not qualified</option></select>`)}
      ${fieldRow('Reason', `<select id="lm-reason"><option value="">—</option>${selectOptions(REASONS, l.reason)}</select>`)}
    </div>
    <p class="muted">As a pre-qualifier you can only mark this lead Qualified / Not qualified and set the reason. Your decision is recorded with your name and time in the lead's Meeting logs (visible to Admin/Manager).</p>` : `
    <div class="form-grid">
      ${fieldRow('WhatsApp number', phoneFieldHtml(l))}
      ${fieldRow('Full name', `<input id="lm-name" value="${esc(l.fullName)}">`)}
      ${fieldRow('Business', `<input id="lm-business" value="${esc(l.business)}">`)}
      ${fieldRow('Source', `<select id="lm-source">${selectOptions(SOURCES, l.source)}</select>`)}
      ${fieldRow('Need', `<select id="lm-need">${selectOptions(NEEDS, l.need)}</select>`)}
      ${fieldRow('AI status', `<select id="lm-ai">${selectOptions(AI_STATUSES, l.aiStatus)}</select>`)}
      ${fieldRow('Lead status', `<select id="lm-status">${selectOptions(LEAD_STATUSES, l.leadStatus)}</select>`)}
      ${fieldRow('Reason', `<select id="lm-reason"><option value="">—</option>${selectOptions(REASONS, l.reason)}</select>`)}
      ${fieldRow('Owner', `<select id="lm-owner">${ownerOptions}</select>`)}
      ${fieldRow('Next action', `<select id="lm-action"><option value="">—</option>${selectOptions(NEXT_ACTIONS, l.nextAction)}</select>`)}
      ${fieldRow('Action due', `<input id="lm-actiondue" type="date" value="${esc((l.actionDue || '').slice(0, 10))}">`)}
      ${fieldRow('Next follow-up', `<input id="lm-followup" type="date" value="${esc((l.nextFollowUp || '').slice(0, 10))}">`)}
      ${fieldRow('Deal stage', `<select id="lm-stage">${selectOptions(DEAL_STAGES, l.dealStage)}</select>`)}
      ${fieldRow('Deal value (₹)', `<input id="lm-value" type="number" min="0" value="${l.dealValue || 0}">`)}
      ${fieldRow('Contact attempts', `<input id="lm-attempts" type="number" min="0" value="${l.contactAttempts || 0}">`)}
      <div class="full">${fieldRow('Last AI message', `<textarea id="lm-msg" rows="3">${esc(l.lastAiMessage)}</textarea>`)}</div>
      <div class="full">${fieldRow('Notes', `<textarea id="lm-notes" rows="3">${esc(l.notes)}</textarea>`)}</div>
    </div>`;
  $('#lead-modal-body').innerHTML = `
    <div class="brief"><span class="flag">${esc(l.briefFlag)}</span> — ${esc(l.brief || 'Brief pending.')}</div>
    ${followUpSectionHtml(l)}
    ${formHtml}
    <p class="muted">Score ${l.score} · ${esc(l.tier)} · First contact ${fmtDate(l.firstContactAt)} · Last activity ${fmtDate(l.lastActivityAt)} · Sheet row ${l.sheetRow || '—'}${l.pendingPush ? ' · <strong>Has local edits waiting to push</strong>' : ''}</p>
    <div class="modal-actions">
      <button id="lm-save" class="btn-primary">Save</button>
      <button id="lm-brief" class="btn-secondary">Regenerate brief</button>
      <button id="lm-meet-btn" class="btn-secondary">Schedule meet</button>
      ${isAdminOrSuperadmin() ? '<button id="lm-delete" class="btn-danger">Delete lead</button>' : ''}
    </div>
    <div id="lm-meet"></div>
    ${logCallBoxHtml()}
    <div id="lm-txns"><h3>Transactions &amp; notes</h3><p class="muted">Loading…</p></div>
    ${isManagerOrAbove() ? '<div id="lm-timeline"><h3>Meeting logs</h3><p class="muted">Loading…</p></div>' : ''}`;
  $('#lead-modal').hidden = false;
  // Meeting logs (Superadmin/Admin/Manager only — the endpoint
  // is closed to closers and pre-qualifiers, so they get no
  // Meeting logs section at all). Activity Log entries + the
  // lead's past meetings, merged newest first.
  if (isManagerOrAbove()) {
    loadMeetingLogs(id, l, opts.focusEventId).catch(() => {});
  }
  // Tap-to-call: one button, beside the phone field. It never dials
  // directly — confirmAndCall shows the name + number first.
  const callBtn = $('#lm-call');
  if (callBtn) callBtn.addEventListener('click', () => confirmAndCall(l));
  // Recommended follow-up: copy only. Nothing here sends a message —
  // the team member copies the draft (or opens wa.me) and sends it
  // from their own WhatsApp. The draft is recomputed from the lead
  // record at click time, so it can never be a stale copy.
  const copyBtn = $('#lm-copy-followup');
  if (copyBtn) copyBtn.addEventListener('click', () => copyFollowUpDraft(recommendFollowUp(l).draft));
  // Log a call: outcome + optional note; attempts +1, Last Contact =
  // now, outcome appended to notes (pushes to the sheet like any
  // other edit). Re-opens the lead so attempts/notes refresh.
  const lcSave = $('#lc-save');
  if (lcSave) lcSave.addEventListener('click', async () => {
    try {
      await api(`/api/leads/${id}/log-call`, 'POST', { outcome: $('#lc-outcome').value, note: $('#lc-note').value });
      toast('Call logged.');
      openLead(id);
    } catch (e) { toast(e.message); }
  });
  renderLeadTxns(id);
  $('#lm-save').addEventListener('click', async () => {
    try {
      // A pre-qualifier sends only the qualification decision; the
      // server rejects anything else from this role.
      const patch = isPrequal
        ? { leadStatus: $('#lm-status').value, reason: $('#lm-reason').value }
        : {
          fullName: $('#lm-name').value, business: $('#lm-business').value,
          source: $('#lm-source').value, need: $('#lm-need').value, aiStatus: $('#lm-ai').value,
          leadStatus: $('#lm-status').value, reason: $('#lm-reason').value, owner: $('#lm-owner').value,
          nextAction: $('#lm-action').value, actionDue: $('#lm-actiondue').value, nextFollowUp: $('#lm-followup').value,
          dealStage: $('#lm-stage').value, dealValue: Number($('#lm-value').value) || 0,
          contactAttempts: Number($('#lm-attempts').value) || 0,
          lastAiMessage: $('#lm-msg').value, notes: $('#lm-notes').value,
        };
      await api(`/api/leads/${id}`, 'PATCH', patch);
      // Batch 25: a follow-up set here revives the lead out of the
      // To-do board's Done column (it is live work again).
      if (patch.nextFollowUp || patch.nextAction) todoDoneIds.delete(id);
      toast('Lead saved.');
      $('#lead-modal').hidden = true;
      route();
    } catch (e) { toast(e.message); }
  });
  $('#lm-brief').addEventListener('click', async () => {
    try { await api(`/api/leads/${id}/brief`, 'POST', {}); toast('Brief regenerated.'); openLead(id); } catch (e) { toast(e.message); }
  });
  const del = $('#lm-delete');
  if (del) del.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Delete lead', message: 'Delete this lead? This cannot be undone.', okLabel: 'Delete lead' });
    if (!ok) return;
    try { await api(`/api/leads/${id}`, 'DELETE'); toast('Lead deleted.'); $('#lead-modal').hidden = true; route(); } catch (e) { toast(e.message); }
  });
  // Schedule a meet for this lead (every role — a closer only ever
  // opens leads assigned to them, a pre-qualifier only unassigned
  // ones, and the server enforces the same rule). Toggles the
  // scheduler form; on success the Join Meet link stays visible and
  // the Next follow-up field reflects the meet date (the server
  // already set it on the lead).
  $('#lm-meet-btn').addEventListener('click', async () => {
    const box = $('#lm-meet');
    if (!box) return;
    if (box.innerHTML) { box.innerHTML = ''; return; }
    const ctx = await ensureMeetCalendarCtx();
    box.innerHTML = `<div class="card"><h3>Schedule meet</h3><p class="muted">Creates a Google Meet on your connected calendar (or the team's calendar) and sets the lead's next follow-up to the meet time.</p>${meetFormHtml({ leadId: id, leadLabel: l.fullName || l.whatsappNumber, titleDefault: `Discovery call with ${l.fullName || l.whatsappNumber}`, targetName: ctx.targetCalendarName })}</div>`;
    bindMeetForm(box, {
      leadId: id,
      calendarCtx: ctx,
      onScheduled: (res) => {
        const f = $('#lm-followup');
        if (f && res.event && res.event.start) f.value = res.event.start.slice(0, 10);
      },
    });
  });
}

// --- Team Briefing ---------------------------------------------------
// What the team is talking to, in priority order: Hot first, then Warm,
// Cold, then the thin-info / no-response leads. Every lead shows its
// brief + talk track and ends with the same ask: book a discovery call.
// A lead appears in exactly one group (highest priority first).
async function renderBriefing(view) {
  leadsFilters = { search: '', status: '', aiStatus: '', source: '', need: '', date: '', dealStage: '' };
  const leads = await loadLeads();
  const groups = [
    ['Hot — talk first', leads.filter((l) => l.score >= 80)],
    ['Warm', leads.filter((l) => l.score >= 60 && l.score < 80)],
    ['Cold / nurture', leads.filter((l) => l.score >= 40 && l.score < 60)],
    ['Needs info / no response yet', leads.filter((l) => l.score < 40 || l.briefFlag === 'Low info' || l.briefFlag === 'No response yet')],
  ];
  const seen = new Set();
  const deduped = groups.map(([title, items]) => {
    const fresh = items.filter((l) => !seen.has(l.id));
    fresh.forEach((l) => seen.add(l.id));
    return [title, fresh];
  });
  view.innerHTML = `<div class="page-head"><h1>Team Briefing</h1>
    <p class="sub">What the team is talking to, in priority order. Every lead ends with the same ask: book a discovery call.</p></div>` +
    deduped.map(([title, items]) => `<div class="card"><h2>${esc(title)} (${items.length})</h2>
      ${items.map((l) => `<div class="list-item row-link${isNewLead(l) ? ' is-new' : ''}" data-lead="${l.id}">
        <strong>${esc(l.fullName || 'No name')}</strong>${isNewLead(l) ? ' ' + newBadgeHtml() : ''} · ${esc(l.whatsappNumber)} ${pillFor(l.tier)}
        <div class="muted">${esc(l.business || 'No business')} · ${esc(l.need || 'Need not shared')} · ${esc(l.aiStatus || '')}</div>
        ${l.brief ? `<div class="brief"><span class="flag">${esc(l.briefFlag)}</span> — ${esc(l.brief)}</div>` : ''}
        <div class="muted"><strong>Talk track:</strong> ${esc(talkTrackFor(l))}</div>
        <div class="muted"><strong>Next:</strong> ask them to book a discovery call.</div>
      </div>`).join('') || '<p class="muted">None in this group.</p>'}</div>`).join('');
  view.querySelectorAll('[data-lead]').forEach((el) => el.addEventListener('click', () => openLead(Number(el.dataset.lead))));
}

// --- Activity Log ----------------------------------------------------
// Who did what, when. Admin + Manager only (the server enforces it;
// closers never see this nav item). Lead numbers open the lead modal.
async function renderActivity(view, limit = 100) {
  const data = await api(`/api/activity-log?limit=${limit}`, 'GET');
  const entries = data.entries || [];
  view.innerHTML = `<div class="page-head"><h1>Activity Log</h1>
    <p class="sub">Every lead, activity and team change, newest first. An entry keeps the lead's number even after the lead is deleted.</p></div>
    <div class="card">${entries.map((e) => {
      const lead = e.lead_id
        ? `<span class="row-link" data-lead="${e.lead_id}" style="cursor:pointer;color:var(--accent);">${esc(e.lead_number || '#' + e.lead_id)}</span>`
        : `<span class="muted">${esc(e.lead_number || '—')}</span>`;
      return `<div class="list-item">
        <strong>${esc(e.actor_name || e.actor_email || 'Someone')}</strong> <span class="muted">(${esc(e.actor_role || '')})</span> · ${esc(e.action)}
        <div class="muted">${fmtDate(e.created_at)} · Lead ${lead}</div>
        ${e.detail ? `<div>${esc(e.detail)}</div>` : ''}
      </div>`;
    }).join('') || '<p class="muted">No activity recorded yet.</p>'}
    ${entries.length === limit && limit < 500 ? '<button id="act-more" class="btn-secondary" style="margin-top:12px;">Show more (up to 500)</button>' : ''}</div>`;
  view.querySelectorAll('[data-lead]').forEach((el) => el.addEventListener('click', () => openLead(Number(el.dataset.lead))));
  const more = view.querySelector('#act-more');
  if (more) more.addEventListener('click', () => renderActivity(view, 500));
}

function openAddLead() {
  const form = $('#add-lead-form');
  form.innerHTML = `
    ${fieldRow('Full name', '<input name="fullName">')}
    ${fieldRow('WhatsApp number', '<input name="whatsappNumber" placeholder="+91..." required>')}
    ${fieldRow('Business', '<input name="business">')}
    ${fieldRow('Source', `<select name="source">${selectOptions(SOURCES, 'WhatsApp inbound')}</select>`)}
    ${fieldRow('Need', `<select name="need">${selectOptions(NEEDS, 'Performance marketing')}</select>`)}
    ${fieldRow('AI status', `<select name="aiStatus">${selectOptions(AI_STATUSES, 'AI responding')}</select>`)}
    <div class="full"><button type="submit" class="btn-primary">Add lead</button></div>`;
  $('#add-lead-modal').hidden = false;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = Object.fromEntries(fd.entries());
    try {
      await api('/api/leads', 'POST', body);
      toast('Lead added.');
      $('#add-lead-modal').hidden = true;
      route();
    } catch (err) { toast(err.message); }
  };
}

// --- Pipeline --------------------------------------------------------
async function renderPipeline(view) {
  const data = await api('/api/pipeline', 'GET');
  const total = Object.values(data.stages).reduce((a, b) => a + b.length, 0);
  const value = Object.values(data.stages).flat().reduce((a, l) => a + (l.dealValue || 0), 0);
  view.innerHTML = `
    <div class="page-head"><h1>Pipeline</h1>
    <p class="sub">${total} deals · ₹${value.toLocaleString('en-IN')} total value. Drag a card to another column, or change its stage on the card.</p></div>
    <div class="kanban-nav-row">
      <span class="muted">Drag a card to another column to move it · on mobile, press and hold a card to drag</span>
      <span class="kanban-nav-btns">
        <button class="kanban-nav" data-kanban-scroll="-1" aria-label="Scroll columns left">‹</button>
        <button class="kanban-nav" data-kanban-scroll="1" aria-label="Scroll columns right">›</button>
      </span>
    </div>
    <div class="kanban">${DEAL_STAGES.map((stage) => {
      const items = data.stages[stage] || [];
      // Conversion from the previous stage in the funnel chain
      // (count-based; "—" when the previous stage is empty). New is
      // the start of the funnel and Lost is terminal, so neither gets
      // a conversion line.
      const idx = FUNNEL_CHAIN.indexOf(stage);
      let conv = '';
      if (idx > 0) {
        const prev = FUNNEL_CHAIN[idx - 1];
        const m = (data.stages[prev] || []).length;
        conv = `<div class="muted">Conversion from ${esc(prev)}: ${stageConversion(items.length, m)}</div>`;
      }
      return `<div class="kanban-col" data-stage="${esc(stage)}"><h3>${esc(stage)} (${items.length})</h3>${conv}
      ${items.map((l) => `<div class="kanban-card row-link${isNewLead(l) ? ' is-new' : ''}" data-lead="${l.id}">
        <div class="name">${esc(l.fullName || 'No name')}${isNewLead(l) ? ' ' + newBadgeHtml() : ''}</div>
        <div class="meta">${esc(l.whatsappNumber)} · ₹${(l.dealValue || 0).toLocaleString('en-IN')} · ${l.score} pts</div>
        <select data-stage="${l.id}" onclick="event.stopPropagation()">${selectOptions(DEAL_STAGES, l.dealStage)}</select>
      </div>`).join('')}</div>`;
    }).join('')}</div>`;
  view.querySelectorAll('[data-stage]').forEach((sel) => sel.addEventListener('change', async () => {
    try { await api(`/api/leads/${sel.dataset.stage}`, 'PATCH', { dealStage: sel.value }); toast('Deal moved.'); renderPipeline(view); }
    catch (e) { toast(e.message); }
  }));
  enableKanban(view.querySelector('.kanban'), { field: 'dealStage', rerender: () => renderPipeline(view), toastMsg: 'Deal moved.' });
  view.querySelectorAll('[data-lead]').forEach((el) => el.addEventListener('click', () => openLead(Number(el.dataset.lead))));
}

// --- Contacts --------------------------------------------------------
async function renderContacts(view) {
  const data = await api('/api/contacts', 'GET');
  view.innerHTML = `<div class="page-head"><h1>Contacts</h1><p class="sub">Grouped by business.</p></div>` +
    data.contacts.map((g) => `<div class="card"><h2>${esc(g.business)} (${g.leads.length})</h2>
      ${g.leads.map((l) => leadRow(l)).join('')}</div>`).join('');
  view.querySelectorAll('[data-lead]').forEach((el) => el.addEventListener('click', () => openLead(Number(el.dataset.lead))));
}

// --- Activities ------------------------------------------------------
// A pre-qualifier can SEE activities on the unassigned queue but can
// never change them (the server 403s every write) — so the Add form,
// the Delete buttons and the done checkboxes are hidden/disabled for
// them instead of looking clickable and then failing.
async function renderActivities(view) {
  const [acts, leads] = await Promise.all([api('/api/activities', 'GET'), loadLeads(true)]);
  const byId = Object.fromEntries(leads.map((l) => [l.id, l]));
  const isPrequal = viewer() && viewer().role === 'Pre-qualifier';
  const open = acts.activities.filter((a) => !a.done);
  const done = acts.activities.filter((a) => a.done);
  const item = (a) => {
    const lead = byId[a.lead_id];
    return `<div class="check ${a.done ? 'done' : ''}">
      <input type="checkbox" data-act="${a.id}" ${a.done ? 'checked' : ''} ${isPrequal ? 'disabled' : ''} style="width:auto;margin-top:3px;">
      <div><strong>${esc(a.title)}</strong> <span class="pill">${esc(a.type)}</span>
      <div class="muted">${lead ? esc(lead.fullName || lead.whatsappNumber) + ' · ' : ''}${a.due_date ? 'Due ' + esc(a.due_date.slice(0, 10)) : 'No due date'}${a.notes ? ' · ' + esc(a.notes) : ''}</div></div>
      ${isPrequal ? '' : `<button class="btn-link" data-del-act="${a.id}" style="margin-left:auto;">Delete</button>`}
    </div>`;
  };
  view.innerHTML = `<div class="page-head"><h1>Activities</h1><p class="sub">Tasks, calls and follow-ups.</p></div>
    ${isPrequal ? '' : `<div class="card"><h2>Add activity</h2>
      <div class="form-grid">
        <div>${fieldRow('Title', '<input id="act-title" placeholder="Call Kate about the discovery call">')}</div>
        <div>${fieldRow('Type', `<select id="act-type"><option value="task">Task</option><option value="call">Call</option><option value="follow-up">Follow-up</option></select>`)}</div>
        <div>${fieldRow('Lead', `<select id="act-lead"><option value="">—</option>${leads.map((l) => `<option value="${l.id}">${esc(l.fullName || l.whatsappNumber)}</option>`).join('')}</select>`)}</div>
        <div>${fieldRow('Due date', '<input id="act-due" type="date">')}</div>
        <div class="full">${fieldRow('Notes', '<input id="act-notes">')}</div>
      </div>
      <button id="act-add" class="btn-primary" style="width:auto;">Add activity</button>
    </div>`}
    <div class="card"><h2>Open (${open.length})</h2>${open.map(item).join('') || '<p class="muted">Nothing open.</p>'}</div>
    <div class="card"><h2>Done (${done.length})</h2>${done.map(item).join('') || '<p class="muted">Nothing done yet.</p>'}</div>`;
  if (isPrequal) return;
  $('#act-add').addEventListener('click', async () => {
    const title = $('#act-title').value.trim();
    if (!title) { toast('Title is required.'); return; }
    try {
      await api('/api/activities', 'POST', { title, type: $('#act-type').value, lead_id: $('#act-lead').value || null, due_date: $('#act-due').value, notes: $('#act-notes').value });
      toast('Activity added.'); renderActivities(view);
    } catch (e) { toast(e.message); }
  });
  view.querySelectorAll('[data-act]').forEach((cb) => cb.addEventListener('change', async () => {
    try { await api(`/api/activities/${cb.dataset.act}/done`, 'PATCH', { done: cb.checked }); renderActivities(view); } catch (e) { toast(e.message); }
  }));
  view.querySelectorAll('[data-del-act]').forEach((b) => b.addEventListener('click', async () => {
    try { await api(`/api/activities/${b.dataset.delAct}`, 'DELETE'); renderActivities(view); } catch (e) { toast(e.message); }
  }));
}

// --- Calendar --------------------------------------------------------
// Month navigation state (YYYY-MM). Google events are Admin/Manager
// only; the endpoint answers configured:false until the Calendar OAuth
// step is done, so the UI says so plainly instead of failing.
let calendarMonth = istMonthKey();
// The Google events shown in the current month grid, stashed by
// monthGridHtml so a chip click can open the event detail popup.
let currentGoogleEvents = [];

// --- Meeting scheduler (IST) ----------------------------------------
// All meet times are Asia/Kolkata. The pickers show IST; the event is
// created with the +05:30 offset (and timeZone Asia/Kolkata on the
// server), so it lands at the right time in Google Calendar.
function istParts(d) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const get = (t) => p.find((x) => x.type === t).value;
  let hour = get('hour');
  if (hour === '24') hour = '00'; // some engines report midnight as 24
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${hour}:${get('minute')}` };
}
function nextHourIst() {
  const p = istParts(new Date(Date.now() + 60 * 60 * 1000));
  return { date: p.date, time: p.time.slice(0, 2) + ':00' };
}
function istRfc3339(date, time) { return `${date}T${time}:00+05:30`; }
function addMinutesRfc3339(rfc, mins) { return new Date(new Date(rfc).getTime() + mins * 60000).toISOString(); }

// Shared "Schedule a meet" form — used in the lead modal (fixed lead)
// and the Calendar view (lead picker). Date + time pickers, duration
// (default 30 min). Submits to POST /api/calendar/google/events,
// which creates the Google Meet, mirrors an activity on the lead and
// sets the lead's next follow-up.
function meetFormHtml({ leadOptionsHtml, leadLabel, titleDefault, targetName }) {
  const d = nextHourIst();
  return `<div class="form-grid">
    <div>${fieldRow('Title', `<input id="ms-title" value="${esc(titleDefault || 'Discovery call')}">`)}</div>
    ${leadOptionsHtml
      ? `<div>${fieldRow('Lead', `<select id="ms-lead">${leadOptionsHtml}</select>`)}</div>`
      : `<div>${fieldRow('Lead', `<input value="${esc(leadLabel || '')}" disabled>`)}</div>`}
    <div>${fieldRow('Date', `<input id="ms-date" type="date" value="${d.date}">`)}</div>
    <div>${fieldRow('Time (IST)', `<input id="ms-time" type="time" value="${d.time}">`)}</div>
    <div>${fieldRow('Duration', `<select id="ms-duration"><option value="15">15 min</option><option value="30" selected>30 min</option><option value="45">45 min</option><option value="60">60 min</option></select>`)}</div>
    <div class="full">${fieldRow('Attendees (emails, comma-separated)', '<input id="ms-att" placeholder="client@company.com">')}</div>
  </div>
  <p class="muted">Creates on: <strong id="ms-target-name">${esc(targetName || 'your connected calendar')}</strong></p>
  <div id="ms-conflict" class="ms-conflict" hidden></div>
  <button id="ms-save" class="btn-primary" style="width:auto;">Schedule meet</button>
  <div id="ms-result"></div>`;
}

// Cached target-calendar + month-events for the lead-modal meet
// form (the Calendar view passes its own already-loaded data
// instead). A failed fetch degrades to an empty ctx — the form
// still renders with the fallback "your connected calendar" text
// and no inline check, and the server enforces the gap on submit.
let meetCtxCache = null;
async function ensureMeetCalendarCtx() {
  if (meetCtxCache) return meetCtxCache;
  const ctx = { targetCalendarId: null, targetCalendarName: null, eventsByMonth: new Map() };
  try {
    const month = istMonthKey();
    const g = await api(`/api/calendar/google?month=${month}`, 'GET');
    if (g.targetCalendar) { ctx.targetCalendarId = g.targetCalendar.id; ctx.targetCalendarName = g.targetCalendar.summary; }
    ctx.eventsByMonth.set(month, g.events || []);
  } catch {}
  meetCtxCache = ctx;
  return ctx;
}

async function bindMeetForm(box, { leadId, onScheduled, calendarCtx } = {}) {
  // Batch 17: inline conflict warning. calendarCtx carries the meet
  // target + the month's events (the Calendar view passes its
  // already-loaded ones; the lead modal passes a lazily-loaded ctx).
  // The check runs on every date/time/duration change and once on
  // open, against the target calendar only — the server re-checks
  // authoritatively on submit, so a stale client list can never
  // create a clash, only a late warning.
  const ctx = calendarCtx || { targetCalendarId: null, targetCalendarName: null, eventsByMonth: new Map() };
  if (!(ctx.eventsByMonth instanceof Map)) ctx.eventsByMonth = new Map(Object.entries(ctx.eventsByMonth || {}));
  let checkToken = 0;
  const updateTargetName = () => {
    const n = box.querySelector('#ms-target-name');
    if (n && ctx.targetCalendarName) n.textContent = ctx.targetCalendarName;
  };
  const checkSlot = async () => {
    const my = ++checkToken;
    const conflictEl = box.querySelector('#ms-conflict');
    const saveBtn = box.querySelector('#ms-save');
    const dateEl = box.querySelector('#ms-date');
    const timeEl = box.querySelector('#ms-time');
    const durEl = box.querySelector('#ms-duration');
    if (!conflictEl || !dateEl || !timeEl || !durEl) return;
    const slot = meetSlotTimes(dateEl.value, timeEl.value, Number(durEl.value) || 30);
    if (!slot) {
      conflictEl.hidden = true; conflictEl.textContent = '';
      if (saveBtn) saveBtn.disabled = false;
      return;
    }
    const month = (dateEl.value || '').slice(0, 7);
    let evs = ctx.eventsByMonth.get(month);
    if (!evs) {
      try {
        const g = await api(`/api/calendar/google?month=${month}`, 'GET');
        evs = g.events || [];
        if (g.targetCalendar && !ctx.targetCalendarId) {
          ctx.targetCalendarId = g.targetCalendar.id;
          ctx.targetCalendarName = g.targetCalendar.summary;
          updateTargetName();
        }
        ctx.eventsByMonth.set(month, evs);
      } catch { evs = []; }
    }
    if (my !== checkToken) return; // a newer keystroke already superseded this check
    const targetEvs = (evs || []).filter((e) => !ctx.targetCalendarId || !e.calendarId || e.calendarId === ctx.targetCalendarId);
    const clash = findMeetConflict(targetEvs, slot.startMs, slot.endMs);
    if (clash) {
      const when = `${istTime(clash.start)}${clash.end ? ' – ' + istTime(clash.end) : ''}`;
      conflictEl.textContent = `Clashes with "${clash.summary || '(No title)'}" (${when}, ${calendarNameOf(clash)}) — meets need a 30-minute gap. Pick another time.`;
      conflictEl.hidden = false;
      if (saveBtn) saveBtn.disabled = true;
    } else {
      conflictEl.hidden = true; conflictEl.textContent = '';
      if (saveBtn) saveBtn.disabled = false;
    }
  };
  updateTargetName();
  ['#ms-date', '#ms-time', '#ms-duration'].forEach((sel) => {
    const el = box.querySelector(sel);
    if (el) {
      el.addEventListener('input', () => { checkSlot(); });
      el.addEventListener('change', () => { checkSlot(); });
    }
  });
  checkSlot();
  box.querySelector('#ms-save').addEventListener('click', async () => {
    const title = box.querySelector('#ms-title').value.trim();
    const date = box.querySelector('#ms-date').value;
    const time = box.querySelector('#ms-time').value;
    const dur = Number(box.querySelector('#ms-duration').value) || 30;
    const selLead = box.querySelector('#ms-lead');
    const finalLeadId = selLead ? (selLead.value ? Number(selLead.value) : null) : (leadId || null);
    // Closers / pre-qualifiers must pick a lead — the server rejects
    // a lead-less meet from them anyway (it would be invisible to
    // them under the calendar scoping rule).
    const role = viewer() && viewer().role;
    if ((role === 'Closer' || role === 'Pre-qualifier') && !finalLeadId) { toast('Choose a lead for the meet.'); return; }
    if (!title || !date || !time) { toast('Title, date and time are required.'); return; }
    const start = istRfc3339(date, time);
    const end = addMinutesRfc3339(start, dur);
    // One malformed email used to kill the whole meet creation
    // (Google rejects the insert with a 400). Drop invalid ones
    // instead and say so — the meet still gets scheduled.
    const rawAtt = box.querySelector('#ms-att').value.split(',').map((s) => s.trim()).filter(Boolean);
    const attendees = rawAtt.filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));
    if (attendees.length < rawAtt.length) toast('Skipped an invalid email address.');
    try {
      const res = await api('/api/calendar/google/events', 'POST', {
        summary: title, description: '',
        start, end,
        attendees,
        leadId: finalLeadId,
      });
      const link = res.event && res.event.hangoutLink
        ? ` <a href="${esc(res.event.hangoutLink)}" target="_blank" rel="noopener">Join Meet</a>` : '';
      const calBit = res.event && res.event.calendarName ? ` on ${esc(res.event.calendarName)}` : '';
      box.querySelector('#ms-result').innerHTML = `<p><strong>Meet scheduled${calBit}.</strong>${link}</p>`;
      toast('Meet scheduled.');
      if (onScheduled) onScheduled(res);
    } catch (e) { toast(e.message); }
  });
}

// Google event list (Calendar view). The server already scoped the
// events to the viewer — the frontend just renders them, with the
// Meet join link when Google returned one.
// --- Month-grid calendar -------------------------------------------
// The Calendar view is a real month grid (like Google Calendar), not
// a list: 7 columns (Sun–Sat), one cell per day, with Google events
// and ERP follow-ups/activities shown as chips on their day. Clicking
// a Google chip opens its detail (Meet / Open in Google Calendar);
// clicking a follow-up chip opens the lead.
// Month key in IST (YYYY-MM). toISOString() is UTC — between
// 00:00 and 05:29 IST on the 1st it would land on the previous month.
function istMonthKey() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);
}

function istDateKey(iso) {
  if (!iso) return '';
  if (!iso.includes('T')) return iso.slice(0, 10); // all-day date
  try {
    return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  } catch { return iso.slice(0, 10); }
}
function istTime(iso) {
  if (!iso || !iso.includes('T')) return '';
  try {
    return new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();
  } catch { return iso.slice(11, 16); }
}
function monthGridHtml({ year, month, googleEvents, days }) {
  // Collect chips per YYYY-MM-DD.
  const byDay = new Map();
  const add = (dateKey, chip) => {
    if (!byDay.has(dateKey)) byDay.set(dateKey, []);
    byDay.get(dateKey).push(chip);
  };
  // The month's Google events, stashed so a chip click can open the
  // detail popup (title, time, description, attendees, Meet link).
  // The Worker already returns description + attendees; the old chip
  // threw them away and linked straight to Meet, so the calendar
  // showed nothing but a Meet link.
  currentGoogleEvents = [];
  (googleEvents || []).forEach((e) => {
    const key = istDateKey(e.start);
    if (!key.startsWith(`${year}-${String(month).padStart(2, '0')}`)) return;
    const time = istTime(e.start);
    const label = `${time ? time + ' ' : ''}${e.summary || '(No title)'}`;
    const calName = calendarNameOf(e);
    currentGoogleEvents.push(e);
    add(key, { kind: 'google', label, idx: currentGoogleEvents.length - 1, title: `${e.summary || ''} · ${calName}`, calName });
  });
  Object.keys(days || {}).forEach((d) => {
    (days[d] || []).forEach((ev) => {
      if (ev.lead) add(d, { kind: 'followup', label: `Follow-up — ${ev.lead.fullName || ev.lead.whatsappNumber}`, leadId: ev.lead.id, title: ev.lead.aiStatus || '' });
      else add(d, { kind: 'activity', label: `${ev.type} — ${ev.activity.title}`, title: ev.activity.due_date ? ev.activity.due_date.slice(0, 10) : '' });
    });
  });
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0 = Sun
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const todayKey = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const cells = [];
  for (let i = 0; i < firstWeekday; i++) cells.push('<div class="cal-cell cal-blank"></div>');
  for (let d = 1; d <= daysInMonth; d++) {
    const key = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const chips = byDay.get(key) || [];
    const isToday = key === todayKey;
    const extra = chips.length - 3;
    cells.push(`<div class="cal-cell${isToday ? ' cal-today-cell' : ''}"><div class="cal-daynum">${d}</div>${chips.map((c, idx) => {
      const hidden = idx >= 3 ? ' cal-chip-hidden' : '';
      if (c.kind === 'followup') return `<button class="cal-chip cal-chip-followup${hidden}" data-lead="${c.leadId}" title="${esc(c.title || c.label)}">${esc(c.label)}</button>`;
      if (c.kind === 'activity') return `<span class="cal-chip cal-chip-activity${hidden}" title="${esc(c.title || c.label)}">${esc(c.label)}</span>`;
      return `<button class="cal-chip cal-chip-google${hidden}" data-gevent="${c.idx}" title="${esc(c.title)}"><span class="cal-chip-main">${esc(c.label)}</span><span class="cal-chip-cal">${esc(c.calName || 'Calendar')}</span></button>`;
    }).join('')}${extra > 0 ? `<button class="cal-more" data-day="${key}">+${extra} more</button>` : ''}</div>`);
  }
  while (cells.length % 7 !== 0) cells.push('<div class="cal-cell cal-blank"></div>');
  const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return `<div class="cal-grid"><div class="cal-weekdays">${weekdayNames.map((w) => `<div class="cal-weekday">${w}</div>`).join('')}</div><div class="cal-days">${cells.join('')}</div></div>`;
}

// Booking fields Cal.com appends to the end of an event description,
// one per line — pulled out of the prose and rendered as a details
// table instead of a wall of text.
const EVENT_DETAIL_FIELDS = [
  { re: /^Average Order Value \(ticket size\):\s*(.+)$/i, label: 'Average Order Value' },
  { re: /^Last Quarter Revenue:\s*(.+)$/i, label: 'Last Quarter Revenue' },
  { re: /^Your Business Description:\s*(.+)$/i, label: 'Business Description' },
  { re: /^Website:\s*(.+)$/i, label: 'Website' },
  { re: /^WhatsApp Number:\s*(.+)$/i, label: 'WhatsApp Number' },
  { re: /^Need to reschedule or cancel\?\s*(.+)$/i, label: 'Reschedule / cancel' },
];

// Linkify bare URLs in already-escaped text. hrefs keep the &amp;
// form browsers decode, so a URL with query params still works.
function linkifyEscaped(text) {
  return text
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')
    .replace(/(^|[\s(>])(www\.[^\s<]+)/g, '$1<a href="https://$2" target="_blank" rel="noopener">$2</a>');
}

// Structured event description (pure — tested in test-calendar-grid.mjs).
// Cal.com event descriptions arrive as one block: a "What / Invitee
// timezone / Who / Where" header, then the pitch (with "* item" bullets),
// then labeled booking fields. A plain <p> collapsed all of that into
// a wall of text, so this renders it properly: header dropped (the
// modal already shows title, time, Meet link and attendees), pitch as
// paragraphs + a bullet list, booking fields as a details table.
function formatEventDescription(desc) {
  const raw = (desc || '').trim();
  if (!raw) return '<p class="muted">No description.</p>';
  let lines = raw.split(/\r?\n/).map((l) => l.trim());
  // Find the "Description" line that starts the real body (Cal.com
  // header). "Your Business Description:" is a booking field, not it.
  const descIdx = lines.findIndex((l) => /^Description\s*:?\s*(.*)$/i.test(l));
  let body;
  if (descIdx >= 0) {
    const rest = lines[descIdx].replace(/^Description\s*:?\s*/i, '');
    body = (rest ? [rest] : []).concat(lines.slice(descIdx + 1));
  } else {
    // No header: drop any leading What/Who/Where/Invitee lines anyway.
    body = lines.filter((l) => !/^(What|Invitee timezone|Who|Where)\s*:/i.test(l));
  }
  // A collapsed bullet run ("We'll analyze your: * A * B * C") expands
  // back into a lead-in line plus one bullet per item.
  const expanded = [];
  body.forEach((l) => {
    const m = l.match(/^(.*:)\s*\*\s*(.+)$/);
    if (m && m[2].includes(' * ')) {
      expanded.push(m[1].trim());
      m[2].split(/\s*\*\s*/).filter(Boolean).forEach((b) => expanded.push(`* ${b.trim()}`));
    } else expanded.push(l);
  });
  body = expanded;
  // Pull the labeled booking fields out of the prose.
  const details = [];
  body = body.filter((l) => {
    for (const f of EVENT_DETAIL_FIELDS) {
      const m = l.match(f.re);
      if (m) { details.push({ label: f.label, value: m[1].trim() }); return false; }
    }
    return true;
  });
  // Prose: paragraphs separated by blank lines, "* item" runs as <ul>.
  const blocks = [];
  let para = [];
  let list = [];
  const flushPara = () => { if (para.length) { blocks.push(`<p>${linkifyEscaped(esc(para.join(' ')))}</p>`); para = []; } };
  const flushList = () => { if (list.length) { blocks.push(`<ul>${list.map((i) => `<li>${linkifyEscaped(esc(i))}</li>`).join('')}</ul>`); list = []; } };
  body.forEach((l) => {
    if (!l) { flushPara(); flushList(); return; }
    const bullet = l.match(/^[*•-]\s+(.+)$/);
    if (bullet) { flushPara(); list.push(bullet[1].trim()); }
    else { flushList(); para.push(l); }
  });
  flushPara(); flushList();
  const detailsHtml = details.length ? `<div class="event-details">${details.map((d) => {
    const isUrl = /^(https?:\/\/|www\.)/i.test(d.value);
    const shown = d.label === 'Reschedule / cancel' && isUrl
      ? `<a href="${esc(d.value.startsWith('www.') ? 'https://' + d.value : d.value)}" target="_blank" rel="noopener">Open link</a>`
      : isUrl
        ? linkifyEscaped(esc(d.value))
        : esc(d.value);
    return `<div class="event-detail"><span>${esc(d.label)}</span><strong>${shown}</strong></div>`;
  }).join('')}</div>` : '';
  return blocks.join('') + detailsHtml;
}

// Event detail popup body (pure — tested in test-calendar-grid.mjs).
// Shows everything Google knows about the event: when, what it's
// about, who's invited, and the Meet / Calendar links. Descriptions
// are escaped as plain text — Google descriptions can carry HTML.
function googleEventDetailHtml(ev) {
  const when = `${fmtDate(ev.start)}${ev.end ? ' – ' + fmtDate(ev.end) : ''}`;
  // Google adds a @group.calendar.google.com pseudo-attendee for the
  // calendar itself — not a person, so it never shows.
  const attendees = [...new Set((ev.attendees || []).filter((a) => a && !String(a).toLowerCase().endsWith('@group.calendar.google.com')))];
  return `<p class="muted">${esc(when)}</p>
    <p class="muted">Calendar: ${esc(calendarNameOf(ev))}</p>
    <div class="event-desc">${formatEventDescription(ev.description)}</div>
    ${attendees.length ? `<h3 class="event-h">Attendees</h3><p>${attendees.map((a) => esc(a)).join('<br>')}</p>` : ''}
    <div class="modal-actions">
      ${ev.hangoutLink ? `<a class="btn-primary" href="${esc(ev.hangoutLink)}" target="_blank" rel="noopener">Join Meet</a>` : ''}
      ${ev.htmlLink ? `<a class="btn-secondary" href="${esc(ev.htmlLink)}" target="_blank" rel="noopener">Open in Google Calendar</a>` : ''}
    </div>`;
}

function openGoogleEvent(ev) {
  if (!ev) return;
  document.getElementById('event-modal-title').textContent = ev.summary || '(No title)';
  document.getElementById('event-modal-body').innerHTML = googleEventDetailHtml(ev);
  document.getElementById('event-modal').hidden = false;
}

function googleEventListHtml(events) {
  if (!events || !events.length) return '<p class="muted">No Google events this month.</p>';
  return events.map((e) => `<div class="list-item"><strong>${esc(e.summary)}</strong> · ${fmtDate(e.start)}${e.end ? ' – ' + fmtDate(e.end) : ''}${e.hangoutLink ? ` · <a href="${esc(e.hangoutLink)}" target="_blank" rel="noopener">Join Meet</a>` : ''}${e.htmlLink ? ` · <a href="${esc(e.htmlLink)}" target="_blank" rel="noopener">Open in Google Calendar</a>` : ''}</div>`).join('');
}

async function renderCalendar(view) {
  const data = await api(`/api/calendar?month=${calendarMonth}`, 'GET');
  const role = viewer() && viewer().role;
  const isScoped = role === 'Closer' || role === 'Pre-qualifier';
  // The Google Calendar block is for everyone now: each person sees
  // their own connected calendar (or the team's), scoped server-side
  // to their assignment. Status first: it tells the UI whose calendar
  // is in play and whether to offer the connect button instead of a
  // dead end.
  let gcalHtml = '';
  let googleEvents = [];
  let calendarTarget = null;
  let gcalState = 'not-connected';
  let gcalEmail = '';
  let gcalError = '';
  try {
    const st = await api('/api/auth/google/status', 'GET');
    if (st.personal && st.personal.connected) {
      const g = await api(`/api/calendar/google?month=${calendarMonth}`, 'GET');
      googleEvents = g.events || [];
      calendarTarget = g.targetCalendar || null;
      gcalState = 'connected-personal';
      gcalEmail = st.personal.googleEmail || 'your account';
    } else if (st.shared && st.shared.configured) {
      const g = await api(`/api/calendar/google?month=${calendarMonth}`, 'GET');
      googleEvents = g.events || [];
      calendarTarget = g.targetCalendar || null;
      gcalState = 'connected-shared';
    } else {
      gcalState = 'not-connected';
    }
  } catch (e) {
    gcalState = 'error';
    gcalError = e.message;
  }
  // Batch 17: calendar picker — Performance Marketing by default,
  // Primary, or All calendars. The choice persists per viewer in
  // localStorage and the header always states which calendar is
  // being shown, so a merged view can never be mistaken for one
  // calendar again.
  const availableCals = calendarsFromEvents(googleEvents);
  let storedFilter = null;
  try { storedFilter = localStorage.getItem(CAL_FILTER_KEY); } catch {}
  const calFilter = resolveCalendarFilter(storedFilter, availableCals.map((c) => c.id), calendarTarget ? calendarTarget.id : null);
  const shownEvents = filterCalendarEvents(googleEvents, calFilter);
  const shownCalName = calFilter === 'all' ? 'All calendars' : (availableCals.find((c) => c.id === calFilter) || {}).name || 'Calendar';
  const showingLine = `Showing: <strong>${esc(shownCalName)}</strong> (${shownEvents.length} event${shownEvents.length === 1 ? '' : 's'})`;
  if (gcalState === 'connected-personal') {
    gcalHtml = `<div class="card"><h2>Google Calendar — connected as ${esc(gcalEmail)}</h2>
      <p class="muted">${showingLine}${isScoped ? ' · showing only your leads’ events' : ''}.</p>
      ${calendarFilterHtml(availableCals, calFilter)}</div>`;
  } else if (gcalState === 'connected-shared') {
    gcalHtml = `<div class="card"><h2>Google Calendar (${shownEvents.length} event${shownEvents.length === 1 ? '' : 's'})</h2>
      <p class="muted">${showingLine} — events from the team's calendar${isScoped ? ' · showing only your leads’ events' : ''}. Connect your own calendar to schedule meets from it instead.</p>
      ${calendarFilterHtml(availableCals, calFilter)}
      <button id="cal-connect" class="btn-primary" style="width:auto;">Connect my calendar</button></div>`;
  } else if (gcalState === 'not-connected') {
    gcalHtml = `<div class="card"><h2>Google Calendar — not connected</h2><p class="muted">Connect a Google Calendar to see its events here and schedule meets from the ERP.</p><button id="cal-connect" class="btn-primary" style="width:auto;">Connect Google Calendar</button></div>`;
  } else {
    gcalHtml = `<div class="card"><h2>Google Calendar</h2><p class="error">${esc(gcalError)}</p></div>`;
  }
  const days = Object.keys(data.days).sort();
  const [y, m] = calendarMonth.split('-').map(Number);
  const prev = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
  const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  const monthLabel = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const todayKey = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const hasAnything = shownEvents.length > 0 || days.length > 0;
  view.innerHTML = `<div class="page-head"><h1>Calendar — ${esc(monthLabel)}</h1><p class="sub">Follow-ups and activities by due date.</p></div>
    <div class="view-tabs">
      <button class="view-tab" id="cal-prev">← Previous month</button>
      <button class="view-tab" id="cal-today">This month</button>
      <button class="view-tab" id="cal-next">Next month →</button>
      ${'<button class="view-tab" id="cal-gcreate">+ Schedule meet</button>'}
    </div>
    <div id="cal-gcreate-form"></div>
    ${gcalHtml}
    <div class="card"><h2>${esc(monthLabel)}</h2>
      ${hasAnything ? monthGridHtml({ year: y, month: m, googleEvents: shownEvents, days: data.days }) : '<p class="muted">Nothing scheduled this month.</p>'}
    </div>
    <div class="card" data-day-agenda><h2>Today — agenda</h2>${dayAgendaHtml(shownEvents, todayKey)}</div>`;
  view.querySelector('#cal-prev').addEventListener('click', () => { calendarMonth = prev; renderCalendar(view); });
  view.querySelector('#cal-next').addEventListener('click', () => { calendarMonth = next; renderCalendar(view); });
  view.querySelector('#cal-today').addEventListener('click', () => { calendarMonth = istMonthKey(); renderCalendar(view); });
  const gcBtn = view.querySelector('#cal-gcreate');
  if (gcBtn) gcBtn.addEventListener('click', () => openGoogleEventForm(view, { target: calendarTarget, events: googleEvents, month: calendarMonth }));
  // Batch 17: the calendar picker persists the choice and re-renders
  // the view filtered to that calendar.
  const calFilterEl = view.querySelector('[data-cal-filter]');
  if (calFilterEl) calFilterEl.addEventListener('change', () => {
    try { localStorage.setItem(CAL_FILTER_KEY, calFilterEl.value); } catch {}
    renderCalendar(view);
  });
  // "+N more" on a crowded day expands that day's cell to show every chip.
  view.querySelectorAll('.cal-more').forEach((btn) => btn.addEventListener('click', () => {
    const cell = btn.closest('.cal-cell');
    if (!cell) return;
    cell.classList.add('cal-expanded');
    btn.remove();
  }));
  // Connect button (only rendered when the calendar is not connected).
  // Fetch the Google consent URL with the Bearer <redacted> (api() sends it),
  // then navigate to it. A plain navigation to the connect endpoint
  // cannot send the Bearer <redacted> and the lv_session cookie is not
  // reliably set cross-origin, so it failed with "login required"
  // even while logged in.
  const connBtn = view.querySelector('#cal-connect');
  if (connBtn) connBtn.addEventListener('click', async () => {
    try {
      const data = await api('/api/auth/google/connect?json=1');
      if (data.authUrl) location.href = data.authUrl;
      else toast('Could not start the Google sign-in. Try again.');
    } catch (e) { toast(e.message || 'Could not start the Google sign-in. Try again.'); }
  });
  view.querySelectorAll('[data-lead]').forEach((el) => el.addEventListener('click', () => openLead(Number(el.dataset.lead))));
  // Google event chips open the detail popup (title, time,
  // description, attendees, Meet link) instead of jumping to Meet.
  view.querySelectorAll('[data-gevent]').forEach((el) => el.addEventListener('click', () => openGoogleEvent(currentGoogleEvents[Number(el.dataset.gevent)])));
}

// Schedule a meet from the Calendar view. The lead picker lists only
// the leads in the viewer's scope (loadLeads applies the same
// isolation as everywhere else); the meet is created with a Google
// Meet link and mirrored as an activity on the lead. The form shows
// which calendar the meet goes on and warns inline about clashes,
// using the month's already-loaded events (no extra fetch).
async function openGoogleEventForm(view, calCtx) {
  const leads = await loadLeads(true);
  const box = view.querySelector('#cal-gcreate-form');
  const leadOptions = `<option value="">—</option>${leads.map((l) => `<option value="${l.id}">${esc(l.fullName || l.whatsappNumber)}</option>`).join('')}`;
  const target = (calCtx && calCtx.target) || null;
  const ctx = {
    targetCalendarId: target ? target.id : null,
    targetCalendarName: target ? target.summary : null,
    eventsByMonth: new Map(calCtx && calCtx.month ? [[calCtx.month, (calCtx.events || [])]] : []),
  };
  box.innerHTML = `<div class="card"><h2>Schedule a meet</h2>
    <p class="muted">Creates the event on your connected calendar (or the team's calendar) with a Google Meet link, and mirrors it as an activity on the lead.</p>
    ${meetFormHtml({ leadOptionsHtml: leadOptions, titleDefault: 'Discovery call', targetName: ctx.targetCalendarName })}</div>`;
  bindMeetForm(box, { onScheduled: () => renderCalendar(view), calendarCtx: ctx });
}

// --- Reports ---------------------------------------------------------
async function renderReports(view) {
  const r = await api('/api/reports', 'GET');
  const section = (title, items) => `<div class="card"><h2>${title}</h2>${items.map((i) => `<div class="list-item">${esc(i.label)} — <strong>${i.count}</strong></div>`).join('') || '<p class="muted">No data.</p>'}</div>`;
  view.innerHTML = `<div class="page-head"><h1>Reports</h1><p class="sub">Campaign window: 26 Nov 2026 onwards.</p></div>
    <div class="grid-2">
      ${section('By source', r.bySource)}
      ${section('By need', r.byNeed)}
      ${section('By AI status', r.byAiStatus)}
      ${section('By lead status', r.byStatus)}
      ${section('By brief flag', r.byBriefFlag)}
      ${section('By deal stage', r.byDealStage)}
    </div>`;
}

// --- Team ------------------------------------------------------------
// Role management is Superadmin-only (server-enforced): only a
// Superadmin sees the role controls — the Role field on the add form
// and the per-member role dropdown. An Admin sees the same member list
// and keeps Activate/Deactivate + Remove, but never on a Superadmin
// row, and a member they add joins as Closer (no role is sent; the
// server defaults to Closer). The owner (Monish) is Superadmin by
// email, not a roster row, so no Team action can ever demote or
// remove him.
async function renderTeam(view) {
  const data = await api('/api/team', 'GET');
  const superadmin = isSuperadmin();
  view.innerHTML = `<div class="page-head"><h1>Team</h1><p class="sub">Only Admin and Superadmin see this. Closers log in with their email + code and see only their own assigned leads; pre-qualifiers see only the unassigned queue and can only mark leads Qualified / Not qualified. <strong>Only a Superadmin can assign or change roles</strong> — promote someone to Admin, demote an Admin, assign Manager / Closer / Pre-qualifier, or create and remove Superadmins. An Admin adds members as Closer and cannot touch Superadmins.</p></div>
    <div class="card"><h2>Add team member</h2>
      <div class="form-grid">
        <div>${fieldRow('Name', '<input id="tm-name">')}</div>
        <div>${fieldRow('Email', '<input id="tm-email" type="email">')}</div>
        ${superadmin ? `<div>${fieldRow('Role', `<select id="tm-role">${selectOptions(ROLES, 'Closer')}</select>`)}</div>` : ''}
        <div>${fieldRow('Department', `<select id="tm-dept">${selectOptions(DEPARTMENTS, 'Closing')}</select>`)}</div>
      </div>
      ${superadmin ? '' : '<p class="muted">New members join as Closer — only a Superadmin can assign a different role.</p>'}
      <button id="tm-add" class="btn-primary" style="width:auto;">Add member</button>
    </div>
    <div class="card"><h2>Members (${data.members.length})</h2>
      ${data.members.map((m) => `<div class="list-item">
        <strong>${esc(m.name)}</strong> · ${esc(m.email)} · ${superadmin ? `<select data-role-member="${m.id}" title="Change role (Superadmin only)">${selectOptions(ROLES, m.role)}</select>` : esc(m.role)} · ${esc(m.department || '—')} · ${m.active ? 'Active' : 'Inactive'}
        ${m.role === 'Superadmin' && !superadmin ? '<span class="muted"> · Superadmin — only a Superadmin can change or remove this member.</span>' : ''}
        <span style="float:right">
          ${(m.role === 'Superadmin' && !superadmin) ? '' : `<button class="btn-link" data-toggle-member="${m.id}">${m.active ? 'Deactivate' : 'Activate'}</button>
          <button class="btn-link" data-del-member="${m.id}" style="color:var(--red);">Remove</button>`}
        </span>
      </div>`).join('') || '<p class="muted">No team members yet. Add your first closer above.</p>'}
    </div>`;
  $('#tm-add').addEventListener('click', async () => {
    const name = $('#tm-name').value.trim();
    const email = $('#tm-email').value.trim();
    if (!name || !email) { toast('Name and email are required.'); return; }
    try {
      // Role is sent ONLY by a Superadmin. An Admin's member is
      // created without a role and joins as Closer (server default);
      // sending a role as Admin would be rejected by the server.
      const body = { name, email, department: $('#tm-dept').value };
      if (superadmin) body.role = $('#tm-role').value;
      await api('/api/team', 'POST', body);
      toast('Member added. They can now log in with their email + code.');
      renderTeam(view);
    } catch (e) { toast(e.message); }
  });
  // Per-member role changes — Superadmin only. The server rejects the
  // same call from any other role, so this control is never shown to
  // them in the first place.
  view.querySelectorAll('[data-role-member]').forEach((sel) => sel.addEventListener('change', async () => {
    const m = data.members.find((x) => x.id === Number(sel.dataset.roleMember));
    try {
      await api(`/api/team/${m.id}`, 'PATCH', { role: sel.value });
      toast(`Role of ${m.name} changed to ${sel.value}.`);
      renderTeam(view);
    } catch (e) { toast(e.message); renderTeam(view); }
  }));
  view.querySelectorAll('[data-toggle-member]').forEach((b) => b.addEventListener('click', async () => {
    const m = data.members.find((x) => x.id === Number(b.dataset.toggleMember));
    try { await api(`/api/team/${m.id}`, 'PATCH', { active: !m.active }); renderTeam(view); } catch (e) { toast(e.message); }
  }));
  view.querySelectorAll('[data-del-member]').forEach((b) => b.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Remove team member', message: 'Remove this team member? Their assigned leads stay in LeadsVault.', okLabel: 'Remove' });
    if (!ok) return;
    try { await api(`/api/team/${b.dataset.delMember}`, 'DELETE'); renderTeam(view); } catch (e) { toast(e.message); }
  }));
}

// --- Settings --------------------------------------------------------
async function renderSettings(view) {
  // Batch 17: the pending-edits fetch must never break Settings —
  // a failure is caught to null and the card renders the failed
  // state, never the all-clear text (the count above still shows).
  const [sync, dq, pe] = await Promise.all([api('/api/sync-status', 'GET'), api('/api/data-quality', 'GET'), api('/api/pending-edits', 'GET').catch(() => null)]);
  // Batch 17: a sync from Settings must refresh the topbar highlight
  // at once — renderSettings re-fetches the status after every sync,
  // so this line also covers the post-sync re-check.
  refreshSyncStale(sync.lastSyncAt);
  view.innerHTML = `<div class="page-head"><h1>Settings</h1><p class="sub">Sync status and data quality.</p></div>
    <div class="card"><h2>Sheet sync</h2>
      <p>Spreadsheet: <strong>${esc(sync.spreadsheetId || 'not configured')}</strong></p>
      <p>Last sync: <strong>${sync.lastSyncAt ? fmtDate(sync.lastSyncAt) : 'never'}</strong></p>
      <p class="muted">${esc(sync.note || '')}</p>
      <p>Pending push: <strong>${sync.pendingPush}</strong> · Rows synced: <strong>${sync.rowsSynced}</strong> · Total leads: <strong>${sync.totalLeads}</strong></p>
      <div class="modal-actions">
        <button id="set-sync" class="btn-primary" style="width:auto;">Sync now</button>
        <button id="set-push" class="btn-secondary">Push pending edits to sheet</button>
        <button id="set-briefs" class="btn-secondary">Regenerate all briefs</button>
      </div>
    </div>
    <div class="card"><h2>Pending edits</h2>${pendingEditsHtml(pe && pe.edits, pe === null ? 'failed' : 'loaded')}</div>
    <div class="card"><h2>Data quality</h2>
      <p>Duplicate numbers: <strong>${dq.duplicateGroups.length}</strong>${dq.duplicateGroups.length ? ' — ' + dq.duplicateGroups.map((g) => `${esc(g.number)} ×${g.count}`).join(', ') : ''}</p>
      <p>Missing business: <strong>${dq.missingBusiness}</strong> · Missing need: <strong>${dq.missingNeed}</strong> · Missing first contact: <strong>${dq.missingFirstContact}</strong></p>
      <p>Open without owner: <strong>${dq.openWithoutOwner}</strong> · Briefs pending: <strong>${dq.briefsPending}</strong></p>
    </div>
    <div class="card"><h2>About</h2><p class="muted">LeadsVault — WhatsApp + form leads, 26 Nov 2026 onwards. The Google Sheet is canonical for lead data.</p></div>`;
  $('#set-sync').addEventListener('click', async () => {
    try { const d = await api('/api/sync', 'POST', {}); toast(`Sync done: ${d.inserted} new, ${d.updated} updated.${syncPushSuffix(d)}`); renderSettings(view); } catch (e) { toast(e.message); }
  });
  $('#set-push').addEventListener('click', async () => {
    try { const d = await api('/api/push', 'POST', {}); toast(`Pushed ${d.pushed}, skipped ${d.skipped}.`); renderSettings(view); } catch (e) { toast(e.message); }
  });
  // Batch 17: the pending-edits card is data, not navigation — a
  // lead name opens that lead, "View in Leads" opens the filtered
  // Leads tab. (The Dashboard's data-action handler is scoped to
  // its own view, so Settings binds its own here.)
  view.querySelectorAll('[data-lead]').forEach((el) => el.addEventListener('click', () => openLead(el.dataset.lead)));
  const peBtn = view.querySelector('[data-action="pending-edits"]');
  if (peBtn) peBtn.addEventListener('click', () => goToLeads('pending-edits'));
  $('#set-briefs').addEventListener('click', async () => {
    try { const d = await api('/api/briefs/generate', 'POST', {}); toast(`Generated ${d.generated} briefs.`); } catch (e) { toast(e.message); }
  });
}

// --- Google Calendar OAuth return -----------------------------------
// The Worker redirects back here after the connect flow with
// ?gcal=connected or ?gcal=error&reason=<code>. Toast the result once,
// then strip the param so a refresh doesn't re-toast.
const GCAL_ERROR_MESSAGES = {
  bad_state: 'The sign-in request expired or was already used. Try connecting again.',
  no_refresh_token: 'Google did not return a refresh token — it was already granted to this account. Revoke LeadsVault access at myaccount.google.com/permissions, then connect again.',
  token_exchange_failed: 'Google refused the authorisation. Try connecting again.',
  access_denied: 'The Google sign-in was cancelled.',
  consent_failed: 'Google refused the sign-in request. Try connecting again.',
  oauth_not_configured: 'The Google OAuth client is not configured on the server.',
  not_on_team: 'This email is no longer on the team roster. Ask the admin to add you in Team.',
};
function handleGcalReturn() {
  const params = new URLSearchParams(location.search);
  const result = params.get('gcal');
  if (!result) return;
  const reason = params.get('reason') || '';
  history.replaceState(null, '', location.pathname + location.hash);
  setTimeout(() => {
    if (result === 'connected') toast('Google Calendar connected.');
    else toast('Google Calendar could not be connected' + (GCAL_ERROR_MESSAGES[reason] ? ': ' + GCAL_ERROR_MESSAGES[reason] : reason ? ' (' + reason + ').' : '.'));
  }, 150);
}

// --- Transactions & notes (Batch 19) ----------------------------------
// A transaction is money (or a deal move) WITH a note attached. The
// note is typed, or dictated by voice and confirmed before saving.
// Language is tagged, never translated: Hindi (Devanagari), Hinglish
// (roman Hindi), English.
const TXN_TYPES = ['payment_received', 'advance', 'expense', 'deal_movement', 'note'];
const TXN_LABELS = { payment_received: 'Payment received', advance: 'Advance', expense: 'Expense', deal_movement: 'Deal movement', note: 'Note' };
const TXN_LANG_LABELS = { hi: 'हिन्दी', hinglish: 'Hinglish', en: 'English' };
// Display tag only — the note text itself is never changed. Devanagari
// script means Hindi; common roman-Hindi words mean Hinglish (the word
// list is deliberately short and unambiguous — English words that
// happen to look Hindi, like "me" or "call", are NOT in it, or every
// English note mentioning a call would be tagged Hinglish).
const HINGLISH_WORDS = new Set(['hai', 'hain', 'nahi', 'nahin', 'kiya', 'hoga', 'hogi', 'paisa', 'paise', 'lakh', 'hazaar', 'hazar', 'bhai', 'karo', 'chahiye', 'batao', 'theek', 'haan', 'kya', 'kaise', 'mera', 'meri', 'tumhara', 'aapka', 'baat', 'kaam', 'acha', 'accha', 'bilkul', 'zaroor', 'abhi', 'kal', 'aaj', 'tha', 'thi', 'raha', 'rahe', 'rahi', 'matlab', 'samajh', 'liye', 'wala', 'wali', 'wale']);
function detectLanguage(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  if (/[\u0900-\u097F]/.test(t)) return 'hi';
  const words = t.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.some((w) => HINGLISH_WORDS.has(w))) return 'hinglish';
  return 'en';
}
// Today in IST (YYYY-MM-DD) — the transaction date default and the
// future-date check both use IST, not UTC.
function txnTodayIst() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); }
// Client-side mirror of the server's transaction rules
// (worker/src/transactions.js validateTransaction). The server is the
// authority; this only gives instant feedback before the request.
function validateTxnInput({ type, amount, txn_date, note }) {
  if (!TXN_TYPES.includes(type)) return 'Choose a transaction type.';
  const hasAmt = amount !== '' && amount !== null && amount !== undefined;
  const amt = Number(amount);
  if (type === 'note') {
    if (hasAmt && amt !== 0) return 'A note has no amount.';
  } else if (type === 'deal_movement') {
    if (hasAmt && (!Number.isInteger(amt) || amt < 0)) return 'Amount must be a whole number of rupees (0 or more).';
  } else if (!hasAmt || !Number.isInteger(amt) || amt <= 0) {
    return 'Amount must be a whole number of rupees above 0.';
  }
  if (!txn_date || !/^\d{4}-\d{2}-\d{2}$/.test(txn_date) || isNaN(new Date(txn_date + 'T00:00:00Z').getTime())) return 'Pick a valid date.';
  if (txn_date > txnTodayIst()) return 'The date cannot be in the future.';
  if (type === 'note' && !String(note || '').trim()) return 'Write the note first.';
  if (String(note || '').length > 2000) return 'The note is too long (2000 characters max).';
  return null;
}

// --- Voice notes (Batch 19) ------------------------------------------
// The browser's free Web Speech API — no key, no upload, no cost.
// Chrome / Edge on desktop and Android, hi-IN + en-IN. Firefox has
// no SpeechRecognition, so the mic button disables itself there and
// the note is typed instead. The transcript streams into the note
// box as editable text; NOTHING is saved until the user taps Save,
// so a misheard amount can never be recorded — and the amount is
// never filled in from voice at all: it is always typed by hand.
// Audio goes to the browser maker's speech service in Chrome (the
// same service as Google Assistant); nothing is stored by LeadsVault.
function speechRecognitionCtor() {
  return (typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition)) || null;
}
function voiceNoteSupported() { return !!speechRecognitionCtor(); }
let voiceRec = null;
let voiceRecBtn = null;
function stopVoiceNote() {
  try { if (voiceRec) voiceRec.stop(); } catch (_) { /* already stopped */ }
  voiceRec = null;
  if (voiceRecBtn) { voiceRecBtn.textContent = 'Dictate note'; voiceRecBtn.classList.remove('recording'); voiceRecBtn = null; }
}
// Starts dictation into the given textarea. Returns true when the
// recognizer started, false when the browser has none. `lang` is the
// recognition language ('hi-IN' for Hindi/Hinglish, 'en-IN' for
// English) — it only steers the recognizer; the saved language tag
// is detected from the final text by detectLanguage().
function startVoiceNote({ lang, textarea, statusEl, micBtn }) {
  const Ctor = speechRecognitionCtor();
  if (!Ctor) return false;
  if (voiceRec) stopVoiceNote();
  const rec = new Ctor();
  rec.lang = lang || 'hi-IN';
  rec.interimResults = true;
  rec.continuous = true;
  let base = textarea.value ? textarea.value.replace(/\s+$/, '') + ' ' : '';
  rec.onresult = (e) => {
    let finalText = '';
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    if (finalText) base += finalText;
    textarea.value = (base + interim).trimStart();
  };
  rec.onerror = (e) => {
    if (statusEl) statusEl.textContent = e.error === 'not-allowed'
      ? 'Microphone blocked — allow mic access in the browser, or type the note.'
      : 'Voice typing stopped — type the note instead.';
    stopVoiceNote();
  };
  rec.onend = () => { if (voiceRec === rec) stopVoiceNote(); };
  try { rec.start(); } catch (_) { return false; }
  voiceRec = rec;
  voiceRecBtn = micBtn || null;
  if (micBtn) { micBtn.textContent = 'Listening… tap to stop'; micBtn.classList.add('recording'); }
  if (statusEl) statusEl.textContent = '';
  return true;
}

// --- Tap-to-call (Batch 19) ------------------------------------------
// The Call button lives in two places: the lead detail panel, in the
// fields area beside the phone number field, and the Dashboard's
// Upcoming meetings rows (Batch 21). It is NOT on table rows or
// kanban cards (a scrolling thumb must never dial), and the number
// itself is plain text everywhere — never a link. Tapping Call never
// dials directly: it opens the in-app confirm with the lead's name +
// full number (Call / Cancel), and only the Call button there dials,
// through a plain tel: link — free, opens the phone dialer, no
// telephony provider. The confirm focuses Cancel by default, so
// Enter never dials by accident.
function telHref(number) {
  const digits = String(number || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return 'tel:+91' + digits;
  return 'tel:+' + digits;
}
function dialNumber(number) {
  const href = telHref(number);
  if (href) window.location.href = href;
}
const CALL_OUTCOMES = ['Connected', 'No answer', 'Busy', 'Callback requested'];
async function confirmAndCall(lead) {
  const number = lead.whatsappNumber || '';
  if (!telHref(number)) { toast('No phone number on this lead.'); return false; }
  const name = lead.fullName || number;
  const ok = await confirmDialog({ title: `Call ${name}?`, message: `Call ${number}?`, okLabel: 'Call' });
  if (!ok) return false;
  dialNumber(number);
  // After a confirmed call, surface the log-call box so the outcome
  // can be recorded while it is fresh.
  const box = $('#lm-logcall');
  if (box) {
    box.classList.add('highlight');
    if (box.scrollIntoView) box.scrollIntoView({ block: 'nearest' });
  }
  return true;
}
// The phone field row in the lead detail panel: plain-text number +
// the one Call button. `lead` is the lead object.
function phoneFieldHtml(lead) {
  return `<span class="phone-number">${esc(lead.whatsappNumber || '—')}</span> <button type="button" class="btn-call" id="lm-call">Call</button>`;
}

// --- Transactions section in the lead detail panel (Batch 19) --------
// Pure HTML for the section (tested in test-batch19.mjs): totals,
// the entries in time order, and the add form. The mic button is
// disabled when the browser has no SpeechRecognition.
function txnSectionHtml(data) {
  const t = data.totals || { count: 0, paid: 0, advances: 0, expenses: 0, collected: 0, dealValue: 0 };
  const rows = (data.transactions || []).map((txn) => `<div class="list-item txn-item">
    <strong>${esc(TXN_LABELS[txn.type] || txn.type)}</strong>${txn.amount ? ` · ${fmtINR(txn.amount)}` : ''} <span class="muted">${esc((txn.txnDate || '').slice(0, 10))}</span>
    ${txn.language ? ` <span class="pill lang-pill">${esc(TXN_LANG_LABELS[txn.language] || txn.language)}</span>` : ''}
    ${txn.note ? `<div>${esc(txn.note)}</div>` : ''}
    <div class="muted">${esc(txn.recordedBy || '')}${txn.synced ? '' : ' · Not synced to sheet yet'}</div>
  </div>`).join('');
  return `<h3>Transactions &amp; notes</h3>
  <p class="muted">Deal value ${fmtINR(t.dealValue)} · Collected ${fmtINR(t.collected)} · Expenses ${fmtINR(t.expenses)} · ${t.count} entries</p>
  ${rows || '<p class="muted">No transactions or notes yet.</p>'}
  <div class="card txn-form"><h3>Add transaction / note</h3>
    <div class="form-grid">
      ${fieldRow('Type', `<select id="txn-type">${TXN_TYPES.map((ty) => `<option value="${ty}">${TXN_LABELS[ty]}</option>`).join('')}</select>`)}
      ${fieldRow('Amount (₹)', `<input id="txn-amount" type="number" min="0" step="1" placeholder="e.g. 50000">`)}
      ${fieldRow('Date', `<input id="txn-date" type="date" value="${txnTodayIst()}">`)}
      <div class="full">${fieldRow('Note', `<textarea id="txn-note" rows="3" placeholder="Type the note, or dictate it with the mic."></textarea>`)}
      <div class="txn-voice-row">
        <button type="button" class="btn-secondary mic-btn" id="txn-mic"${voiceNoteSupported() ? '' : ' disabled'}>Dictate note</button>
        <select id="txn-lang" aria-label="Dictation language"><option value="hi-IN">Hinglish / Hindi</option><option value="en-IN">English</option></select>
        <span class="muted" id="txn-voice-status">${voiceNoteSupported() ? '' : 'Voice typing needs Chrome or Edge — type the note instead.'}</span>
      </div></div>
    </div>
    <p class="muted">The note is saved exactly as shown — check the dictated text before saving. The amount is always typed by hand, never taken from voice.</p>
    <div class="modal-actions"><button id="txn-save" class="btn-primary">Save transaction</button></div>
  </div>`;
}
async function renderLeadTxns(id) {
  const el = $('#lm-txns');
  if (!el) return;
  try {
    const data = await api(`/api/leads/${id}/transactions`, 'GET');
    el.innerHTML = txnSectionHtml(data);
    bindTxnForm(el, id);
  } catch (e) {
    el.innerHTML = '<h3>Transactions &amp; notes</h3><p class="muted">Could not load transactions.</p>';
  }
}
function bindTxnForm(el, id) {
  const micBtn = el.querySelector('#txn-mic');
  if (micBtn) micBtn.addEventListener('click', () => {
    if (voiceRec) { stopVoiceNote(); return; }
    const started = startVoiceNote({
      lang: el.querySelector('#txn-lang').value,
      textarea: el.querySelector('#txn-note'),
      statusEl: el.querySelector('#txn-voice-status'),
      micBtn,
    });
    if (!started) toast('Voice typing is not supported in this browser. Type the note instead.');
  });
  const saveBtn = el.querySelector('#txn-save');
  if (!saveBtn) return;
  // One transaction id per form: a retried save reuses it, so the
  // server returns the original row instead of recording the money
  // twice. A fresh id is minted on the next render.
  const txnId = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : '';
  saveBtn.addEventListener('click', async () => {
    const noteEl = el.querySelector('#txn-note');
    const input = {
      type: el.querySelector('#txn-type').value,
      amount: el.querySelector('#txn-amount').value,
      txn_date: el.querySelector('#txn-date').value,
      note: noteEl.value,
      language: detectLanguage(noteEl.value),
      txn_id: txnId,
    };
    const err = validateTxnInput(input);
    if (err) { toast(err); return; }
    saveBtn.disabled = true;
    try {
      const data = await api(`/api/leads/${id}/transactions`, 'POST', input);
      toast('Transaction saved.');
      const v = $('#lm-value');
      if (v && data.totals) v.value = data.totals.dealValue;
      await renderLeadTxns(id);
    } catch (e) { toast(e.message); }
    finally { saveBtn.disabled = false; }
  });
}

// --- Log a call (Batch 19) -------------------------------------------
function logCallBoxHtml() {
  return `<div id="lm-logcall" class="card"><h3>Log call</h3>
  <p class="muted">After a call, record how it went. This adds 1 to Contact Attempts and sets Last Contact to now.</p>
  <div class="form-grid">
    ${fieldRow('Outcome', `<select id="lc-outcome">${CALL_OUTCOMES.map((o) => `<option>${o}</option>`).join('')}</select>`)}
    ${fieldRow('Note (optional)', `<input id="lc-note" maxlength="500" placeholder="e.g. asked to call back Tuesday">`)}
  </div>
  <div class="modal-actions"><button id="lc-save" class="btn-secondary">Log call</button></div>
  </div>`;
}

// --- Boot ------------------------------------------------------------
(async () => {
  if (!API || API.includes('REPLACE-WITH')) {
    document.body.innerHTML = '<p style="padding:40px;font-family:sans-serif;">LeadsVault is not configured yet: set the Worker URL in <code>config.js</code> (API_BASE_URL).</p>';
    return;
  }
  handleGcalReturn();
  if (token()) {
    try {
      const me = await api('/api/auth/me', 'GET');
      localStorage.setItem('lv_viewer', JSON.stringify({ email: me.viewer.email, role: me.viewer.role, name: me.viewer.name, memberId: me.viewer.memberId }));
      await showApp();
      return;
    } catch { localStorage.removeItem('lv_token'); localStorage.removeItem('lv_viewer'); }
  }
  showLogin();
})();
