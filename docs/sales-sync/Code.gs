/**
 * Aurora Promotions · Sales Sync
 * Copies sales activity from the sales mailbox (Gmail) and GoHighLevel into the dashboard
 * (Team Performance → Sales). Runs inside the sales mailbox's own Google account
 * (jessica@aurorapromotions.ca) and checks every 15 minutes.
 *
 * Setup (once): Project Settings → Script Properties → add GHL_KEY and GHL_LOCATION_ID
 * (optional: Gmail works without them), then choose "setup" above and click Run.
 * Suppliers and other non-leads: mark them in the dashboard (lead → "Not a lead", or
 * Team Performance → Settings → "Not leads"). Read on every run from settings/performance.notLeads;
 * those people are skipped and anything already saved for them is removed.
 * Optional properties: IGNORE (same idea, comma list), OWNER (defaults to this account's email).
 *
 * Reads only. Never sends, changes or deletes email, messages or contacts.
 * Writes: salesLeads/{key}, salesEvents/{id}, settings/performance.sync (status line).
 */
var CFG = {
  project: 'sales-navigator-1b716',
  backfillDays: 30,        // first run brings in the last 30 days
  everyMinutes: 15,
  maxRunMs: 4.5 * 60 * 1000,
  ghl: 'https://services.leadconnectorhq.com',
  ghlVersion: '2021-07-28'
};

// ======================= things you run by hand =======================

/** Run this once. Checks everything, turns on the 15-minute timer, does the first sync. */
function setup() {
  var ctx = context_();
  log_('Sales mailbox: ' + ctx.owner);
  fsGetMany_(['settings/performance']); // throws a clear message if the database permission is missing
  log_('Database: connected ✓');
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncNow') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncNow').timeBased().everyMinutes(CFG.everyMinutes).create();
  log_('Timer: every ' + CFG.everyMinutes + ' minutes ✓');
  if (!ctx.ghlKey || !ctx.ghlLocation) log_('GoHighLevel: not set up yet (add GHL_KEY and GHL_LOCATION_ID in Script Properties, then run setup again).');
  var r = syncNow();
  log_(r.ok ? 'All set ✓  ' + r.summary : 'Finished with a problem: ' + r.summary);
}

/** Stops the automatic checks. Run setup again to restart. */
function stop() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  log_('Stopped. Nothing will run until you run setup again.');
}

/** Clears the sync memory so the next run re-reads the last 30 days (nothing is double counted). */
function resetSync() {
  var p = PropertiesService.getScriptProperties();
  ['gmailSince', 'ghlSince', 'ghlContactsSince'].forEach(function (k) { p.deleteProperty(k); });
  log_('Reset. The next run re-reads the last ' + CFG.backfillDays + ' days.');
}

// ======================= the sync =======================

function syncNow() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { ok: true, summary: 'already running' };
  try {
    var ctx = context_(), status = { at: new Date().toISOString(), by: ctx.owner };
    var batch = { events: [], info: {} };
    var res = {};
    res.gmail = safe_(function () { return syncGmail_(ctx, batch); });
    res.ghl = (ctx.ghlKey && ctx.ghlLocation) ? safe_(function () { return syncGhl_(ctx, batch); }) : { ok: true, off: true, msg: 'not set up' };
    var saved = safe_(function () { return save_(ctx, batch); });
    var cleaned = safe_(function () { return cleanNotLeads_(ctx); });
    if (cleaned.msg) saved.msg += ' · ' + cleaned.msg;
    // cursors move only after everything is saved
    if (saved.ok) Object.keys(ctx.next).forEach(function (k) { ctx.props.setProperty(k, String(ctx.next[k])); });
    status.gmail = res.gmail; status.ghl = res.ghl; status.saved = saved;
    status.ok = res.gmail.ok && res.ghl.ok && saved.ok;
    try { fsCommit_([{ update: { name: docName_('settings/performance'), fields: { sync: toFs_(status) } }, updateMask: { fieldPaths: ['sync'] } }]); } catch (e) { log_('Could not save status: ' + e.message); }
    var summary = 'Gmail: ' + res.gmail.msg + ' · GoHighLevel: ' + res.ghl.msg + ' · Saved: ' + saved.msg;
    log_(summary);
    return { ok: status.ok, summary: summary };
  } finally { lock.releaseLock(); }
}

