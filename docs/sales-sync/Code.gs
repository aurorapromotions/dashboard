/**
 * Aurora Promotions · Sales Sync
 * Copies sales activity from a sales mailbox (Gmail) and, optionally, GoHighLevel into the dashboard
 * (Team Performance → Sales). Each sales mailbox runs its own copy, inside its own Google account,
 * and checks every 15 minutes. Add mailboxes in Team Performance → Settings → Sales mailboxes.
 *
 * Setup (once per mailbox): see https://aurorapromotions.github.io/dashboard/sales-sync/
 * Script Properties (all optional): GHL_KEY + GHL_LOCATION_ID (GoHighLevel, on ONE mailbox only),
 * ANTHROPIC_KEY (short AI summary of each lead's conversation), IGNORE (emails/domains, comma list).
 *
 * How leads are found (Settings → Lead emails):
 *  - an email whose subject contains a lead phrase ("New lead from Paid Search!") is a new lead;
 *    name, email, phone and details are read from the email body, the source is the text after the phrase;
 *  - GoHighLevel never creates a lead: its SMS/emails are added to the lead with the same email or phone;
 *  - optionally ("Also any new sender") anyone new who writes in;
 *  - leads added by hand in the dashboard (each mailbox also looks back 180 days for emails with them).
 * After that, emails/SMS sent to the lead count as follow-ups and their answers as replies.
 *
 * Reads only. Never sends, changes or deletes email, messages or contacts.
 * Writes: salesLeads/{key}, salesEvents/{id}, settings/performance.syncs.<mailbox> (status line).
 */
var CFG = {
  project: 'sales-navigator-1b716',
  backfillDays: 30,        // first run brings in the last 30 days
  dailyHour: 10,           // the automatic update: every day at 10 AM Toronto time
  catchUpMinutes: 15,      // while still catching up on history, run this often until done
  everyMinutes: 15,
  maxRunMs: 4.5 * 60 * 1000,
  ghl: 'https://services.leadconnectorhq.com',
  ghlVersion: '2021-07-28',
  leadSubjects: ['New lead'],
  aiModel: 'claude-opus-5-5',
  aiPerRun: 20
};

// ======================= things you run by hand =======================

/** The timers: the daily update at 10 AM Toronto time, and a quick check every 5 minutes for the dashboard's Refresh button
 *  (and for catching up on history after an update). */
function installTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['syncNow', 'checkRefresh'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncNow').timeBased().atHour(CFG.dailyHour).everyDays(1).inTimezone('America/Toronto').create();
  ScriptApp.newTrigger('checkRefresh').timeBased().everyMinutes(5).create();
}

/** Every 5 minutes: runs the sync when someone clicked Refresh in the dashboard, or while history is still being caught up. */
function checkRefresh() {
  var props = PropertiesService.getScriptProperties(), last = +props.getProperty('lastSyncAt') || 0, s;
  try { s = fsGetMany_(['settings/performance'])['settings/performance'] || {}; } catch (e) { return { ok: false, summary: e.message }; }
  var asked = Date.parse(s.refreshRequestedAt || '') || 0;
  if (asked > last) return syncNow('refresh');
  if (props.getProperty('needsMore') === '1' && Date.now() - last > CFG.catchUpMinutes * 60e3) return syncNow('catch-up');
  return { ok: true, summary: 'nothing to do' };
}

/** Run this once. Checks everything, turns on the timers (daily 10 AM + Refresh button), does the first sync. */
function setup() {
  var ctx;
  try { ctx = context_(); } catch (e) {
    if (!e.quota) throw e;
    installTriggers_();
    log_(e.message + ' The timers are on, so nothing else to do.');
    return;
  }
  log_('Sales mailbox: ' + ctx.mailbox + (ctx.owner !== ctx.mailbox ? ' (credited to ' + ctx.owner + ')' : ''));
  if (!ctx.listed) log_('Note: add ' + ctx.mailbox + ' in Team Performance → Settings → Sales mailboxes so the dashboard shows it.');
  log_('Database: connected ✓');
  installTriggers_();
  log_('Timers: every day at ' + CFG.dailyHour + ' AM Toronto time, plus the dashboard\'s Refresh button (checked every 5 minutes) ✓');
  if (!ctx.ghlKey || !ctx.ghlLocation) log_('GoHighLevel: not set up on this mailbox (that is fine; add GHL_KEY and GHL_LOCATION_ID on one mailbox only).');
  log_('AI summaries: ' + (ctx.aiKey ? 'on ✓' : 'off (add ANTHROPIC_KEY to turn on; a simple summary is shown instead)'));
  var r = syncNow();
  log_(r.ok ? 'All set ✓  ' + r.summary : 'Finished with a problem: ' + r.summary);
}

/** Lists the last 30 days of emails that look like lead notifications, and what the helper does with each.
 *  Choose "checkLeadEmails" above and click Run, then look at the Execution log. Changes nothing. */
