// Offline test for docs/sales-sync/Code.gs: fake Gmail, GoHighLevel and Firestore REST.
// Run: node tools/test-sales-sync.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '../docs/sales-sync/Code.gs'), 'utf8');
const NOW = Date.parse('2026-12-07T15:00:00Z'), H = 36e5, D = 24 * H;
const iso = t => new Date(t).toISOString();

function world() {
  const db = {}, props = {}, triggers = [];
  // ---- Gmail ----
  let mid = 0;
  const msg = (t, from, to, subject, extra = {}) => ({ id: 'm' + (++mid), t, from, to, subject, cc: '', replyTo: extra.replyTo || '', body: extra.body || '', headers: extra.headers || {} });
  const threads = [
    // new lead writes, Jessica answers 2h later, client replies, then waits
    [msg(NOW - 3 * D, 'Ann Buyer <ann@acme.com>', 'jessica@aurorapromotions.ca', 'Pens for event'),
     msg(NOW - 3 * D + 2 * H, 'Jessica <jessica@aurorapromotions.ca>', 'ann@acme.com', 'Re: Pens for event'),
     msg(NOW - 2 * D, 'Ann Buyer <ann@acme.com>', 'jessica@aurorapromotions.ca', 'Re: Pens for event')],
    // website form notification
    [msg(NOW - 1 * D, 'WordPress <wordpress@aurorapromotions.ca>', 'jessica@aurorapromotions.ca', 'New quote request', { replyTo: 'Bob Client <bob@client.ca>', body: 'Name: Bob Client\nPhone: 416 555 1234\nCompany: Client Co\nEmail: bob@client.ca' })],
    // newsletter: ignored
    [msg(NOW - 1 * D, 'Deals <deals@store.com>', 'jessica@aurorapromotions.ca', 'Sale!', { headers: { 'List-Unsubscribe': '<x>' } })],
    // colleague: ignored
    [msg(NOW - 1 * D, 'Ihsan <ihsan@aurorapromotions.ca>', 'jessica@aurorapromotions.ca', 'hi')],
    // old client who wrote before tracking started, writes again
    [msg(NOW - 40 * D, 'Old <old@client.com>', 'jessica@aurorapromotions.ca', 'old'),
     msg(NOW - 5 * H, 'Old <old@client.com>', 'jessica@aurorapromotions.ca', 'Re: old')],
  ];
  const all = threads.flat();
  const mkMsg = m => ({ getId: () => m.id, getDate: () => new Date(m.t), getFrom: () => m.from, getTo: () => m.to, getCc: () => m.cc, getReplyTo: () => m.replyTo,
    getSubject: () => m.subject, getPlainBody: () => m.body, isDraft: () => false, getHeader: h => m.headers[h] || '' });
  const GmailApp = {
    getAliases: () => [],
    search(q, start, max) {
      const a = +(q.match(/after:(\d+)/) || [])[1] * 1000, b = +(q.match(/before:(\d+)/) || [])[1] * 1000 || Infinity;
      const addr = (q.match(/from:(\S+)/) || [])[1];
      const hit = threads.filter(th => th.some(m => m.t > (a || 0) && m.t < b && (!addr || m.from.includes(addr) || m.to.includes(addr))));
      return hit.slice(start, start + max).map(th => ({ getMessages: () => th.map(mkMsg) }));
    }
  };
  // ---- GoHighLevel ----
  const ghl = {
    contacts: [{ id: 'c1', contactName: 'Cara Form', email: 'cara@shop.com', phone: '+14165550000', source: 'Website quote form', dateAdded: iso(NOW - 20 * H) }],
    convs: [{ id: 'v1', contactId: 'c1', fullName: 'Cara Form', email: 'cara@shop.com', lastMessageDate: NOW - 10 * H },
            { id: 'v2', contactId: 'c2', fullName: 'Dan Sms', lastMessageDate: NOW - 9 * H }],
    msgs: { v1: [{ id: 'g1', direction: 'outbound', messageType: 'TYPE_EMAIL', dateAdded: iso(NOW - 19 * H), source: 'workflow', meta: { email: { subject: 'Thanks!' } } },
                 { id: 'g2', direction: 'outbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - 12 * H), source: 'app', userId: 'u1', body: 'Hi Cara' },
                 { id: 'g3', direction: 'inbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - 10 * H), body: 'yes please' },
                 { id: 'g4', direction: 'outbound', messageType: 'TYPE_CALL', dateAdded: iso(NOW - 10 * H) }],
            v2: [{ id: 'g5', direction: 'inbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - 9 * H), body: 'price?' }] },
    people: { c2: { id: 'c2', firstName: 'Dan', lastName: 'Sms', phone: '(905) 555-7777', dateAdded: iso(NOW - 400 * D) } }
  };
  const res = (code, obj) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(obj) });
  const fromFsName = n => n.split('/documents/')[1];
  const UrlFetchApp = {
    fetch(url, o) {
      const body = o.payload ? JSON.parse(o.payload) : null;
      if (url.startsWith('https://services.leadconnectorhq.com')) {
        assert.strictEqual(o.headers.Authorization, 'Bearer test-key');
        const p = url.slice('https://services.leadconnectorhq.com'.length);
        if (p === '/contacts/search') return res(200, { contacts: body.page === 1 ? ghl.contacts : [] });
        if (p.startsWith('/conversations/search')) return res(200, { conversations: p.includes('startAfterDate') ? [] : ghl.convs });
        let m = p.match(/^\/conversations\/(\w+)\/messages/); if (m) return res(200, { messages: { messages: ghl.msgs[m[1]], nextPage: false } });
        m = p.match(/^\/contacts\/(\w+)$/); if (m) return res(200, { contact: ghl.people[m[1]] });
        return res(404, {});
      }
      assert(o.headers.Authorization === 'Bearer tok');
      if (url.endsWith(':commit')) { body.writes.forEach(w => { if (w.delete) { delete db[fromFsName(w.delete)]; return; } const k = fromFsName(w.update.name); const cur = db[k] || {}; if (w.updateMask) w.updateMask.fieldPaths.forEach(f => cur[f] = w.update.fields[f]); else Object.keys(cur).forEach(f => delete cur[f]), Object.assign(cur, w.update.fields); db[k] = cur; }); return res(200, {}); }
      if (url.endsWith(':batchGet')) return res(200, body.documents.map(n => db[fromFsName(n)] ? { found: { name: n, fields: db[fromFsName(n)] } } : { missing: n }));
      if (url.endsWith(':runQuery')) { const sq = body.structuredQuery, c = sq.from[0].collectionId, v = sq.where && sq.where.fieldFilter.value.stringValue;
        return res(200, Object.keys(db).filter(k => k.startsWith(c + '/') && (!sq.where || db[k].leadKey.stringValue === v)).map(k => ({ document: { name: 'projects/p/databases/(default)/documents/' + k, fields: db[k] } }))); }
      return res(404, {});
    }
  };
  const sandbox = {
    console: { log: () => {} }, GmailApp, UrlFetchApp,
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => Object.assign({}, props), setProperty: (k, v) => props[k] = v, deleteProperty: k => delete props[k] }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: { getOAuthToken: () => 'tok', getProjectTriggers: () => triggers, deleteTrigger: () => {}, newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => triggers.push(1) }) }) }) },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'Jessica@aurorapromotions.ca' }) },
    Utilities: { sleep: () => {} },
    Date: class extends Date { constructor(...a) { a.length ? super(...a) : super(NOW); } static now() { return NOW; } }
  };
  Object.assign(props, { GHL_KEY: 'test-key', GHL_LOCATION_ID: 'loc1' });
  vm.createContext(sandbox); vm.runInContext(src, sandbox);
  const get = k => { const d = db[k]; if (!d) return null; return vm.runInContext('fromFs_', sandbox)({ mapValue: { fields: d } }); };
  return { sandbox, db, get, props, triggers, all };
}