function context_() {
  var props = PropertiesService.getScriptProperties(), p = props.getProperties();
  var owner = lc_(p.OWNER || Session.getEffectiveUser().getEmail());
  if (!p.leadStart) { p.leadStart = String(Date.now() - CFG.backfillDays * 864e5); props.setProperty('leadStart', p.leadStart); }
  return {
    props: props, p: p, owner: owner, domain: owner.split('@')[1],
    started: Date.now(), leadStart: +p.leadStart, next: {},
    ghlKey: (p.GHL_KEY || '').trim(), ghlLocation: (p.GHL_LOCATION_ID || '').trim(),
    ignore: (p.IGNORE || '').split(/[\s,;]+/).map(lc_).filter(String).concat(notLeads_())
  };
}

/** The dashboard's "Not leads" list (suppliers, team members on other addresses…). */
function notLeads_() {
  try {
    var s = fsGetMany_(['settings/performance'])['settings/performance'] || {};
    return (Array.isArray(s.notLeads) ? s.notLeads : []).map(lc_).filter(String);
  } catch (e) { return []; }
}

/** Is this lead key (email or +phone) on a not-a-lead list? */
function ignoredKey_(ctx, key) {
  key = lc_(key);
  if (key.indexOf('@') > 0) return skipAddr_(ctx, key);
  return ctx.ignore.indexOf(key) >= 0;
}

/** When the list changes, remove leads (and their messages) that are now on it. */
function cleanNotLeads_(ctx) {
  var sig = ctx.ignore.slice().sort().join(',');
  if (ctx.p.notLeadsSig === sig) return { ok: true, msg: '' };
  var res = fs_('post', base_() + ':runQuery', { structuredQuery: { from: [{ collectionId: 'salesLeads' }], select: { fields: [{ fieldPath: 'email' }] } } });
  var keys = (Array.isArray(res) ? res : []).filter(function (x) { return x.document; })
    .map(function (x) { return x.document.name.split('/documents/salesLeads/')[1]; })
    .filter(function (k) { return ignoredKey_(ctx, k); });
  var writes = [];
  keys.forEach(function (k) {
    writes.push({ delete: docName_('salesLeads/' + k) });
    fsQueryEventIds_(k).forEach(function (id) { writes.push({ delete: docName_('salesEvents/' + id) }); });
  });
  fsCommit_(writes);
  ctx.props.setProperty('notLeadsSig', sig);
  return { ok: true, msg: keys.length ? 'removed ' + keys.length + ' not-a-lead contacts' : '' };
}

function outOfTime_(ctx) { return Date.now() - ctx.started > CFG.maxRunMs; }

// ----- Gmail -----
function syncGmail_(ctx, batch) {
  var since = +ctx.p.gmailSince || ctx.leadStart, runStart = Date.now();
  var mine = {}; mine[ctx.owner] = 1;
  GmailApp.getAliases().forEach(function (a) { mine[lc_(a)] = 1; });
  var n = 0, done = true, from = since;
  // work forward in 3-day windows, so a big first run can finish over a few runs without losing its place
  while (done && from < runStart) {
    var to = Math.min(runStart, from + 3 * 864e5);
    var q = 'after:' + Math.floor(from / 1000 - 3600) + ' before:' + Math.ceil(to / 1000 + 60) +
      ' -in:chats -in:spam -in:trash -in:drafts -category:promotions -category:social -category:forums';
    for (var start = 0; done; start += 100) {
      var threads = GmailApp.search(q, start, 100);
      for (var i = 0; i < threads.length; i++) {
        if (outOfTime_(ctx)) { done = false; break; }
        var msgs = threads[i].getMessages(), threadStart = msgs[0].getDate().getTime();
        for (var j = 0; j < msgs.length; j++) {
          var m = msgs[j];
          if (m.getDate().getTime() < from - 3600e3 || m.isDraft()) continue;
          if (gmailMessage_(ctx, batch, mine, m, threadStart)) n++;
        }
      }
      if (threads.length < 100) break;
    }
    if (done) { ctx.next.gmailSince = to; from = to; }
  }
  return { ok: true, count: n, msg: n + ' emails' + (done ? '' : ' (more next run)') };
}