function checkLeadEmails() {
  var ctx = context_(), mine = {}; mine[ctx.mailbox] = 1;
  GmailApp.getAliases().forEach(function (a) { mine[lc_(a)] = 1; });
  log_('Mailbox: ' + ctx.mailbox + ' · lead phrases: ' + ctx.subjects.join(' | ') + ' · mode: ' + ctx.mode);
  var q = 'newer_than:30d -in:chats -in:trash (' + ctx.subjects.concat(['lead']).map(function (k) { return 'subject:"' + k.replace(/"/g, '') + '"'; }).join(' OR ') + ')';
  var threads = GmailApp.search(q, 0, 100), n = 0;
  threads.forEach(function (th) {
    th.getMessages().forEach(function (m) {
      if (Date.now() - m.getDate() > 30 * 864e5) return;
      var subject = String(m.getSubject() || ''), src = leadSource_(ctx, subject), line = Utilities.formatDate(m.getDate(), 'America/Toronto', 'EEE MMM d, h:mm a') + ' · "' + subject.slice(0, 70) + '" from ' + addr_(m.getFrom()).email;
      if (src === null) { log_('  skipped (subject has no lead phrase): ' + line); return; }
      var c = parseLead_(ctx, mine, m.getPlainBody(), m.getReplyTo()), key = c.email || phoneKey_(c.phone);
      var saved = key ? !!fsGetMany_(['salesLeads/' + key])['salesLeads/' + key] : false;
      log_((saved ? '  ✓ lead ' : '  ✗ NOT in dashboard yet ') + line + ' → source "' + src + '", name "' + (c.name || '?') + '", email "' + (c.email || '?') + '", phone "' + (c.phone || '?') + '"' + (ignoredKey_(ctx, key || '') ? ' (on the Not leads list)' : ''));
      n++;
    });
  });
  log_(n ? n + ' lead emails found. ✗ lines are added on the next sync (or tell us the subject/format if they stay ✗).' : 'No lead emails found in this mailbox in the last 30 days. Are the lead notifications sent to a different address?');
}

/** Looks again for the conversation of every lead that shows none (or little) in the dashboard, in this Gmail and in
 *  GoHighLevel, adds what it finds and logs what it found for each. Choose "checkConversations" above and click Run. */
function checkConversations() {
  var ctx = context_(), batch = { events: [], info: {} }, mine = {}; mine[ctx.mailbox] = 1;
  GmailApp.getAliases().forEach(function (a) { mine[lc_(a)] = 1; });
  var leads = fsQuery_('salesLeads', null, null, ['email', 'phone', 'name', 'messageCount', 'status']).filter(function (d) {
    return d.data.status !== 'notlead' && (+d.data.messageCount || 0) <= 1;
  });
  log_(leads.length + ' leads show no conversation. Looking in ' + ctx.mailbox + (ctx.ghlKey ? ' and GoHighLevel' : ' (GoHighLevel isn\'t set up on this mailbox)') + '…');
  leads.slice(0, 40).forEach(function (d) {
    if (ranFor_(ctx, 240e3)) return;
    var email = lc_(d.data.email), g = 0, before = batch.events.length;
    if (email) GmailApp.search('(from:' + email + ' OR to:' + email + ' OR cc:' + email + ') -in:chats -in:spam -in:trash -in:drafts', 0, 100).forEach(function (th) {
      th.getMessages().forEach(function (m) {
        if (m.isDraft() || leadSource_(ctx, m.getSubject()) !== null) return;
        var from = addr_(m.getFrom()), base = { id: 'gm_' + m.getId(), key: d.id, at: m.getDate().toISOString(), channel: 'gmail', auto: false, subject: String(m.getSubject() || '').slice(0, 150), mailbox: ctx.mailbox, snippet: snippet_(m.getPlainBody()) };
        if (from.email === email) { addEvent_(batch, ext_(base, { dir: 'in', kind: 'email', via: 'Gmail' }), {}); g++; }
        else if (mine[from.email] && addrs_(m.getTo() + ',' + m.getCc()).some(function (a) { return a.email === email; })) { addEvent_(batch, ext_(base, { id: outId_(ctx, mine, m, email), dir: 'out', kind: 'email' }), {}); g++; }
      });
    });
    var h = ctx.ghlKey && ctx.ghlLocation ? ghlHistory_(ctx, batch, d.id, email, d.data.phone) : null;
    log_('  ' + (d.data.name || d.id) + ' <' + (email || d.data.phone || d.id) + '>: Gmail ' + g + ' emails' + (h ? ' · GoHighLevel ' + h.messages + ' messages (' + (h.contacts ? h.contacts + ' contact found' : 'no contact found by email/phone') + ')' : '') + (batch.events.length === before ? ' → nothing found' : ''));
  });
  var r = save_(ctx, batch);
  log_('Saved: ' + r.msg + '. Refresh the dashboard. Leads still "nothing found" are probably talking from another email address or phone number.');
}

/** Stops the automatic checks. Run setup again to restart. */
function stop() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  log_('Stopped. Nothing will run until you run setup again.');
}

/** Clears the sync memory so the next run re-reads the last 30 days (nothing is double counted). */
function resetSync() {
  var p = PropertiesService.getScriptProperties();
  ['gmailSince', 'ghlSince', 'ghlContactsSince', 'leadSig', 'historyOffset', 'historyDone'].forEach(function (k) { p.deleteProperty(k); });
  log_('Reset. The next run rebuilds this mailbox from the last ' + CFG.backfillDays + ' days.');
}

// ======================= the sync =======================

function syncNow(why) {
  var reason = typeof why === 'string' ? why : 'daily';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { ok: true, summary: 'already running' };
  try {
    var ctx;
    try { ctx = context_(); } catch (e) { if (e.quota) { log_(e.message); return { ok: false, summary: e.message }; } throw e; }
    var status = { at: new Date().toISOString(), mailbox: ctx.mailbox, owner: ctx.owner, reason: reason };
    var res = {}, batch = { events: [], info: {} };
    // lead rules changed (or first run of this version): rebuild this mailbox's data from scratch
    var rebuilt = ctx.p.leadSig !== ctx.leadSig ? safe_(function () { return rebuild_(ctx); }) : null;
    if (!rebuilt || rebuilt.ok) {
      res.gmail = safe_(function () { return syncGmail_(ctx, batch); });
      var hist = safe_(function () { return historyLeads_(ctx, batch); });
      if (hist.msg) res.gmail.msg += ' · ' + hist.msg;
      var back = safe_(function () { return backfillLeads_(ctx, batch); });
      if (back.msg) res.gmail.msg += ' · ' + back.msg;
      res.ghl = (ctx.ghlKey && ctx.ghlLocation) ? safe_(function () { return syncGhl_(ctx, batch); }) : { ok: true, off: true, msg: 'not on this mailbox' };
    } else { res.gmail = rebuilt; res.ghl = { ok: true, off: true, msg: 'waiting' }; }
    var saved = safe_(function () { return save_(ctx, batch); });
    if (saved.ok && ctx.backfilled && ctx.backfilled.length) safe_(function () { markBackfilled_(ctx); return { ok: true }; });
    if (saved.ok && ctx.newLeadKeys && ctx.newLeadKeys.length) {
      var pend = []; try { pend = JSON.parse(ctx.props.getProperty ? (ctx.props.getProperty('pendingBackfill') || '[]') : '[]'); } catch (e) { pend = []; }
      ctx.props.setProperty('pendingBackfill', JSON.stringify(pend.concat(ctx.newLeadKeys).slice(-300)));
    }
    var cleaned = safe_(function () { return cleanNotLeads_(ctx); });
    if (cleaned.msg) saved.msg += ' · ' + cleaned.msg;
    var ai = ctx.aiKey ? safe_(function () { return staleSummaries_(ctx); }) : null;
    if (ai && ai.msg) saved.msg += ' · ' + ai.msg;
    var rec = safe_(function () { return recomputeLeads_(ctx); });
    if (rec.msg) saved.msg += ' · ' + rec.msg;
    // the dashboard's lead list: on the daily update and on Refresh; while catching up at most every 3 hours
    var idxAge = Date.now() - (+(ctx.props.getProperty ? ctx.props.getProperty('lastIndexAt') : ctx.p.lastIndexAt) || 0);
    if (reason !== 'catch-up' || idxAge > 3 * 36e5) { var ix = safe_(function () { return buildIndex_(ctx); }); if (ix.msg) saved.msg += ' · ' + ix.msg; }
    // cursors move only after everything is saved
    if (saved.ok) Object.keys(ctx.next).forEach(function (k) { ctx.props.setProperty(k, String(ctx.next[k])); });
    status.gmail = res.gmail; status.ghl = res.ghl; status.saved = saved;
    status.ok = res.gmail.ok && res.ghl.ok && saved.ok;
    if (rebuilt && rebuilt.msg) status.rebuilt = rebuilt.msg;
    status.leadEmails = ctx.diag;
    if (ctx.diag.found) res.gmail.msg += ' · ' + ctx.diag.found + ' lead emails' + (ctx.diag.unreadable ? ' (' + ctx.diag.unreadable + ' without email/phone)' : '');
    if (ctx.diag.toCheck) res.gmail.msg += ' · ' + ctx.diag.toCheck + ' possible leads to check';
    try { fsCommit_([{ update: { name: docName_('settings/performance'), fields: { syncs: toFs_(obj_(ctx.syncKey, status)) } }, updateMask: { fieldPaths: ['syncs.' + ctx.syncKey] } }]); } catch (e) { log_('Could not save status: ' + e.message); }
    // still catching up (history, older mail, per-lead look-backs)? checkRefresh keeps running it every 15 minutes until done
    var pendLeft = []; try { pendLeft = JSON.parse(ctx.props.getProperty ? (ctx.props.getProperty('pendingBackfill') || '[]') : '[]'); } catch (e) { pendLeft = []; }
    var more = /catching up|more next run|so far/.test(res.gmail.msg + ' ' + res.ghl.msg + ' ' + saved.msg) || !!rebuilt || pendLeft.length > 0 ||
      (ctx.props.getProperty ? ctx.props.getProperty('backfillScan') : ctx.p.backfillScan) !== ctx.btag;
    ctx.props.setProperty('needsMore', more ? '1' : '0');
    ctx.props.setProperty('lastSyncAt', String(ctx.started));
    status.catchingUp = more;
    try { fsCommit_([{ update: { name: docName_('settings/performance'), fields: { syncs: toFs_(obj_(ctx.syncKey, status)) } }, updateMask: { fieldPaths: ['syncs.' + ctx.syncKey] } }]); } catch (e) { /* status is best effort */ }
    var summary = 'Gmail: ' + res.gmail.msg + ' · GoHighLevel: ' + res.ghl.msg + ' · Saved: ' + saved.msg;
    log_(summary);
    return { ok: status.ok, summary: summary };
  } finally { lock.releaseLock(); }
}

function context_() {
  var props = PropertiesService.getScriptProperties(), p = props.getProperties();
  var mailbox = lc_(p.OWNER || Session.getEffectiveUser().getEmail());
  var s = fsGetMany_(['settings/performance'])['settings/performance'] || {}; // throws a clear message without database permission
  var boxes = Array.isArray(s.salesMailboxes) ? s.salesMailboxes : [];
  var mine = boxes.filter(function (b) { return lc_(b && b.email) === mailbox; })[0];
  var listed = !!mine || lc_(s.salesMailbox) === mailbox;
  var subjects = (Array.isArray(s.leadSubjects) && s.leadSubjects.length ? s.leadSubjects : []).map(function (x) { return String(x).trim(); }).filter(String);
  // "New lead" is always one of the phrases ("New lead from Meta!", "You have a new lead", "New Lead – Google Ads")
  CFG.leadSubjects.forEach(function (k) { if (!subjects.some(function (x) { return lc_(x) === lc_(k); })) subjects.push(k); });
  var mode = s.leadMode === 'all' ? 'all' : 'subjects';
  if (!p.leadStart) { p.leadStart = String(Date.now() - CFG.backfillDays * 864e5); props.setProperty('leadStart', p.leadStart); }
  var ctx = {
    props: props, p: p, mailbox: mailbox, owner: lc_((mine && mine.person) || mailbox), listed: listed,
    domain: mailbox.split('@')[1], syncKey: mailbox.replace(/[^a-z0-9]/g, '_'),
    started: Date.now(), leadStart: +p.leadStart, next: {}, btag: '', diag: { found: 0, unreadable: 0, recent: [] }, diagSeen: {},
    subjects: subjects, mode: mode, leadSig: 'v6|' + mode + '|' + subjects.map(lc_).sort().join('|'),
    ghlKey: (p.GHL_KEY || '').trim(), ghlLocation: (p.GHL_LOCATION_ID || '').trim(), aiKey: (p.ANTHROPIC_KEY || '').trim(), aiLeft: CFG.aiPerRun,
    ignore: (p.IGNORE || '').split(/[\s,;]+/).concat(Array.isArray(s.notLeads) ? s.notLeads : []).map(lc_).filter(String)
  };
  // "this mailbox has looked back for this lead" (per lead-rules version, and again once GoHighLevel is connected)
  ctx.btag = mailbox + '#' + hash_(ctx.leadSig + (ctx.ghlKey && ctx.ghlLocation ? '|ghl' : ''));
  return ctx;
}

function outOfTime_(ctx) { return Date.now() - ctx.started > CFG.maxRunMs; }

/** Removes everything this mailbox wrote and re-reads the last 30 days with the current rules. */
function rebuild_(ctx) {
  var ids = fsQueryIds_('salesEvents', 'mailbox', ctx.mailbox);
  // data written before mailboxes were tracked (version 1) has no mailbox field
  fsQuery_('salesEvents', 'owner', ctx.owner, ['mailbox', 'manual']).forEach(function (d) { if (!d.data.mailbox && !d.data.manual) ids.push(d.id); });
  var writes = ids.map(function (id) { return { delete: docName_('salesEvents/' + id) }; });
  fsCommit_(writes);
  var gone = 0;
  fsQuery_('salesLeads', 'owner', ctx.owner, ['status']).forEach(function (d) {
    if (d.data.status && d.data.status !== 'active') return; // a rep decided this lead's status: keep it
    if (!fsQueryIds_('salesEvents', 'leadKey', d.id).length) { fsCommit_([{ delete: docName_('salesLeads/' + d.id) }]); gone++; }
  });
  ['gmailSince', 'ghlSince', 'ghlContactsSince', 'historyOffset', 'historyDone', 'backfillCursor'].forEach(function (k) { delete ctx.p[k]; ctx.props.deleteProperty(k); });
  ctx.props.setProperty('leadSig', ctx.leadSig);
  return { ok: true, msg: ids.length ? 'rebuilt with the current lead rules (' + gone + ' old contacts removed)' : '' };
}

// ----- leads added by hand in the dashboard -----
function ranFor_(ctx, ms) { return Date.now() - ctx.started > ms; }

/** Every lead email ever received (not just the last 30 days), a page at a time until done. */
function historyLeads_(ctx, batch) {
  if (ctx.p.historyDone === ctx.leadSig) return { ok: true, msg: '' };
  var mine = {}; mine[ctx.mailbox] = 1;
  GmailApp.getAliases().forEach(function (a) { mine[lc_(a)] = 1; });
  var q = '(' + ctx.subjects.map(function (k) { return 'subject:"' + k.replace(/"/g, '') + '"'; }).join(' OR ') + ') -in:chats -in:spam -in:trash -in:drafts';
  var off = +ctx.p.historyOffset || 0, n = 0, done = false;
  while (!ranFor_(ctx, 150e3)) {
    var threads = GmailApp.search(q, off, 50);
    threads.forEach(function (th) {
      var msgs = th.getMessages(), threadStart = msgs[0].getDate().getTime();
      // the lead email and everything else in its conversation (replies to the client in the same thread)
      if (!msgs.some(function (m) { return leadSource_(ctx, m.getSubject()) !== null; })) return;
      msgs.forEach(function (m) { if (!m.isDraft() && gmailMessage_(ctx, batch, mine, m, threadStart)) n++; });
    });
    off += threads.length;
    if (threads.length < 50) { done = true; break; }
  }
  ctx.next.historyOffset = off;
  if (done) ctx.next.historyDone = ctx.leadSig;
  return { ok: true, msg: done ? 'all lead emails read (' + off + ' conversations)' : 'reading all past lead emails: ' + off + ' conversations so far' };
}

/** Each lead's whole conversation in this mailbox (any age) and in GoHighLevel: once per lead per mailbox. */
function backfillLeads_(ctx, batch) {
  var mine = {}; mine[ctx.mailbox] = 1;
  GmailApp.getAliases().forEach(function (a) { mine[lc_(a)] = 1; });
  // reading every lead costs a database read per lead, so: scan all leads (at most every 30 min) only until each one
  // has been looked back for; after that, only the new leads from recent runs
  var pending = []; try { pending = JSON.parse(ctx.p.pendingBackfill || '[]'); } catch (e) { pending = []; }
  // walk through the leads a page at a time (25 reads per run), not all of them every time
  var scanning = ctx.p.backfillScan !== ctx.btag, todo = [], pageEnd = null, pageFull = false;
  if (scanning) {
    var q = { from: [{ collectionId: 'salesLeads' }], select: { fields: ['backfillDone', 'email', 'phone', 'status'].map(function (f) { return { fieldPath: f }; }) },
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }], limit: 25 };
    if (ctx.p.backfillCursor) q.startAt = { values: [{ referenceValue: docName_('salesLeads/' + ctx.p.backfillCursor) }], before: false };
    var page = fsRun_(q, 'salesLeads');
    pageEnd = page.length ? page[page.length - 1].id : null; pageFull = page.length === 25;
    todo = page.filter(function (d) { return (d.data.backfillDone || []).indexOf(ctx.btag) < 0 && d.data.status !== 'notlead'; });
  } else if (pending.length) {
    var got = fsGetMany_(pending.slice(0, 25).map(function (k) { return 'salesLeads/' + k; }));
    todo = Object.keys(got).map(function (p) { return { id: p.split('/')[1], data: got[p] }; }).filter(function (d) { return (d.data.backfillDone || []).indexOf(ctx.btag) < 0; });
    ctx.props.setProperty('pendingBackfill', JSON.stringify(pending.slice(25)));
  }
  var n = 0; ctx.backfilled = [];
  todo.forEach(function (d) {
    if (ranFor_(ctx, 210e3)) return;
    var email = lc_(d.data.email);
    if (email && !ignoredKey_(ctx, email)) {
      GmailApp.search('(from:' + email + ' OR to:' + email + ' OR cc:' + email + ') -in:chats -in:spam -in:trash -in:drafts', 0, 100).forEach(function (th) {
        th.getMessages().forEach(function (m) {
          if (m.isDraft() || leadSource_(ctx, m.getSubject()) !== null) return; // lead emails are handled by the history pass
          var from = addr_(m.getFrom()), at = m.getDate().toISOString(), subject = String(m.getSubject() || '').slice(0, 150);
          var base = { id: 'gm_' + m.getId(), key: d.id, at: at, channel: 'gmail', auto: false, subject: subject, mailbox: ctx.mailbox, snippet: snippet_(m.getPlainBody()) };
          if (from.email === email) { addEvent_(batch, ext_(base, { dir: 'in', kind: 'email', via: 'Gmail' }), {}); n++; }
          else if (mine[from.email] && addrs_(m.getTo() + ',' + m.getCc()).some(function (a) { return a.email === email; })) { addEvent_(batch, ext_(base, { id: outId_(ctx, mine, m, email), dir: 'out', kind: 'email' }), {}); n++; }
        });
      });
    }
    // GoHighLevel: the contact's whole SMS/email history (best effort)
    if (ctx.ghlKey && ctx.ghlLocation && (email || d.data.phone)) n += ghlHistory_(ctx, batch, d.id, email, d.data.phone).messages;
    ctx.backfilled.push(d.id);
  });
  // move the page cursor on only when every lead on this page was handled (otherwise the same page again next run)
  if (scanning && ctx.backfilled.length === todo.length) {
    if (pageFull) ctx.props.setProperty('backfillCursor', pageEnd);
    else { ctx.props.setProperty('backfillScan', ctx.btag); ctx.props.deleteProperty('backfillCursor'); }
  }
  return { ok: true, msg: ctx.backfilled.length ? 'full history for ' + ctx.backfilled.length + ' leads (' + n + ' messages)' + (scanning ? ', more next run' : '') : '' };
}
/** A lead's whole GoHighLevel history: finds the contact(s) by email and by phone. */
function ghlHistory_(ctx, batch, key, email, phone) {
  var loc = encodeURIComponent(ctx.ghlLocation), ids = {}, n = 0, convs = 0;
  var find = function (q) { try { var r = ghl_(ctx, 'get', '/contacts/search/duplicate?locationId=' + loc + q); if (r && r.contact && r.contact.id) ids[r.contact.id] = 1; } catch (e) { log_('GoHighLevel contact lookup: ' + e.message); } };
  if (email) find('&email=' + encodeURIComponent(email));
  var pk = phoneKey_(phone);
  if (pk) find('&number=' + encodeURIComponent(pk));
  Object.keys(ids).forEach(function (cid) {
    try {
      (ghl_(ctx, 'get', '/conversations/search?locationId=' + loc + '&contactId=' + encodeURIComponent(cid)).conversations || []).forEach(function (cv) {
        convs++; n += ghlMessages_(ctx, batch, cv.id, { key: key }, 0);
      });
    } catch (e) { log_('GoHighLevel conversations: ' + e.message); }
  });
  return { contacts: Object.keys(ids).length, conversations: convs, messages: n };
}

function markBackfilled_(ctx) {
  fsCommit_(ctx.backfilled.map(function (k) {
    return { update: { name: docName_('salesLeads/' + k), fields: {} }, updateMask: { fieldPaths: [] }, currentDocument: { exists: true },
      updateTransforms: [{ fieldPath: 'backfillDone', appendMissingElements: { values: [{ stringValue: ctx.btag }] } }] };
  }));
}

// ----- not leads (suppliers, team on other addresses…) -----
function ignoredKey_(ctx, key) {
  key = lc_(key);
  if (key.indexOf('@') > 0) return skipAddr_(ctx, key);
  return ctx.ignore.indexOf(key) >= 0;
}

/** When the list changes, remove leads (and their messages) that are now on it. */
function cleanNotLeads_(ctx) {
  var sig = ctx.ignore.slice().sort().join(',');
  if (ctx.p.notLeadsSig === sig) return { ok: true, msg: '' };
  var keys = fsQueryIds_('salesLeads').filter(function (k) { return ignoredKey_(ctx, k); });
  var writes = [];
  keys.forEach(function (k) {
    writes.push({ delete: docName_('salesLeads/' + k) });
    fsQueryIds_('salesEvents', 'leadKey', k).forEach(function (id) { writes.push({ delete: docName_('salesEvents/' + id) }); });
  });
  fsCommit_(writes);
  ctx.props.setProperty('notLeadsSig', sig);
  return { ok: true, msg: keys.length ? 'removed ' + keys.length + ' not-a-lead contacts' : '' };
}

// ----- Gmail -----
function syncGmail_(ctx, batch) {
  var since = +ctx.p.gmailSince || ctx.leadStart, runStart = Date.now();
  var mine = {}; mine[ctx.mailbox] = 1;
  GmailApp.getAliases().forEach(function (a) { mine[lc_(a)] = 1; });
  var n = 0, done = true, from = since, skip = ' -in:chats -in:spam -in:trash -in:drafts' + (ctx.mode === 'all' ? ' -category:social -category:forums' : '');
  // still catching up on older mail (first run, or a rebuild)? Read the last 2 days first, so new leads show up now
  var behind = since < runStart - 864e5;
  if (behind) {
    var recentFrom = runStart - 2 * 864e5;
    GmailApp.search('after:' + Math.floor(recentFrom / 1000) + skip, 0, 200).forEach(function (th) {
      if (outOfTime_(ctx)) return;
      var msgs = th.getMessages(), threadStart = msgs[0].getDate().getTime();
      msgs.forEach(function (m) { if (m.getDate().getTime() >= recentFrom && !m.isDraft() && gmailMessage_(ctx, batch, mine, m, threadStart)) n++; });
    });
  }
  // then work forward in 3-day windows, so a big first run can finish over a few runs without losing its place
  while (done && from < runStart) {
    var to = Math.min(runStart, from + 3 * 864e5);
    var q = 'after:' + Math.floor(from / 1000 - 3600) + ' before:' + Math.ceil(to / 1000 + 60) + skip;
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
  var upTo = done ? runStart : (+ctx.next.gmailSince || since);
  return { ok: true, count: n, msg: n + ' emails' + (done ? '' : ' (catching up: older mail read up to ' + Utilities.formatDate(new Date(upTo), 'America/Toronto', 'MMM d') + '; the last 2 days are already in)') };
}

/** "New lead from Meta!" → "Meta". Returns null when the subject isn't a lead email. */
function leadSource_(ctx, subject) {
  var s = String(subject || '');
  for (var i = 0; i < ctx.subjects.length; i++) {
    var k = ctx.subjects[i], at = s.toLowerCase().indexOf(k.toLowerCase());
    if (at < 0) continue;
    var rest = s.slice(at + k.length).replace(/^[\s:–—-]+/, '').replace(/^(from|via|on|through|by)\s+/i, '').replace(/[\s!.?]+$/, '');
    return (rest || k).slice(0, 60);
  }
  return null;
}

function gmailMessage_(ctx, batch, mine, m, threadStart) {
  var from = addr_(m.getFrom()), at = m.getDate().toISOString(), subject = String(m.getSubject() || '').slice(0, 150);
  var base = { at: at, channel: 'gmail', auto: false, subject: subject, mailbox: ctx.mailbox };
  // 1) a lead email ("New lead from Paid Search!"): the lead's details are in the body
  var src = leadSource_(ctx, subject);
  if (src !== null) {
    var lead = parseLead_(ctx, mine, m.getPlainBody(), m.getReplyTo());
    var key = lead.email || phoneKey_(lead.phone);
    if (!key && /^\s*(re|fw|fwd|aw)\s*:/i.test(subject)) return false; // a reply/forward without the form isn't a new lead
    // source: the form's "Source" field (facebook, google…), else the subject ("New lead from Meta"), else the campaign
    var fromSubject = ctx.subjects.some(function (k) { return lc_(k) === lc_(src); }) ? '' : src;
    lead.source = cap_(lead.sourceField) || fromSubject || lead.campaign || 'Lead email';
    src = lead.source;
    var firstTime = !ctx.diagSeen[m.getId()]; ctx.diagSeen[m.getId()] = 1;
    if (firstTime) ctx.diag.found++;
    if (!key) { if (firstTime) ctx.diag.unreadable++; key = 'gmail-' + m.getId(); lead.name = lead.name || 'Lead (details not found in the email)'; }
    if (firstTime && ctx.diag.recent.length < 8) ctx.diag.recent.push(at.slice(0, 16) + ' · ' + subject.slice(0, 60) + (lead.email || lead.phone ? '' : ' · no email/phone found'));
    addEvent_(batch, ext_(base, { id: 'gm_' + m.getId(), key: key, dir: 'in', kind: 'form', via: src, campaign: lead.campaign || '', details: lead.details, creates: true }), lead);
    return true;
  }
  // 2) sent from this mailbox: a follow-up to each outside recipient (To and CC); only the ones who are leads are kept
  if (mine[from.email]) {
    var to = addrs_(m.getTo() + ',' + m.getCc()).filter(function (a) { return !mine[a.email] && !skipAddr_(ctx, a.email); });
    if (!to.length) return false;
    var sn = snippet_(m.getPlainBody()), seenTo = {};
    to.forEach(function (a) {
      if (seenTo[a.email]) return; seenTo[a.email] = 1;
      addEvent_(batch, ext_(base, { id: outId_(ctx, mine, m, a.email), key: a.email, dir: 'out', kind: 'email', snippet: sn, before: threadStart < ctx.leadStart }),
        { name: a.name, email: a.email });
    });
    return true;
  }
  // 3) received: a reply from a lead (or, in "any new sender" mode, a new lead)
  var isAuto = automated_(from.email, m);
  // anything else that looks like a new enquiry goes to "To check" in the dashboard (a rep confirms it's a lead)
  if (ctx.mode !== 'all') {
    var cand = candidate_(ctx, mine, m, from, subject, isAuto, threadStart);
    if (cand) {
      addEvent_(batch, ext_(base, { id: 'gm_' + m.getId(), key: cand.email || phoneKey_(cand.phone), dir: 'in', kind: 'form', via: cand.source, details: cand.details, creates: true, candidate: true }), cand);
      ctx.diag.toCheck = (ctx.diag.toCheck || 0) + 1;
      return true;
    }
  }
  if (isAuto) {
    if (ctx.mode !== 'all') return false;
    var form = formLead_(ctx, mine, m);
    if (!form) return false;
    form.source = 'Website form';
    addEvent_(batch, ext_(base, { id: 'gm_' + m.getId(), key: form.email || phoneKey_(form.phone), dir: 'in', kind: 'form', via: 'Website form', details: form.details, creates: true }), form);
    return true;
  }
  if (skipAddr_(ctx, from.email)) return false;
  addEvent_(batch, ext_(base, { id: 'gm_' + m.getId(), key: from.email, dir: 'in', kind: 'email', via: 'Gmail', snippet: snippet_(m.getPlainBody()),
    creates: ctx.mode === 'all', before: threadStart < ctx.leadStart }), { name: from.name, email: from.email, source: 'Email' });
  return true;
}

// Words that suggest a new enquiry (for the "To check" list; lead emails are matched by their subject phrase)
var ENQUIRY_RE = /\b(lead|enquir\w*|inquir\w*|quote|quotation|pricing|prices?|price list|estimate|interested in|looking for|request(ing)? (a |for |more )?(quote|info|information|pricing|prices|catalog\w*|samples?)|catalog(ue)? request|bulk order|custom (order|print\w*)|branded)\b/i;
var FORM_SUBJECT_RE = /form|submission|enquir|inquir|contact|quote|lead|request|message from/i;
/** A possible new lead that isn't a lead email: a first message from someone new asking about products/prices,
 *  or a website form notification. Returns the contact, or null. */
function candidate_(ctx, mine, m, from, subject, isAuto, threadStart) {
  if (/^\s*(re|fw|fwd|aw)\s*:/i.test(subject)) return null;               // replies/forwards aren't new enquiries
  if (Math.abs(m.getDate().getTime() - threadStart) > 60e3) return null;    // only the first message of a conversation
  if (isAuto) {
    if (!FORM_SUBJECT_RE.test(subject)) return null;                        // newsletters, receipts, notifications
    var f = parseLead_(ctx, mine, m.getPlainBody(), m.getReplyTo());
    if (!(f.email || phoneKey_(f.phone))) return null;
    f.source = 'Website form'; return f;
  }
  if (skipAddr_(ctx, from.email) || mine[from.email]) return null;
  var text = subject + '\n' + String(m.getPlainBody() || '').slice(0, 1500);
  if (!ENQUIRY_RE.test(text)) return null;
  // people we've written with before (suppliers, existing clients) aren't new leads
  try { if (GmailApp.search('(from:' + from.email + ' OR to:' + from.email + ') before:' + Math.floor(m.getDate().getTime() / 1000 - 60), 0, 1).length) return null; } catch (e) { /* best effort */ }
  return { name: from.name, email: from.email, phone: '', company: '', source: 'Direct email', details: (subject ? 'Subject: ' + subject + '\n' : '') + snippet_(m.getPlainBody()) };
}

/** The id of a sent email's event for one recipient: the first outside recipient gets gm_<id>, the others gm_<id>_<hash>,
 *  so the regular sync, the history look-back and the repair all save the same email under the same id. */
function outId_(ctx, mine, m, email) {
  var to = addrs_(m.getTo() + ',' + m.getCc()).filter(function (a) { return !mine[a.email] && !skipAddr_(ctx, a.email); });
  return 'gm_' + m.getId() + (to.length && to[0].email !== email ? '_' + hash_(email) : '');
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

/** "Any new sender" mode only: a website form notification found by its subject. */
function formLead_(ctx, mine, m) {
  if (!/form|enquir|inquir|quote|contact|submission|request|lead|message from/i.test(String(m.getSubject() || ''))) return null;
  var c = parseLead_(ctx, mine, m.getPlainBody(), m.getReplyTo());
  return (c.email || phoneKey_(c.phone)) ? c : null;
}

var LABELS = {
  first: /^(first\s*name|given\s*name)$/i, last: /^(last\s*name|surname|family\s*name)$/i,
  name: /^((full|your|contact|client|customer|lead)\s*)?name$/i,
  email: /^((your|contact|client|customer|lead)\s*)?e-?mail(\s*address)?$/i,
  phone: /^((your|contact|client|customer|lead)\s*)?(phone(\s*number)?|mobile(\s*number)?|cell(\s*phone)?|tel(ephone)?|whatsapp)$/i,
  company: /^(company(\s*name)?|business(\s*name)?|organi[sz]ation|school|employer)$/i,
  source: /^((lead|traffic)\s*)?source$|^platform$|^utm[_ ]?source$/i,
  campaign: /^(campaign(\s*name)?|ad(\s*name)?|form(\s*name)?|utm[_ ]?campaign)$/i
};
/** Reads "Label: value" (or "Label" then the value on the next line) pairs from a lead email. */
function parseLead_(ctx, mine, body, replyTo) {
  body = String(body || '').replace(/\r/g, '').slice(0, 8000);
  var lines = body.split('\n').map(function (x) { return x.replace(/[*_]+/g, '').trim(); });
  var pairs = [];
  for (var i = 0; i < lines.length; i++) {
    var ln = lines[i], mm = ln.match(/^([A-Za-z][A-Za-z0-9 /&()'?.-]{0,40}?)\s*[:\t]\s*(.+)$/);
    if (mm && !/^https?$/i.test(mm[1])) { pairs.push([mm[1].trim(), mm[2].trim()]); continue; }
    var lab = ln.replace(/:$/, '');
    if (lab && lab.length <= 40 && isLabel_(lab)) {
      for (var j = i + 1; j < lines.length && j <= i + 2; j++) if (lines[j]) { pairs.push([lab, lines[j]]); i = j; break; }
    }
  }
  var c = { name: '', email: '', phone: '', company: '' }, first = '', last = '', extra = [];
  pairs.forEach(function (p) {
    var k = p[0], v = p[1].slice(0, 300);
    if (LABELS.first.test(k)) first = first || v;
    else if (LABELS.last.test(k)) last = last || v;
    else if (LABELS.name.test(k)) c.name = c.name || v;
    else if (LABELS.email.test(k)) c.email = c.email || lc_((v.match(/[^\s<>,;"]+@[^\s<>,;"]+\.[a-z]{2,}/i) || [''])[0]);
    else if (LABELS.phone.test(k)) c.phone = c.phone || (v.match(/[+(\d][\d\s().-]{6,}/) || [''])[0].trim();
    else if (LABELS.company.test(k)) c.company = c.company || v;
    else {
      if (LABELS.source.test(k)) c.sourceField = c.sourceField || v.slice(0, 60);
      if (LABELS.campaign.test(k)) c.campaign = c.campaign || v.slice(0, 80);
      if (!/^(date|time|sent|from|to|subject|cc|page|url|ip|user agent|submitted)$/i.test(k)) extra.push(k + ': ' + v);
    }
  });
  if (!c.name && (first || last)) c.name = (first + ' ' + last).trim();
  // "A new lead comes from Holiday Campaigns" → campaign
  if (!c.campaign) { var cm = body.match(/new lead\s+(?:comes?|came|has come|is)?\s*from\s+([^.!\n]{2,80})/i); if (cm) c.campaign = cm[1].trim(); }
  if (c.campaign && !extra.some(function (x) { return /^campaign/i.test(x); })) extra.unshift('Campaign: ' + c.campaign);
  var bad = function (e) { return !e || mine[e] || AUTO_RE.test(e) || skipAddr_(ctx, e); };
  if (bad(c.email)) c.email = '';
  var rt = addrs_(replyTo || '')[0];
  if (!c.email && rt && !bad(rt.email)) { c.email = rt.email; c.name = c.name || rt.name; }
  if (!c.email) {
    var all = body.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
    for (var a = 0; a < all.length; a++) { var e = lc_(all[a]); if (!bad(e)) { c.email = e; break; } }
  }
  if (!c.phone) { var ph = body.match(/(?:phone|tel|mobile|cell)[^\n\d+(]{0,20}([+(\d][\d\s().-]{6,})/i); if (ph) c.phone = ph[1].trim(); }
  c.details = (extra.length ? extra.join('\n') : body.replace(/\n{3,}/g, '\n\n').trim()).slice(0, 1200);
  return c;
}
function isLabel_(s) { for (var k in LABELS) if (LABELS[k].test(s)) return true; return /^(message|comments?|details|notes|product|products|quantity|budget|event date|in-?hands date|what .{0,30}\?)$/i.test(s); }

/** The new text of an email or SMS: quoted replies and signatures cut off. */
function snippet_(text) {
  var t = String(text || '').replace(/\r/g, '').replace(/<[^>]+>/g, ' ');
  var cut = t.search(/\n\s*(On .{4,200}wrote:|-{2,}\s*Original Message|From:\s|Sent from my |_{5,})/i);
  if (cut > 0) t = t.slice(0, cut);
  return t.split('\n').filter(function (l) { return !/^\s*>/.test(l); }).join(' ').replace(/\s+/g, ' ').trim().slice(0, 300);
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
  var loc = encodeURIComponent(ctx.ghlLocation), runStart = Date.now(), done = true, nMsg = 0;
  var base = { channel: 'ghl', mailbox: ctx.mailbox };
  // GoHighLevel never creates a lead (leads come only from the lead emails in Gmail, or are added by hand);
  // its SMS and emails are added to the lead with the same email or phone.
  // conversations with new messages: SMS and email, manual and automated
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
  if (done) ctx.next.ghlSince = runStart;
  return { ok: true, count: nMsg, msg: nMsg + ' messages' + (done ? '' : ' (more next run)') };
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
      var subj = (m.meta && m.meta.email && m.meta.email.subject) || '';
      addEvent_(batch, { id: 'ghl_' + m.id, key: info.key, at: new Date(at).toISOString(), channel: 'ghl', dir: dir, kind: kind, auto: auto, mailbox: ctx.mailbox,
        subject: String(subj).slice(0, 150), snippet: snippet_(m.body), via: kind === 'sms' ? 'GHL SMS' : 'GHL email' }, info);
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
function addEvent_(batch, ev, contact) {
  if (!ev.key) return;
  ev.key = String(ev.key).toLowerCase();
  if (!ev.before) delete ev.before;
  batch.events.push(ev);
  var cur = batch.info[ev.key] || (batch.info[ev.key] = {});
  ['name', 'email', 'phone', 'company', 'source'].forEach(function (f) { if (!cur[f] && contact && contact[f]) cur[f] = String(contact[f]).slice(0, 150); });
}

function save_(ctx, batch) {
  if (!batch.events.length) return { ok: true, msg: 'nothing new' };
  // 1) drop events already saved (runs overlap on purpose, so this keeps counts exact) and not-leads
  var seen = {}, evs = batch.events.filter(function (e) { if (seen[e.id] || ignoredKey_(ctx, e.key)) return false; seen[e.id] = 1; return true; });
  if (!evs.length) return { ok: true, msg: 'nothing new' };
  // 2) match each message to its lead by email or phone: a GoHighLevel contact may have another email, or only a phone
  var initKeys = Object.keys(evs.reduce(function (o, e) { o[e.key] = 1; return o; }, {}));
  var have = fsGetMany_(initKeys.map(function (k) { return 'salesLeads/' + k; })), alias = {};
  // phone → lead, only for real leads (existing ones, or new ones from a lead email in this run)
  var isLeadKey = function (k) { return !!have['salesLeads/' + k] || evs.some(function (e) { return e.key === k && e.creates; }); };
  var byPhone = {};
  initKeys.forEach(function (k) { var pk = phoneKey_((batch.info[k] || {}).phone) || (k.charAt(0) === '+' ? k : ''); if (k.indexOf('@') > 0 && pk && isLeadKey(k)) byPhone[pk] = k; });
  initKeys.forEach(function (k) {
    if (isLeadKey(k)) return;
    // look-ups cost database reads: only for GoHighLevel contacts (Gmail messages match by their email address)
    if (!evs.some(function (e) { return e.key === k && e.channel === 'ghl'; })) return;
    var info = batch.info[k] || {}, pk = k.charAt(0) === '+' ? k : phoneKey_(info.phone), hit = '';
    if (pk) hit = byPhone[pk] || fsQueryIds_('salesLeads', 'phoneKey', pk)[0] || '';
    if (!hit && k.indexOf('@') > 0) hit = fsQueryIds_('salesLeads', 'email', k).filter(function (x) { return x !== k; })[0] || '';
    if (hit && hit !== k) {
      alias[k] = hit;
      var into = batch.info[hit] || (batch.info[hit] = {});
      ['name', 'phone', 'company'].forEach(function (f) { if (!into[f] && info[f]) into[f] = info[f]; });
    }
  });
  evs.forEach(function (e) { if (alias[e.key]) e.key = alias[e.key]; });
  // 3) current leads; in "lead emails" mode, messages with people who aren't leads are dropped
  var keys = Object.keys(evs.reduce(function (o, e) { o[e.key] = 1; return o; }, {}));
  var leads = {};
  keys.forEach(function (k) { if (have['salesLeads/' + k]) leads['salesLeads/' + k] = have['salesLeads/' + k]; });
  var more = fsGetMany_(keys.filter(function (k) { return initKeys.indexOf(k) < 0; }).map(function (k) { return 'salesLeads/' + k; }));
  Object.keys(more).forEach(function (p) { leads[p] = more[p]; });
  // keep only messages that belong to a lead (or start one), then skip those already saved
  evs = evs.filter(function (e) { return leads['salesLeads/' + e.key] || evs.some(function (x) { return x.key === e.key && x.creates; }); });
  if (!evs.length) return { ok: true, msg: 'nothing new' };
  var existing = fsGetMany_(evs.map(function (e) { return 'salesEvents/' + e.id; }));
  evs = evs.filter(function (e) { return !existing['salesEvents/' + e.id]; });
  if (!evs.length) return { ok: true, msg: 'nothing new' };
  keys = Object.keys(evs.reduce(function (o, e) { o[e.key] = 1; return o; }, {}));
  var writes = [], newLeads = 0, used = 0;
  keys.forEach(function (k) {
    var lead = leads['salesLeads/' + k], mineEv = evs.filter(function (e) { return e.key === k; });
    if (!lead && !mineEv.some(function (e) { return e.creates; })) return;
    var old = lead ? fsQueryEvents_(k) : [];
    var info = batch.info[k] || {};
    var base = lead || { owner: ctx.owner, knownBefore: ctx.mode === 'all' && !mineEv.some(function (e) { return e.kind === 'form'; }) && knownBefore_(ctx, info.email, mineEv) };
    if (!lead) { newLeads++; (ctx.newLeadKeys = ctx.newLeadKeys || []).push(k); }
    var r = rollup_(ctx, base, info, old, mineEv);
    summarize_(ctx, r.lead, old.concat(mineEv));
    delete r.lead.backfillDone; // only ever appended to (markBackfilled_), so two mailboxes can't overwrite each other
    ['status', 'statusAt', 'statusBy', 'statusNote', 'statusUntil', 'statusDay'].forEach(function (f) { delete r.lead[f]; }); // set by the rep in the dashboard
    // a possible lead (not from a lead email) waits in "To check" until a rep confirms it; a later lead email confirms it
    var realLead = mineEv.some(function (e) { return e.creates && !e.candidate; }) || old.some(function (e) { return e.kind === 'form' && !e.candidate; });
    if (!lead && !realLead) { r.lead.status = 'review'; r.lead.statusAt = r.lead.updatedAt; r.lead.statusBy = 'sales-sync'; }
    else if (lead && lead.status === 'review' && realLead) { r.lead.status = 'active'; r.lead.statusAt = r.lead.updatedAt; r.lead.statusBy = 'sales-sync'; }
    writes.push({ update: { name: docName_('salesLeads/' + k), fields: toFs_(r.lead).mapValue.fields }, updateMask: { fieldPaths: Object.keys(r.lead) } });
    r.events.forEach(function (e) {
      var doc = { owner: ctx.owner, mailbox: e.mailbox || ctx.mailbox, leadKey: k, at: e.at, channel: e.channel, dir: e.dir, kind: e.kind, auto: !!e.auto,
        firstContact: !!e.firstContact, subject: e.subject || '', via: e.via || '', snippet: e.snippet || '' };
      if (e.details) doc.details = e.details;
      if (e.campaign) doc.campaign = e.campaign;
      if (e.candidate) doc.candidate = true;
      if (e.before) doc.before = true;
      writes.push({ update: { name: docName_('salesEvents/' + e.id), fields: toFs_(doc).mapValue.fields } });
      used++;
    });
  });
  fsCommit_(writes);
  return { ok: true, msg: used + ' messages, ' + newLeads + ' new leads' };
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
  ['name', 'email', 'phone', 'company'].forEach(function (f) { if (!lead[f] && info[f]) lead[f] = info[f]; });
  lead.owner = lead.owner || ctx.owner;
  var all = oldEvents.map(function (e) { return { e: e, old: true }; }).concat(newEvents.map(function (e) { return { e: e, old: false }; }));
  all.sort(function (a, b) { return a.e.at < b.e.at ? -1 : a.e.at > b.e.at ? 1 : 0; });
  var form = null, firstIn = null, firstOut = null, lastIn = null, lastInVia = '', lastOut = null, lastOutVia = '', lastAuto = null, lastReply = null;
  var outs = [], autos = 0, replies = 0;
  all.forEach(function (x) { if (!form && x.e.dir === 'in' && x.e.kind === 'form') form = x.e; });
  var regAt = form ? form.at : null;
  all.forEach(function (x) {
    var e = x.e;
    if (e.dir === 'in') {
      if (e.kind === 'form') { if (!x.old) e.firstContact = e === form; lastIn = e.at; lastInVia = e.via || 'Form'; return; }
      if (regAt && e.at < regAt) { if (!x.old) e.firstContact = false; return; } // before the lead registered: history only
      var isFirst = !regAt && !lead.knownBefore && !firstIn;
      if (isFirst) firstIn = e.at; else { replies++; lastReply = e.at; }
      if (!x.old) e.firstContact = isFirst;
      lastIn = e.at; lastInVia = e.via || (e.channel === 'ghl' ? (e.kind === 'sms' ? 'GHL SMS' : 'GHL email') : 'Gmail');
    } else if (e.dir === 'out') {
      if (!x.old) e.firstContact = !regAt && !firstIn && !lastOut && !lastAuto && !lastIn;
      // GoHighLevel's welcome SMS/email around the time a lead registers (-5/+10 min) is automatic, even if GHL shows a user on it
      if (e.channel === 'ghl' && regAt && !e.auto) { var dt = Date.parse(e.at) - Date.parse(regAt); if (dt >= -5 * 60e3 && dt <= 10 * 60e3) e.auto = true; }
      if (regAt && e.at < regAt) return; // before the lead registered: history only
      if (e.auto) { lastAuto = e.at; autos++; return; }
      outs.push(e.at); lastOut = e.at; lastOutVia = e.kind === 'sms' ? 'SMS' : 'Email';
      if (!firstOut && (!(regAt || firstIn) || e.at >= (regAt || firstIn))) firstOut = e.at;
    }
  });
  var start = regAt || firstIn || '';
  lead.source = (form && form.via) || lead.source || info.source || '';
  lead.details = (form && form.details) || lead.details || '';
  lead.campaign = (form && form.campaign) || lead.campaign || '';
  lead.registeredAt = regAt || '';
  lead.firstInAt = start;                 // the lead "came in" (lead email, form, or first message)
  lead.firstOutAt = firstOut || '';       // first email/SMS sent by hand
  lead.firstResponseAt = start && firstOut ? firstOut : '';
  lead.lastOutAt = lastOut || '';
  lead.lastOutVia = lastOutVia;
  lead.lastInAt = lastIn || '';
  lead.lastInVia = lastInVia;
  lead.lastReplyAt = lastReply || '';
  lead.replies = replies;
  lead.followups = outs.length;
  lead.outAt = outs.slice(-60);           // for the follow-up schedule
  lead.autoCount = autos;
  lead.lastAutoAt = lastAuto || '';
  lead.messageCount = all.length;
  // the last real activity (registration or any message), used by the dashboard to load recent leads only
  lead.lastActivityAt = [start, lastIn, lastOut, lastAuto].filter(Boolean).sort().pop() || '';
  // conversation summary for the dashboard's lead list: channels, latest message, response times, messages sent
  var chOf = function (e) { return e.channel === 'ghl' ? (e.kind === 'sms' ? 'GHL SMS' : 'GHL email') : e.channel === 'gmail' ? 'Gmail' : ''; };
  var chans = {}, latest = null, lastInCh = '', lastOutCh = '', resp = [], pend = null, sent = [], sawIn = false;
  all.forEach(function (x) {
    var e = x.e, c = chOf(e);
    if (e.kind === 'form') { if (e === form && !pend) pend = ['first', e.at, '', '', '']; return; }
    if (c) chans[c] = (chans[c] || 0) + 1;
    if (!e.auto) latest = { at: e.at, dir: e.dir, ch: c, by: e.dir === 'out' ? (e.owner || lead.owner || '') : '', text: String(e.snippet || e.subject || '').slice(0, 140) };
    if (regAt && e.at < regAt) return;
    if (e.dir === 'in') { lastInCh = c; if (!pend) pend = [!form && !sawIn ? 'first' : 'reply', e.at, '', c, '']; sawIn = true; }
    else if (e.dir === 'out') {
      sent.push(e.at + '|' + c + '|' + (e.auto ? 'a' : 'm'));
      if (e.auto) return;
      lastOutCh = c;
      if (pend) { pend[2] = e.at; pend[4] = c; resp.push(pend); pend = null; }
    }
  });
  if (pend) resp.push(pend);
  if (!form && start && !resp.some(function (r) { return r[0] === 'first'; })) resp.unshift(['first', start, firstOut || '', '', '']);
  lead.channels = chans;
  lead.latest = latest || {};
  lead.lastInCh = lastInCh;
  lead.lastOutCh = lastOutCh;
  lead.responses = resp.slice(-12).map(function (r) { return r.join('|'); });
  lead.sent = sent.slice(-40);
  lead.sumV = 1;
  lead.phoneKey = phoneKey_(lead.phone);
  // the client wrote last (or registered and hasn't been answered yet)
  lead.needsReply = !!(lastIn && (!lastOut || lastIn > lastOut));
  lead.updatedAt = new Date().toISOString();
  ['name', 'email', 'phone', 'company'].forEach(function (f) { if (lead[f] == null) lead[f] = ''; });
  lead.knownBefore = !!lead.knownBefore;
  return { lead: lead, events: newEvents };
}

// ----- AI summary of the conversation (optional: ANTHROPIC_KEY) -----
/** Sets lead.summary from the conversation; marks it stale when this run has no budget left. */
function summarize_(ctx, lead, events) {
  if (!ctx.aiKey) return;
  if (ctx.aiLeft <= 0 || outOfTime_(ctx)) { lead.summaryStale = true; return; }
  ctx.aiLeft--;
  var text = aiSummary_(ctx, lead, events);
  if (text) { lead.summary = text; lead.summaryAt = new Date().toISOString(); lead.summaryStale = false; } else lead.summaryStale = true;
}

function aiSummary_(ctx, lead, events) {
  var evs = events.slice().sort(function (a, b) { return a.at < b.at ? -1 : 1; }).slice(-30);
  var lines = evs.map(function (e) {
    var who = e.dir === 'in' ? (e.kind === 'form' ? 'LEAD REGISTERED (' + (e.via || 'form') + ')' : 'CLIENT') : (e.auto ? 'AUTOMATED MESSAGE' : 'OUR SALES REP');
    var body = e.kind === 'form' ? (e.details || '') : (e.snippet || e.subject || '');
    return e.at.slice(0, 10) + ' · ' + who + ' · ' + (e.kind === 'sms' ? 'SMS' : e.kind === 'form' ? 'form' : 'email') + (e.subject && e.kind !== 'form' ? ' · "' + e.subject + '"' : '') + '\n' + String(body).slice(0, 400);
  });
  var prompt = 'Lead: ' + (lead.name || '') + ' ' + (lead.company ? '(' + lead.company + ')' : '') + ', source: ' + (lead.source || 'unknown') + '\n\nConversation so far, oldest first:\n\n' + lines.join('\n\n');
  try {
    var r = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
      method: 'post', muteHttpExceptions: true, contentType: 'application/json',
      headers: { 'x-api-key': ctx.aiKey, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
      payload: JSON.stringify({
        model: CFG.aiModel, max_tokens: 2000, output_config: { effort: 'low' }, fallbacks: 'default',
        system: 'You write the context note a sales rep at a promotional products company reads before following up with a lead. ' +
          'In 2 or 3 short plain sentences: what the client wants (products, quantities, dates, budget if known), where the conversation stands, and the obvious next step. ' +
          'Use only facts from the messages. No greeting, no heading, no bullet points.',
        messages: [{ role: 'user', content: prompt }]
      })
    });
    if (r.getResponseCode() >= 300) { log_('AI summary skipped (' + r.getResponseCode() + '): ' + r.getContentText().slice(0, 200)); return ''; }
    var res = JSON.parse(r.getContentText());
    if (res.stop_reason === 'refusal') return '';
    return (res.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('').trim().slice(0, 800);
  } catch (e) { log_('AI summary skipped: ' + e.message); return ''; }
}

/** Leads whose summary couldn't be written in an earlier run (budget or error). */
function staleSummaries_(ctx) {
  if (ctx.aiLeft <= 0 || outOfTime_(ctx)) return { ok: true, msg: '' };
  var docs = fsQuery_('salesLeads', 'summaryStale', true).filter(function (d) { return d.data.owner === ctx.owner; }).slice(0, ctx.aiLeft);
  var n = 0;
  docs.forEach(function (d) {
    if (outOfTime_(ctx)) return;
    var lead = d.data;
    summarize_(ctx, lead, fsQueryEvents_(d.id));
    if (lead.summaryStale === false) {
      fsCommit_([{ update: { name: docName_('salesLeads/' + d.id), fields: toFs_({ summary: lead.summary, summaryAt: lead.summaryAt, summaryStale: false }).mapValue.fields }, updateMask: { fieldPaths: ['summary', 'summaryAt', 'summaryStale'] } }]);
      n++;
    }
  });
  return { ok: true, msg: n ? n + ' summaries caught up' : '' };
}

// ======================= the lead list for the dashboard (one document per ~600 leads) =======================
// The dashboard reads these few documents instead of every lead and message: about 1-3 reads per page open.
var INDEX_FIELDS = ['name', 'email', 'phone', 'phoneKey', 'company', 'source', 'campaign', 'owner', 'manual', 'registeredAt', 'firstInAt', 'firstOutAt',
  'firstResponseAt', 'lastOutAt', 'lastOutVia', 'lastInAt', 'lastInVia', 'lastReplyAt', 'replies', 'followups', 'outAt', 'autoCount', 'needsReply',
  'knownBefore', 'status', 'statusAt', 'statusBy', 'statusNote', 'statusUntil', 'messageCount', 'lastActivityAt', 'channels', 'latest', 'lastInCh',
  'lastOutCh', 'responses', 'sent', 'sumV', 'details'];

/** Rebuilds salesIndex/*: every lead (compact), grouped by who handles it. Leads without a conversation summary yet
 *  are queued for recomputeLeads_. */
function buildIndex_(ctx) {
  var docs = fsRun_({ from: [{ collectionId: 'salesLeads' }], select: { fields: INDEX_FIELDS.map(function (f) { return { fieldPath: f }; }) } }, 'salesLeads');
  var byOwner = {}, missing = [];
  docs.forEach(function (d) {
    var l = d.data; if (!l.sumV) missing.push(d.id);
    if (l.details) l.details = String(l.details).slice(0, 300);
    if (Array.isArray(l.outAt)) l.outAt = l.outAt.slice(-15);
    (byOwner[l.owner || ''] = byOwner[l.owner || ''] || []).push([d.id, l]);
  });
  var now = new Date().toISOString(), writes = [], keep = {};
  Object.keys(byOwner).forEach(function (owner) {
    var chunk = {}, size = 0, n = 0;
    var flush = function () {
      var id = 'o_' + hash_(owner) + '_' + n++; keep[id] = 1;
      writes.push({ update: { name: docName_('salesIndex/' + id), fields: toFs_({ owner: owner, builtAt: now, leads: chunk }).mapValue.fields } });
      chunk = {}; size = 0;
    };
    byOwner[owner].forEach(function (p) {
      var len = JSON.stringify(p[1]).length + p[0].length;
      if (size + len > 700000 && size) flush();
      chunk[p[0]] = p[1]; size += len;
    });
    flush();
  });
  fsRun_({ from: [{ collectionId: 'salesIndex' }], select: { fields: [{ fieldPath: 'owner' }] } }, 'salesIndex').forEach(function (d) {
    if (!keep[d.id]) writes.push({ delete: docName_('salesIndex/' + d.id) });
  });
  fsCommit_(writes);
  if (missing.length) ctx.props.setProperty('recomputeQueue', JSON.stringify(missing.slice(0, 5000)));
  ctx.props.setProperty('lastIndexAt', String(Date.now()));
  return { ok: true, msg: 'lead list: ' + docs.length + ' leads' + (missing.length ? ' (' + missing.length + ' summaries to bring up to date)' : '') };
}

/** Brings older leads' conversation summary up to date (40 a run) from their saved messages. */
function recomputeLeads_(ctx) {
  var q = []; try { q = JSON.parse(ctx.props.getProperty ? (ctx.props.getProperty('recomputeQueue') || '[]') : (ctx.p.recomputeQueue || '[]')); } catch (e) { q = []; }
  if (!q.length) return { ok: true, msg: '' };
  var batch = q.slice(0, 40), got = fsGetMany_(batch.map(function (k) { return 'salesLeads/' + k; })), writes = [];
  batch.forEach(function (k) {
    if (ranFor_(ctx, 240e3)) return;
    var lead = got['salesLeads/' + k]; if (!lead) return;
    var r = rollup_(ctx, lead, {}, fsQueryEvents_(k), []);
    ['status', 'statusAt', 'statusBy', 'statusNote', 'statusUntil', 'statusDay', 'backfillDone'].forEach(function (f) { delete r.lead[f]; });
    writes.push({ update: { name: docName_('salesLeads/' + k), fields: toFs_(r.lead).mapValue.fields }, updateMask: { fieldPaths: Object.keys(r.lead) } });
  });
  fsCommit_(writes);
  ctx.props.setProperty('recomputeQueue', JSON.stringify(q.slice(writes.length)));
  return { ok: true, msg: writes.length ? 'summaries updated for ' + writes.length + ' leads' + (q.length > writes.length ? ', more next run' : '') : '' };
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
  if (code === 429) { var q = new Error('The database daily free limit is used up. It resets at midnight Pacific time (3 AM Toronto); the helper carries on by itself after that.'); q.quota = true; throw q; }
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

/** [{id, data}] of a collection, optionally where field == value, optionally only some fields. */
function fsQuery_(coll, field, value, fields) {
  var q = { from: [{ collectionId: coll }] };
  if (field) q.where = { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: toFs_(value) } };
  if (fields) q.select = { fields: fields.map(function (f) { return { fieldPath: f }; }) };
  return fsRun_(q, coll);
}
function fsRun_(q, coll) {
  var res = fs_('post', base_() + ':runQuery', { structuredQuery: q });
  return (Array.isArray(res) ? res : []).filter(function (x) { return x.document; }).map(function (x) {
    return { id: x.document.name.split('/documents/' + coll + '/')[1], data: fromFs_({ mapValue: { fields: x.document.fields || {} } }) };
  });
}
function fsQueryIds_(coll, field, value) { return fsQuery_(coll, field, value, [field || '__name__']).map(function (d) { return d.id; }); }
function fsQueryEvents_(key) { return fsQuery_('salesEvents', 'leadKey', key).map(function (d) { return d.data; }); }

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
function cap_(s) { s = String(s || '').trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; }
function hash_(s) { var h = 0; s = String(s); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
function ext_(a, b) { var o = {}; [a, b].forEach(function (x) { Object.keys(x).forEach(function (k) { o[k] = x[k]; }); }); return o; }
function obj_(k, v) { var o = {}; o[k] = v; return o; }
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
if (typeof module !== 'undefined') module.exports = { rollup_: rollup_, parseLead_: parseLead_, leadSource_: leadSource_, snippet_: snippet_ };