const w = world();
w.sandbox.setup();
const ev = Object.keys(w.db).filter(k => k.startsWith('salesEvents/'));
const ann = w.get('salesLeads/ann@acme.com');
assert(ann, 'ann lead');
assert.strictEqual(ann.owner, 'jessica@aurorapromotions.ca');
assert.strictEqual(ann.firstInAt, iso(NOW - 3 * D));
assert.strictEqual(ann.firstResponseAt, iso(NOW - 3 * D + 2 * H));
assert.strictEqual(ann.followups, 1); assert.strictEqual(ann.replies, 1); assert.strictEqual(ann.needsReply, true);
assert.strictEqual(ann.source, 'Email'); assert.strictEqual(ann.name, 'Ann Buyer');
const bob = w.get('salesLeads/bob@client.ca');
assert(bob && bob.source === 'Website form' && bob.phone === '416 555 1234' && bob.company === 'Client Co' && bob.needsReply, 'form lead ' + JSON.stringify(bob));
assert(!w.get('salesLeads/deals@store.com'), 'newsletter skipped');
assert(!w.get('salesLeads/ihsan@aurorapromotions.ca'), 'colleague skipped');
const old = w.get('salesLeads/old@client.com');
assert(old && old.knownBefore && !old.firstInAt && old.needsReply, 'old client is not a new lead ' + JSON.stringify(old));
const cara = w.get('salesLeads/cara@shop.com');
assert(cara && cara.source === 'GHL form' && cara.firstInAt === iso(NOW - 20 * H) && cara.firstResponseAt === iso(NOW - 12 * H) && cara.followups === 1 && cara.replies === 1 && cara.needsReply === true, 'cara ' + JSON.stringify(cara));
assert.strictEqual(w.get('salesEvents/ghl_g1').auto, true);
assert.strictEqual(w.get('salesEvents/ghl_g2').auto, false);
assert(!w.get('salesEvents/ghl_g4'), 'calls not counted');
const dan = w.get('salesLeads/+19055557777');
assert(dan && dan.name === 'Dan Sms' && dan.needsReply, 'dan ' + JSON.stringify(dan));
assert.strictEqual(w.get('salesEvents/gm_m1').firstContact, true);
assert.strictEqual(w.get('salesEvents/gm_m3').firstContact, false);
const sync = w.get('settings/performance').sync;
assert(sync.ok, JSON.stringify(sync));
assert.strictEqual(w.triggers.length, 1);
// a second run (same data, overlapping window) must not double count
w.props.gmailSince = String(NOW - 4 * D); w.props.ghlSince = String(NOW - 4 * D); w.props.ghlContactsSince = String(NOW - 4 * D);
const n = ev.length;
w.sandbox.syncNow();
assert.strictEqual(Object.keys(w.db).filter(k => k.startsWith('salesEvents/')).length, n);
assert.strictEqual(w.get('salesLeads/ann@acme.com').followups, 1);
// resetSync + full rerun: same totals
w.sandbox.resetSync(); w.sandbox.syncNow();
assert.strictEqual(w.get('salesLeads/cara@shop.com').replies, 1);
// marking a supplier "not a lead" in the dashboard removes them and keeps them out
const evCount = () => Object.keys(w.db).filter(k => k.startsWith('salesEvents/')).length;
const before = evCount();
w.db['settings/performance'].notLeads = { arrayValue: { values: [{ stringValue: 'acme.com' }, { stringValue: '+19055557777' }] } };
w.sandbox.syncNow();
assert(!w.get('salesLeads/ann@acme.com'), 'ann removed');
assert(!w.get('salesLeads/+19055557777'), 'dan (phone) removed');
assert(!w.get('salesEvents/gm_m1') && !w.get('salesEvents/ghl_g5'), 'their messages removed');
assert.strictEqual(evCount(), before - 4);
assert(w.get('salesLeads/bob@client.ca'), 'others kept');
w.sandbox.resetSync(); w.sandbox.syncNow();
assert(!w.get('salesLeads/ann@acme.com') && !w.get('salesLeads/+19055557777'), 'stay out after a full re-read');
assert(w.get('settings/performance').sync.ok);
console.log('sales-sync: all checks passed (' + n + ' events, ' + Object.keys(w.db).filter(k => k.startsWith('salesLeads/')).length + ' leads)');