function gmailMessage_(ctx, batch, mine, m, threadStart) {
  var from = addr_(m.getFrom()), at = m.getDate().toISOString(), subject = String(m.getSubject() || '').slice(0, 150);
  if (mine[from.email]) {
    var to = addrs_(m.getTo() + ',' + m.getCc()).filter(function (a) { return !mine[a.email] && !skipAddr_(ctx, a.email); });
    if (!to.length) return false;
    addEvent_(batch, { id: 'gm_' + m.getId(), key: to[0].email, at: at, channel: 'gmail', dir: 'out', kind: 'email', auto: false, subject: subject },
      { name: to[0].name, email: to[0].email }, threadStart < ctx.leadStart);
    return true;
  }
  var isAuto = automated_(from.email, m);
  if (!isAuto && skipAddr_(ctx, from.email)) return false; // form notifications may come from our own domain
  var contact = { name: from.name, email: from.email }, source = 'Email';
  if (isAuto) {
    contact = formLead_(ctx, mine, m);
    if (!contact) return false;
    source = 'Website form';
  }
  var key = contact.email || phoneKey_(contact.phone);
  if (!key || skipAddr_(ctx, contact.email || '')) return false;
  contact.source = source;
  addEvent_(batch, { id: 'gm_' + m.getId(), key: key, at: at, channel: 'gmail', dir: 'in', kind: source === 'Website form' ? 'form' : 'email', auto: false, subject: subject, via: source === 'Website form' ? 'Website form' : 'Gmail' },
    contact, threadStart < ctx.leadStart);
  return true;
}

var AUTO_RE = /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|notifications?|notify|alerts?|news(letter)?|marketing|updates?|wordpress|forms?|webmaster|system|automated|auto)([._+-].*)?@/;
function automated_(email, m) {
  if (AUTO_RE.test(email)) return true;
  try {
    if (m.getHeader('List-Unsubscribe') || m.getHeader('List-Id')) return true;
    var as = lc_(m.getHeader('Auto-Submitted'));
    if (as && as !== 'no') return true;
    if (/bulk|list|junk/.test(lc_(m.getHeader('Precedence')))) return true;
  } catch (e) { /* headers are best effort */ }
  return false;
}

/** A form notification ("New enquiry from website"): the client is in Reply-To or in the body. */
function formLead_(ctx, mine, m) {
  var subject = String(m.getSubject() || '');
  if (!/form|enquir|inquir|quote|contact|submission|request|lead|message from/i.test(subject)) return null;
  var body = String(m.getPlainBody() || '').slice(0, 6000);
  var pick = function (re) { var x = body.match(re); return x ? x[1].trim().slice(0, 120) : ''; };
  var c = { name: pick(/(?:^|\n)\s*(?:full\s*|your\s*|first\s*)?name\s*[:\-]\s*([^\n]+)/i),
            phone: pick(/(?:^|\n)\s*(?:phone|tel|telephone|mobile|cell)[^:\n]*[:\-]\s*([+\d][\d\s().-]{6,})/i),
            company: pick(/(?:^|\n)\s*(?:company|business|organi[sz]ation)[^:\n]*[:\-]\s*([^\n]+)/i), email: '' };
  var rt = addrs_(m.getReplyTo() || '')[0];
  if (rt && !mine[rt.email] && !AUTO_RE.test(rt.email) && !skipAddr_(ctx, rt.email)) { c.email = rt.email; c.name = c.name || rt.name; }
  if (!c.email) {
    var all = body.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
    for (var i = 0; i < all.length; i++) { var e = lc_(all[i]); if (!mine[e] && !AUTO_RE.test(e) && !skipAddr_(ctx, e)) { c.email = e; break; } }
  }
  return (c.email || c.phone) ? c : null;
}

function skipAddr_(ctx, email) {
  if (!email) return false;
  var dom = email.split('@')[1] || '';
  if (dom === ctx.domain) return true; // colleagues are never leads
  if (/(^|\.)(google|googlemail|gmail-smtp|facebookmail|linkedin|youtube|amazonses|leadconnectorhq|gohighlevel|msgsndr|stripe|paypal|intuit|squareup|apple|microsoft|zoom)\.(com|us|net|io)$/.test(dom) && AUTO_RE.test(email)) return true;
  for (var i = 0; i < ctx.ignore.length; i++) {
    var x = ctx.ignore[i];
    if (x === email || x === dom || (x.charAt(0) === '@' && x.slice(1) === dom)) return true;
  }
  return false;
}

// ----- GoHighLevel -----
function ghl_(ctx, method, path, body) {
  var r = UrlFetchApp.fetch(CFG.ghl + path, {
    method: method, muteHttpExceptions: true, contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ctx.ghlKey, Version: CFG.ghlVersion, Accept: 'application/json' },
    payload: body ? JSON.stringify(body) : undefined
  });
  var code = r.getResponseCode();
  if (code === 429) { Utilities.sleep(3000); return ghl_(ctx, method, path, body); }
  if (code === 401 || code === 403) throw new Error('GoHighLevel refused the key (' + code + '). Check GHL_KEY and GHL_LOCATION_ID, and that the key has the Conversations and Contacts read scopes.');
  if (code >= 300) throw new Error('GoHighLevel ' + code + ': ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText() || '{}');
}

function syncGhl_(ctx, batch) {
  var loc = encodeURIComponent(ctx.ghlLocation), runStart = Date.now(), done = true, nMsg = 0, nNew = 0;
  // 1) new contacts (forms, funnels, chat widget, imports) = new leads
  var cSince = +ctx.p.ghlContactsSince || ctx.leadStart;
  for (var page = 1; page <= 20 && done; page++) {
    var cr = ghl_(ctx, 'post', '/contacts/search', { locationId: ctx.ghlLocation, page: page, pageLimit: 100, sort: [{ field: 'dateAdded', direction: 'desc' }] });
    var list = cr.contacts || [], older = false;
    for (var i = 0; i < list.length; i++) {
      var c = list[i], added = Date.parse(c.dateAdded || '');
      if (!added || added < cSince) { older = true; break; }
      var ci = ghlContact_(c);
      if (!ci.key || skipAddr_(ctx, ci.email)) continue;
      addEvent_(batch, { id: 'ghc_' + c.id, key: ci.key, at: new Date(added).toISOString(), channel: 'ghl', dir: 'in', kind: 'form', auto: false, subject: ci.source, via: ci.source }, ci, false);
      nNew++;
    }
    if (older || list.length < 100) break;
    if (outOfTime_(ctx)) done = false;
  }
  // 2) conversations with new messages: SMS and email, manual and automated
  var since = +ctx.p.ghlSince || ctx.leadStart, after = '';
  var contacts = {};
  for (var pg = 0; pg < 30 && done; pg++) {
    var sr = ghl_(ctx, 'get', '/conversations/search?locationId=' + loc + '&limit=100&sortBy=last_message_date&sort=desc' + (after ? '&startAfterDate=' + after : ''));
    var convs = sr.conversations || [], stopAll = false;
    for (var k = 0; k < convs.length; k++) {
      if (outOfTime_(ctx)) { done = false; break; }
      var cv = convs[k], last = +cv.lastMessageDate || Date.parse(cv.lastMessageDate || '') || 0;
      if (last && last < since - 3600e3) { stopAll = true; break; }
      var info = ghlContact_({ id: cv.contactId, contactName: cv.fullName || cv.contactName, email: cv.email, phone: cv.phone, companyName: cv.companyName });
      if (!info.key && cv.contactId) {
        if (!contacts[cv.contactId]) { try { contacts[cv.contactId] = ghlContact_((ghl_(ctx, 'get', '/contacts/' + encodeURIComponent(cv.contactId)) || {}).contact || {}); } catch (e) { contacts[cv.contactId] = {}; } }
        info = contacts[cv.contactId];
      }
      if (!info.key || skipAddr_(ctx, info.email)) continue;
      nMsg += ghlMessages_(ctx, batch, cv.id, info, since);
    }
    if (stopAll || !done || convs.length < 100) break;
    var lc = convs[convs.length - 1];
    after = String(lc.lastMessageDate || '');
    if (!after) break;
  }
  if (done) { ctx.next.ghlSince = runStart; ctx.next.ghlContactsSince = runStart; }
  return { ok: true, count: nMsg + nNew, msg: nNew + ' new contacts, ' + nMsg + ' messages' + (done ? '' : ' (more next run)') };
}

function ghlMessages_(ctx, batch, convId, info, since) {
  var n = 0, lastId = '';
  for (var pg = 0; pg < 10; pg++) {
    var r = ghl_(ctx, 'get', '/conversations/' + encodeURIComponent(convId) + '/messages?limit=100' + (lastId ? '&lastMessageId=' + encodeURIComponent(lastId) : ''));
    var box = r.messages || {}, list = box.messages || (Array.isArray(box) ? box : []), older = false;
    for (var i = 0; i < list.length; i++) {
      var m = list[i], at = Date.parse(m.dateAdded || '');
      if (!at) continue;
      if (at < since - 3600e3) { older = true; continue; }
      var t = String(m.messageType || ''), kind = /SMS|WHATSAPP/.test(t) ? 'sms' : /EMAIL/.test(t) ? 'email' : '';
      if (!kind) continue; // calls, notes and activity lines are not counted here
      var dir = m.direction === 'inbound' ? 'in' : m.direction === 'outbound' ? 'out' : '';
      if (!dir) continue;
      var auto = dir === 'out' && (/workflow|campaign|bulk|automation|drip|trigger/i.test(String(m.source || '')) || (!m.userId && m.source !== 'app'));
      var subj = (m.meta && m.meta.email && m.meta.email.subject) || (kind === 'sms' ? String(m.body || '').slice(0, 80) : '');
      addEvent_(batch, { id: 'ghl_' + m.id, key: info.key, at: new Date(at).toISOString(), channel: 'ghl', dir: dir, kind: kind, auto: auto, subject: String(subj).slice(0, 150), via: kind === 'sms' ? 'GHL SMS' : 'GHL email' }, info, false);
      n++;
    }
    if (older || !box.nextPage || !box.lastMessageId) break;
    lastId = box.lastMessageId;
  }
  return n;
}

function ghlContact_(c) {
  var email = lc_(c.email), phone = c.phone || '';
  var name = c.contactName || [c.firstName, c.lastName].filter(String).join(' ') || c.name || '';
  var src = String(c.source || '');
  return { key: email || phoneKey_(phone), email: email, phone: phone, name: name, company: c.companyName || '',
           source: /form|survey|funnel|website|widget|quiz|calendar/i.test(src) ? 'GHL form' : src ? 'GHL (' + src.slice(0, 40) + ')' : 'GHL' };
}

// ----- turning events into leads -----
function addEvent_(batch, ev, contact, before) {
  if (!ev.key) return;
  ev.key = String(ev.key).toLowerCase();
  if (before) ev.before = true;
  batch.events.push(ev);
  var cur = batch.info[ev.key] || (batch.info[ev.key] = {});
  ['name', 'email', 'phone', 'company', 'source'].forEach(function (f) { if (!cur[f] && contact && contact[f]) cur[f] = String(contact[f]).slice(0, 150); });
}

function save_(ctx, batch) {
  if (!batch.events.length) return { ok: true, msg: 'nothing new' };
  // 1) drop events already saved (runs overlap on purpose, so this keeps counts exact)
  var seen = {}, evs = batch.events.filter(function (e) { if (seen[e.id]) return false; seen[e.id] = 1; return true; });
  var existing = fsGetMany_(evs.map(function (e) { return 'salesEvents/' + e.id; }));
  evs = evs.filter(function (e) { return !existing['salesEvents/' + e.id] && !ignoredKey_(ctx, e.key); });
  if (!evs.length) return { ok: true, msg: 'nothing new' };
  // 2) current leads + their stored events
  var keys = Object.keys(evs.reduce(function (o, e) { o[e.key] = 1; return o; }, {}));
  var leads = fsGetMany_(keys.map(function (k) { return 'salesLeads/' + k; }));
  var writes = [], newLeads = 0;
  keys.forEach(function (k) {
    var lead = leads['salesLeads/' + k], mineEv = evs.filter(function (e) { return e.key === k; });
    var old = lead ? fsQueryEvents_(k) : [];
    var info = batch.info[k] || {};
    var base = lead || { owner: ctx.owner, knownBefore: knownBefore_(ctx, info.email, mineEv) };
    if (!lead) newLeads++;
    var r = rollup_(ctx, base, info, old, mineEv);
    writes.push({ update: { name: docName_('salesLeads/' + k), fields: toFs_(r.lead).mapValue.fields }, updateMask: { fieldPaths: Object.keys(r.lead) } });
    r.events.forEach(function (e) {
      var doc = { owner: ctx.owner, leadKey: k, at: e.at, channel: e.channel, dir: e.dir, kind: e.kind, auto: !!e.auto, firstContact: !!e.firstContact, subject: e.subject || '', via: e.via || '' };
      if (e.before) doc.before = true;
      writes.push({ update: { name: docName_('salesEvents/' + e.id), fields: toFs_(doc).mapValue.fields } });
    });
  });
  fsCommit_(writes);
  return { ok: true, msg: evs.length + ' events, ' + newLeads + ' new contacts' };
}

/** Was this person already writing to us before tracking started? Then they are not a "new lead". */
function knownBefore_(ctx, email, evs) {
  if (evs.some(function (e) { return e.before; })) return true;
  if (!email) return false;
  try {
    return GmailApp.search('(from:' + email + ' OR to:' + email + ') before:' + Math.floor(ctx.leadStart / 1000), 0, 1).length > 0;
  } catch (e) { return false; }
}

/** Recomputes a lead from all its events (stored + new). Pure: easy to test. */
function rollup_(ctx, base, info, oldEvents, newEvents) {
  var lead = {};
  Object.keys(base).forEach(function (f) { lead[f] = base[f]; });
  ['name', 'email', 'phone', 'company', 'source'].forEach(function (f) { if (!lead[f] && info[f]) lead[f] = info[f]; });
  lead.owner = lead.owner || ctx.owner;
  var all = oldEvents.map(function (e) { return { e: e, old: true }; }).concat(newEvents.map(function (e) { return { e: e, old: false }; }));
  all.sort(function (a, b) { return a.e.at < b.e.at ? -1 : a.e.at > b.e.at ? 1 : 0; });
  var firstIn = null, firstResp = null, lastIn = null, lastInVia = '', lastOut = null, lastAuto = null, followups = 0, replies = 0;
  all.forEach(function (x) {
    var e = x.e;
    if (e.dir === 'in') {
      var isFirst = !lead.knownBefore && !firstIn;
      if (isFirst) firstIn = e.at; else replies++;
      if (!x.old) e.firstContact = isFirst;
      if (e.kind !== 'form' || !lastIn) { lastIn = e.at; lastInVia = e.via || (e.channel === 'ghl' ? (e.kind === 'sms' ? 'GHL SMS' : e.kind === 'form' ? 'GHL form' : 'GHL email') : (e.kind === 'form' ? 'Website form' : 'Gmail')); }
    } else if (e.dir === 'out') {
      if (!x.old) e.firstContact = !firstIn && !lastOut && !lastAuto && !lastIn;
      if (e.auto) { lastAuto = e.at; return; }
      followups++; lastOut = e.at;
      if (firstIn && !firstResp && e.at >= firstIn) firstResp = e.at;
    }
  });
  lead.firstInAt = firstIn || '';
  lead.firstResponseAt = firstResp || '';
  lead.lastInAt = lastIn || '';
  lead.lastInVia = lastInVia;
  lead.lastOutAt = lastOut || '';
  lead.lastAutoAt = lastAuto || '';
  lead.followups = followups;
  lead.replies = replies;
  // a form sign-up with no message is waiting for a first response too
  lead.needsReply = !!(lastIn && (!lastOut || lastIn > lastOut));
  lead.updatedAt = new Date().toISOString();
  ['name', 'email', 'phone', 'company', 'source'].forEach(function (f) { if (lead[f] == null) lead[f] = ''; });
  lead.knownBefore = !!lead.knownBefore;
  return { lead: lead, events: newEvents };
}

// ======================= Firestore (REST, as this Google account) =======================
function base_() { return 'https://firestore.googleapis.com/v1/projects/' + CFG.project + '/databases/(default)/documents'; }
function docName_(path) { return 'projects/' + CFG.project + '/databases/(default)/documents/' + path; }

function fs_(method, url, body) {
  var r = UrlFetchApp.fetch(url, {
    method: method, muteHttpExceptions: true, contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: body ? JSON.stringify(body) : undefined
  });
  var code = r.getResponseCode(), text = r.getContentText();
  if (code === 403 || code === 401) throw new Error('The dashboard database refused this account (' + code + '). In Google Cloud → IAM for project ' + CFG.project + ', give this email the role "Cloud Datastore User". Details: ' + text.slice(0, 300));
  if (code >= 300) throw new Error('Database error ' + code + ': ' + text.slice(0, 300));
  return JSON.parse(text || '{}');
}

function fsCommit_(writes) {
  for (var i = 0; i < writes.length; i += 400) fs_('post', base_() + ':commit', { writes: writes.slice(i, i + 400) });
}

/** Returns {path: data} for the documents that exist. */
function fsGetMany_(paths) {
  var out = {};
  for (var i = 0; i < paths.length; i += 100) {
    var chunk = paths.slice(i, i + 100);
    var res = fs_('post', base_() + ':batchGet', { documents: chunk.map(docName_) });
    (Array.isArray(res) ? res : [res]).forEach(function (x) {
      if (!x || !x.found) return;
      var path = x.found.name.split('/documents/')[1];
      out[path] = fromFs_({ mapValue: { fields: x.found.fields || {} } });
    });
  }
  return out;
}

function fsQueryEvents_(key) {
  var res = fs_('post', base_() + ':runQuery', { structuredQuery: { from: [{ collectionId: 'salesEvents' }], where: { fieldFilter: { field: { fieldPath: 'leadKey' }, op: 'EQUAL', value: { stringValue: key } } } } });
  return (Array.isArray(res) ? res : []).filter(function (x) { return x.document; }).map(function (x) { return fromFs_({ mapValue: { fields: x.document.fields || {} } }); });
}

function fsQueryEventIds_(key) {
  var res = fs_('post', base_() + ':runQuery', { structuredQuery: { from: [{ collectionId: 'salesEvents' }], select: { fields: [{ fieldPath: 'leadKey' }] }, where: { fieldFilter: { field: { fieldPath: 'leadKey' }, op: 'EQUAL', value: { stringValue: key } } } } });
  return (Array.isArray(res) ? res : []).filter(function (x) { return x.document; }).map(function (x) { return x.document.name.split('/documents/salesEvents/')[1]; });
}

function toFs_(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs_) } };
  var f = {}; Object.keys(v).forEach(function (k) { if (v[k] !== undefined) f[k] = toFs_(v[k]); });
  return { mapValue: { fields: f } };
}

function fromFs_(v) {
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs_);
  if ('mapValue' in v) { var o = {}, f = v.mapValue.fields || {}; Object.keys(f).forEach(function (k) { o[k] = fromFs_(f[k]); }); return o; }
  return null;
}

// ======================= small helpers =======================
function lc_(s) { return String(s || '').trim().toLowerCase(); }
function addr_(s) {
  s = String(s || '');
  var m = s.match(/<([^>]+)>/), email = lc_(m ? m[1] : (s.match(/[^\s<>,"]+@[^\s<>,"]+/) || [''])[0]);
  var name = m ? s.slice(0, s.indexOf('<')).replace(/["']/g, '').trim() : '';
  return { email: email, name: name };
}
function addrs_(s) {
  return String(s || '').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(addr_).filter(function (a) { return a.email; });
}
function phoneKey_(p) {
  var d = String(p || '').replace(/\D/g, '');
  if (d.length === 10) d = '1' + d;
  return d.length >= 8 ? '+' + d : '';
}
function safe_(fn) {
  try { return fn(); } catch (e) { log_('Problem: ' + e.message); return { ok: false, msg: 'problem: ' + String(e.message).slice(0, 300) }; }
}
function log_(s) { console.log(s); }

// for the offline test (ignored by Google Apps Script)
if (typeof module !== 'undefined') module.exports = { rollup_: rollup_, addr_: addr_, addrs_: addrs_, phoneKey_: phoneKey_, toFs_: toFs_, fromFs_: fromFs_, formLead_: formLead_, automated_: automated_, skipAddr_: skipAddr_, ghlContact_: ghlContact_, syncNow: syncNow, setup: setup };
