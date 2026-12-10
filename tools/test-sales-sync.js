// Offline test for docs/sales-sync/Code.gs: fake Gmail, GoHighLevel, Claude API and Firestore REST.
// Run: node tools/test-sales-sync.js
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '../docs/sales-sync/Code.gs'), 'utf8');
// the setup page offers a copy of the database rules: it must match firestore.rules exactly
assert.strictEqual(fs.readFileSync(path.join(__dirname, '../docs/sales-sync/firestore.rules'), 'utf8'), fs.readFileSync(path.join(__dirname, '../firestore.rules'), 'utf8'), 'copy firestore.rules to docs/sales-sync/');
const NOW = Date.parse('2026-12-07T15:00:00Z'), H = 36e5, D = 24 * H;
const iso = t => new Date(t).toISOString();
const J = 'jessica@aurorapromotions.ca';

function world() {
  const db = {}, props = {}, triggers = [], aiCalls = [];
  const S = v => ({ stringValue: v });
  const T = v => typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? { integerValue: String(v) } : Array.isArray(v) ? { arrayValue: { values: v.map(T) } } : { stringValue: v };
  const doc = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, T(v)]));
  // what the dashboard writes when someone adds a lead by hand
  db['salesLeads/zoe@z.com'] = doc({ manual: true, addedBy: 'ihsan@aurorapromotions.ca', owner: J, name: 'Zoe Z', email: 'zoe@z.com', phone: '', phoneKey: '', company: 'Zed Co', source: 'Phone call',
    details: '200 mugs', registeredAt: iso(NOW - 5 * D), firstInAt: iso(NOW - 5 * D), lastInAt: iso(NOW - 5 * D), followups: 0, replies: 0, outAt: [], needsReply: true, backfillDone: [] });
  db['salesEvents/man_1'] = doc({ manual: true, addedBy: 'ihsan@aurorapromotions.ca', owner: J, leadKey: 'zoe@z.com', at: iso(NOW - 5 * D), channel: 'manual', dir: 'in', kind: 'form', via: 'Phone call', details: '200 mugs' });
  db['settings/performance'] = { salesMailboxes: { arrayValue: { values: [{ mapValue: { fields: { email: S(J), person: S(J) } } }] } } };
  let mid = 0;
  const msg = (t, from, to, subject, body = '', extra = {}) => ({ id: 'm' + (++mid), t, from, to, subject, cc: '', replyTo: extra.replyTo || '', body, headers: extra.headers || {} });
  const threads = [
    // lead email, "Label: value" format; Jessica follows up twice, client replies
    [msg(NOW - 3 * D, 'Leads <noreply@leadsystem.com>', J, 'New lead from Meta!', 'You have a new lead.\n\nName: Ann Buyer\nEmail: ann@acme.com\nPhone: 416-555-1111\nCompany: Acme Inc\nMessage: 500 pens for a March event\n', { headers: { 'List-Unsubscribe': 'x' } })],
    [msg(NOW - 3 * D + 2 * H, 'Jessica <' + J + '>', 'ann@acme.com', 'Your pens quote', 'Hi Ann, here are some options.\n\nOn Mon, Ann wrote:\n> old'),
     msg(NOW - 2 * D, 'Jessica <' + J + '>', 'ann@acme.com', 'Re: Your pens quote', 'Just checking in!'),
     msg(NOW - 1 * D, 'Ann Buyer <ann@acme.com>', J, 'Re: Your pens quote', 'Yes, blue please. Can you do 600?\n\nOn Tue, Jessica wrote:\n> Just checking in!')],
    // lead email, label on one line and value on the next; nobody has answered yet
    [msg(NOW - 1 * D, 'Website <noreply@aurorapromotions.ca>', J, 'New lead from Paid Search!', 'First Name\nBob\nLast Name\nClient\nEmail\nbob@client.ca\nPhone Number\n(905) 555-2222\nWhat are you looking for?\nT-shirts\n')],
    // a forwarded lead email is not a new lead; suppliers and newsletters are not leads
    [msg(NOW - 20 * H, 'Ihsan <ihsan@aurorapromotions.ca>', J, 'Fwd: New lead from Meta!', 'Name: Ann Buyer\nEmail: ann@acme.com')],
    [msg(NOW - 2 * D, 'Supplier <rep@vendor.com>', J, 'Your order shipped', 'Tracking 123'),
     msg(NOW - 2 * D + H, 'Jessica <' + J + '>', 'rep@vendor.com', 'Re: Your order shipped', 'Thanks')],
    [msg(NOW - D, 'Deals <deals@store.com>', J, 'Sale!', '', { headers: { 'List-Unsubscribe': '<x>' } })],
    // the real lead-email format (subject just "New lead"); an old one (200 days) and a forwarded copy
    [msg(NOW - 3 * H, 'Website <noreply@aurorapromotions.ca>', J, 'New lead', 'Hi, A new lead comes from Holiday Campaigns. Please check asap!\n\n\nName: Daniel Gillard\n\nEmail: danielgillard20@outlook.com\n\nPhone: (709) 632-6505\n\nCompany: Grease Monkey Mechanical\n\nProduct: Apparel\n\nTimeline: 2-4 weeks\n\nHow many Items: Less than 50\n\nDo you have a design ready: I have a design ready\n\nLead Country: Canada\nSource: facebook')],
    [msg(NOW - 200 * D, 'Website <noreply@aurorapromotions.ca>', J, '🔥 New lead - Spring', 'Name: Olga Old\nEmail: olga@old.com\nSource: google'),
     msg(NOW - 199 * D, 'Jessica <' + J + '>', 'olga@old.com', 'Your quote', 'Hi Olga, here is your quote.')],
    [msg(NOW - 2 * H, 'Ihsan <ihsan@aurorapromotions.ca>', J, 'Fwd: New lead', '---------- Forwarded message ---------\nName: Daniel Gillard\nEmail: danielgillard20@outlook.com')],
    // a new person asking for a quote (no lead email): goes to "To check"
    [msg(NOW - 30 * H, 'Dana Doe <dana@dd.com>', J, 'Quote for 300 mugs', 'Hi, we are looking for 300 branded mugs by January. Can you send pricing?')],
    // later, a lead email arrives for someone already in "To check": confirmed automatically
    [msg(NOW - 40 * H, 'Eli <eli@ee.com>', J, 'Pricing question', 'Do you have a price list for pens?')],
    [msg(NOW - 20 * H, 'Leads <noreply@leadsystem.com>', J, 'New lead from Website', 'Name: Eli E\nEmail: eli@ee.com')],
    // other lead-email wordings; one whose details can't be read is still a lead
    [msg(NOW - 2 * D, 'Facebook <notification@facebookmail.com>', J, 'You have a new lead!', 'Someone filled in your form. Open Meta Business Suite to see it.')],
    [msg(NOW - 6 * H, 'Google Ads <ads-noreply@google.com>', J, 'New Lead – Google Ads', 'Full name: Gina Green\nEmail: gina@green.io\nPhone number: 647-555-0303')],
    // Jessica emails two people; the lead is the second one
    [msg(NOW - 5 * H, 'Jessica <' + J + '>', 'Sam Boss <sam@boss.com>, Gina Green <gina@green.io>', 'Your quote', 'Hi both, quote attached.')],
    // a lead added by hand on NOW-5D: an older email is history, the later follow-up and reply count
    [msg(NOW - 10 * D, 'Zoe <zoe@z.com>', J, 'Catalogue?', 'Do you have a catalogue?'),
     msg(NOW - 4 * D, 'Jessica <' + J + '>', 'zoe@z.com', 'Re: Catalogue?', 'Here it is, Zoe.'),
     msg(NOW - 3 * D, 'Zoe <zoe@z.com>', J, 'Re: Catalogue?', 'Thanks! Quote for 200 mugs please.')],
  ];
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
  const ghl = {
    contacts: [{ id: 'c1', contactName: 'Cara Form', email: 'cara@shop.com', phone: '+14165550000', source: 'Website quote form', dateAdded: iso(NOW - 20 * H) }],
    convs: [{ id: 'v1', contactId: 'c1', fullName: 'Cara Form', email: 'cara@shop.com', lastMessageDate: NOW - 10 * H },
            { id: 'v2', contactId: 'c2', fullName: 'Bob Client', lastMessageDate: NOW - 9 * H },
            { id: 'v3', contactId: 'c3', fullName: 'Dan Random', lastMessageDate: NOW - 8 * H },
            { id: 'v4', contactId: 'c4', fullName: 'Daniel G', email: 'dan.work@gmc.ca', phone: '+1 709-632-6505', lastMessageDate: NOW - 2 * H }],
    msgs: { v1: [{ id: 'g1', direction: 'outbound', messageType: 'TYPE_EMAIL', dateAdded: iso(NOW - 19 * H), source: 'workflow', meta: { email: { subject: 'Thanks!' } } },
                 { id: 'g0', direction: 'outbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - 20 * H + 120e3), source: 'app', userId: 'u1', body: 'Thanks for your request!' },
                 { id: 'g2', direction: 'outbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - 12 * H), source: 'app', userId: 'u1', body: 'Hi Cara' },
                 { id: 'g3', direction: 'inbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - 10 * H), body: 'yes please' },
                 { id: 'g4', direction: 'outbound', messageType: 'TYPE_CALL', dateAdded: iso(NOW - 10 * H) }],
            v2: [{ id: 'g7', direction: 'outbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - D + 120e3), source: 'app', userId: 'u1', body: 'Thanks for your request, we will be in touch!' },
                 { id: 'g5', direction: 'inbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - 9 * H), body: 'Hi, did you get my request?' }],
            v4: [{ id: 'g8', direction: 'outbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - 2.5 * H), source: 'app', userId: 'u1', body: 'Hi Daniel, Jessica here' },
                 { id: 'g9', direction: 'inbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - 2 * H), body: 'Hi! Yes, 40 hoodies' }],
            v3: [{ id: 'g6', direction: 'inbound', messageType: 'TYPE_SMS', dateAdded: iso(NOW - 8 * H), body: 'wrong number' }] },
    people: { c2: { id: 'c2', firstName: 'Bob', lastName: 'Client', phone: '905-555-2222' }, c3: { id: 'c3', firstName: 'Dan', phone: '(647) 555-7777' } }
  };
  const res = (code, obj) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(obj) });
  const nm = n => n.split('/documents/')[1];
  const val = v => v && ('stringValue' in v ? v.stringValue : 'booleanValue' in v ? v.booleanValue : undefined);
  const UrlFetchApp = {
    fetch(url, o) {
      const body = o.payload ? JSON.parse(o.payload) : null;
      if (url === 'https://api.anthropic.com/v1/messages') {
        aiCalls.push({ headers: o.headers, body });
        return res(200, { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'AI summary ' + aiCalls.length }] });
      }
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
      if (url.endsWith(':commit')) {
        body.writes.forEach(w => {
          if (w.delete) { delete db[nm(w.delete)]; return; }
          const k = nm(w.update.name);
          if (w.currentDocument && w.currentDocument.exists && !db[k]) throw new Error('missing ' + k);
          const cur = db[k] || {};
          (w.updateTransforms || []).forEach(t => { const arr = (cur[t.fieldPath] && cur[t.fieldPath].arrayValue.values) || [];
            t.appendMissingElements.values.forEach(v => { if (!arr.some(x => x.stringValue === v.stringValue)) arr.push(v); }); cur[t.fieldPath] = { arrayValue: { values: arr } }; });
          if (w.updateMask) w.updateMask.fieldPaths.forEach(f => {
            const parts = f.split('.');
            if (parts.length === 1) { cur[f] = w.update.fields[f]; return; }
            const top = cur[parts[0]] || (cur[parts[0]] = { mapValue: { fields: {} } });
            top.mapValue.fields[parts[1]] = w.update.fields[parts[0]].mapValue.fields[parts[1]];
          });
          else { Object.keys(cur).forEach(f => delete cur[f]); Object.assign(cur, w.update.fields); }
          db[k] = cur;
        });
        return res(200, {});
      }
      if (url.endsWith(':batchGet')) return res(200, body.documents.map(n => db[nm(n)] ? { found: { name: n, fields: db[nm(n)] } } : { missing: n }));
      if (url.endsWith(':runQuery')) {
        const sq = body.structuredQuery, c = sq.from[0].collectionId, ff = sq.where && sq.where.fieldFilter;
        let keys = Object.keys(db).filter(k => k.startsWith(c + '/') && (!ff || val(db[k][ff.field.fieldPath]) === val(ff.value))).sort();
        if (sq.startAt) { const after = nm(sq.startAt.values[0].referenceValue); keys = keys.filter(k => k > after); }
        if (sq.limit) keys = keys.slice(0, sq.limit);
        return res(200, keys.map(k => ({ document: { name: 'projects/p/databases/(default)/documents/' + k, fields: db[k] } })));
      }
      return res(404, {});
    }
  };
  const sandbox = {
    console: { log: () => {} }, GmailApp, UrlFetchApp,
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => Object.assign({}, props), getProperty: k => props[k] === undefined ? null : props[k], setProperty: (k, v) => props[k] = v, deleteProperty: k => delete props[k] }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ScriptApp: { getOAuthToken: () => 'tok', getProjectTriggers: () => triggers, deleteTrigger: t => { const i = triggers.indexOf(t); if (i >= 0) triggers.splice(i, 1); },
      newTrigger: fn => { const t = { fn, getHandlerFunction: () => fn }, b = { timeBased: () => b, atHour: h => { t.hour = h; return b; }, everyDays: () => b, inTimezone: z => { t.tz = z; return b; }, everyMinutes: n => { t.every = n; return b; }, create: () => triggers.push(t) }; return b; } },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'Jessica@aurorapromotions.ca' }) },
    Utilities: { sleep: () => {}, formatDate: d => new Date(d).toISOString() },
    Date: class extends Date { constructor(...a) { a.length ? super(...a) : super(NOW); } static now() { return NOW; } }
  };
  Object.assign(props, { GHL_KEY: 'test-key', GHL_LOCATION_ID: 'loc1', ANTHROPIC_KEY: 'sk-test' });
  vm.createContext(sandbox); vm.runInContext(src, sandbox);
  const fromFs = vm.runInContext('fromFs_', sandbox);
  const get = k => db[k] ? fromFs({ mapValue: { fields: db[k] } }) : null;
  const count = pre => Object.keys(db).filter(k => k.startsWith(pre)).length;
  return { sandbox, db, get, props, triggers, aiCalls, count, threads, msg };
}

const w = world();
w.sandbox.setup();
const ann = w.get('salesLeads/ann@acme.com');
assert(ann, 'ann lead from the Meta lead email');
assert.strictEqual(ann.owner, J);
assert.strictEqual(ann.source, 'Meta');
assert.strictEqual(ann.name, 'Ann Buyer'); assert.strictEqual(ann.phone, '416-555-1111'); assert.strictEqual(ann.company, 'Acme Inc');
assert(ann.details.includes('500 pens'), ann.details);
assert.strictEqual(ann.registeredAt, iso(NOW - 3 * D));
assert.strictEqual(ann.firstOutAt, iso(NOW - 3 * D + 2 * H));
assert.strictEqual(ann.lastOutAt, iso(NOW - 2 * D));
assert.strictEqual(ann.followups, 2); assert.deepStrictEqual(ann.outAt, [iso(NOW - 3 * D + 2 * H), iso(NOW - 2 * D)]);
assert.strictEqual(ann.replies, 1); assert.strictEqual(ann.lastReplyAt, iso(NOW - D));
assert.strictEqual(ann.needsReply, true);
assert.strictEqual(w.get('salesEvents/gm_m4').snippet, 'Yes, blue please. Can you do 600?');
assert.strictEqual(w.get('salesEvents/gm_m2').snippet, 'Hi Ann, here are some options.');
assert(/^AI summary \d+$/.test(ann.summary), ann.summary);
const bob = w.get('salesLeads/bob@client.ca');
assert(bob && bob.name === 'Bob Client' && bob.phone === '(905) 555-2222' && bob.source === 'Paid Search' && bob.details.includes('T-shirts'), 'bob ' + JSON.stringify(bob));
// Bob's SMS in GoHighLevel (known there only by phone) lands on his lead
assert.strictEqual(w.get('salesEvents/ghl_g5').leadKey, 'bob@client.ca');
assert.strictEqual(bob.replies, 1); assert.strictEqual(bob.lastReplyAt, iso(NOW - 9 * H));
assert.strictEqual(bob.needsReply, true);
assert(!w.get('salesLeads/rep@vendor.com') && !w.get('salesEvents/gm_m7'), 'supplier is not a lead');
assert(!w.get('salesLeads/deals@store.com'));
assert(!w.get('salesLeads/+16475557777'), 'random SMS contact is not a lead');
// a new GoHighLevel contact is NOT a lead (leads come only from lead emails in Gmail, or by hand), so its messages are ignored
assert(!w.get('salesLeads/cara@shop.com') && !w.get('salesEvents/ghl_g1') && !w.get('salesEvents/ghc_c1'), 'GHL contacts never create leads');
// GoHighLevel's welcome SMS 2 minutes after Bob's lead email is automatic: not the rep's first response
assert.strictEqual(w.get('salesEvents/ghl_g7').auto, true, 'GHL welcome SMS right after registering is automatic');
assert.strictEqual(w.get('salesLeads/bob@client.ca').followups, 0);
assert(!w.get('salesEvents/ghl_g4'), 'calls not counted');
const ev = w.get('salesEvents/gm_m1'); assert.strictEqual(ev.mailbox, J); assert.strictEqual(ev.kind, 'form');
const sync = w.get('settings/performance').syncs.jessica_aurorapromotions_ca;
assert(sync && sync.ok, JSON.stringify(sync));
assert.strictEqual(w.triggers.length, 2, 'two timers');
assert(w.triggers.some(t => t.fn === 'syncNow' && t.hour === 10 && t.tz === 'America/Toronto'), 'daily at 10 AM Toronto');
assert(w.triggers.some(t => t.fn === 'checkRefresh' && t.every === 5), 'refresh check every 5 minutes');
// the dashboard's lead list: a few documents with every lead and its conversation summary
{ const idx = Object.keys(w.db).filter(k => k.startsWith('salesIndex/')).map(k => w.get(k));
  assert(idx.length >= 1 && idx.every(d => d.owner && d.builtAt), 'index documents');
  const all = Object.assign({}, ...idx.map(d => d.leads));
  assert.strictEqual(Object.keys(all).length, w.count('salesLeads/'), 'every lead is in the list');
  const a = all['ann@acme.com'];
  assert(a && a.latest && a.latest.dir === 'in' && a.latest.ch === 'Gmail' && /blue please/.test(a.latest.text), 'latest message ' + JSON.stringify(a && a.latest));
  assert.strictEqual(JSON.stringify(a.channels), JSON.stringify({ Gmail: 3 }));
  assert(a.responses.length === 2 && a.responses[0].startsWith('first|') && a.responses[1].startsWith('reply|') && a.responses[1].split('|')[2] === '', JSON.stringify(a.responses));
  assert(a.sent.length === 2 && a.sent.every(x => /\|Gmail\|m$/.test(x)), JSON.stringify(a.sent)); }
// Claude API request: model, effort, fallbacks, no sampling parameters, key header
const call = w.aiCalls[0];
assert.strictEqual(call.body.model, 'claude-opus-5-5'); assert.strictEqual(call.body.fallbacks, 'default');
assert(!('temperature' in call.body)); assert.strictEqual(call.headers['x-api-key'], 'sk-test'); assert.strictEqual(call.headers['anthropic-version'], '2026-10-21');
assert(w.aiCalls.some(c => c.body.messages[0].content.includes('500 pens')));
// the hand-added lead: older email is history; follow-up and reply after it count; looked back once
const zoe = w.get('salesLeads/zoe@z.com');
assert(zoe.manual && zoe.addedBy === 'ihsan@aurorapromotions.ca' && zoe.source === 'Phone call' && zoe.registeredAt === iso(NOW - 5 * D), 'zoe ' + JSON.stringify(zoe));
assert.strictEqual(zoe.followups, 1); assert.strictEqual(zoe.firstOutAt, iso(NOW - 4 * D));
assert.strictEqual(zoe.replies, 1); assert.strictEqual(zoe.lastReplyAt, iso(NOW - 3 * D)); assert.strictEqual(zoe.needsReply, true);
assert(zoe.backfillDone.length === 1 && zoe.backfillDone[0].startsWith(J + '#'), JSON.stringify(zoe.backfillDone));
assert(w.get('salesEvents/gm_m10'), 'the older email is kept as history in the conversation');
// a rep marks Bob as won in the dashboard; later syncs and a rebuild keep it
w.db['salesLeads/bob@client.ca'].status = { stringValue: 'won' }; w.db['salesLeads/bob@client.ca'].statusBy = { stringValue: J };
// catching up: with the cursor 20 days back and no time left for the old windows, the last 2 days are still read
{ const w2 = world(); w2.sandbox.setup(); w2.props.gmailSince = String(NOW - 20 * D); delete w2.db['salesLeads/gina@green.io'];
  Object.keys(w2.db).filter(k => k.startsWith('salesEvents/') && w2.db[k].leadKey.stringValue === 'gina@green.io').forEach(k => delete w2.db[k]);
  // time runs out as soon as the older-mail windows start (a busy inbox)
  const S = w2.sandbox.Date, real = S.now, G = w2.sandbox.GmailApp, search = G.search; let late = false;
  S.now = () => NOW + (late ? 10 * 60e3 : 0); G.search = (q, a, b) => { if (/^after:\d+ before:/.test(q)) late = true; return search(q, a, b); };
  w2.sandbox.syncNow(); S.now = real; G.search = search;
  assert(w2.get('salesLeads/gina@green.io'), 'newest lead (6 h ago) is added even while catching up');
  assert(/catching up/.test(w2.get('settings/performance').syncs.jessica_aurorapromotions_ca.gmail.msg), 'status says it is catching up'); }
// the real lead-email format
const dan = w.get('salesLeads/danielgillard20@outlook.com');
assert(dan && dan.name === 'Daniel Gillard' && dan.phone === '(709) 632-6505' && dan.company === 'Grease Monkey Mechanical' && dan.source === 'Facebook' && dan.campaign === 'Holiday Campaigns', 'dan ' + JSON.stringify(dan));
['Product: Apparel', 'Timeline: 2-4 weeks', 'How many Items: Less than 50', 'Do you have a design ready: I have a design ready', 'Lead Country: Canada', 'Campaign: Holiday Campaigns'].forEach(x => assert(dan.details.includes(x), x + ' in ' + dan.details));
assert.strictEqual(dan.registeredAt, iso(NOW - 3 * H), 'the forwarded copy does not move the registration time');
// GoHighLevel contact with another email but the same phone: its SMS land on Daniel's lead
assert.strictEqual(w.get('salesEvents/ghl_g9').leadKey, 'danielgillard20@outlook.com', 'matched by phone');
assert.strictEqual(w.get('salesLeads/danielgillard20@outlook.com').replies, 1);
assert.strictEqual(w.get('salesLeads/danielgillard20@outlook.com').followups, 1);
// an email to two people counts for the lead even when they're second
assert.strictEqual(w.get('salesLeads/gina@green.io').followups, 1, 'second recipient');
// full history: a lead email from 200 days ago, with the rep's reply the next day
const olga = w.get('salesLeads/olga@old.com');
assert(olga && olga.source === 'Google' && olga.registeredAt === iso(NOW - 200 * D) && olga.followups === 1, 'olga ' + JSON.stringify(olga));
// possible leads wait in "To check"; suppliers (shipping emails) and replies don't
const dana = w.get('salesLeads/dana@dd.com');
assert(dana && dana.status === 'review' && dana.source === 'Direct email' && dana.details.includes('300 branded mugs'), 'dana ' + JSON.stringify(dana));
assert.notStrictEqual(w.get('salesLeads/eli@ee.com').status, 'review', 'a lead email in the same run makes it a normal lead');
assert(!w.get('salesLeads/rep@vendor.com'), 'supplier shipping email is not a possible lead');
assert(/possible leads to check/.test(w.get('settings/performance').syncs.jessica_aurorapromotions_ca.gmail.msg));
// other lead-email wordings
const gina = w.get('salesLeads/gina@green.io');
assert(gina && gina.source === 'Google Ads' && gina.name === 'Gina Green' && gina.phone === '647-555-0303', 'gina ' + JSON.stringify(gina));
const unread = Object.keys(w.db).filter(k => k.startsWith('salesLeads/gmail-'));
assert.strictEqual(unread.length, 1, 'a lead email without contact details is still a lead');
assert.strictEqual(w.get(unread[0]).source, 'Lead email');
const st0 = w.get('settings/performance').syncs.jessica_aurorapromotions_ca;
assert(st0.leadEmails.found >= 4 && st0.leadEmails.unreadable === 1, JSON.stringify(st0.leadEmails));
w.threads.push([w.msg(NOW - 60e3, 'Leads <noreply@leadsystem.com>', J, 'New lead from Meta', 'Name: Dana Doe\nEmail: dana@dd.com')]);
w.props.gmailSince = String(NOW - 36e5); w.sandbox.syncNow();
assert.strictEqual(w.get('salesLeads/dana@dd.com').status, 'active', 'a later lead email confirms a possible lead');
// the repair run: logs every lead with no conversation and what it found
{ const logs2 = []; w.sandbox.console.log = x => logs2.push(x); w.sandbox.checkConversations(); w.sandbox.console.log = () => {};
  assert(logs2.some(l => /leads show no conversation/.test(l)) && logs2.some(l => /^Saved:/.test(l)), logs2.join('\n')); }
// the database's daily limit (429): the run stops with a clear message instead of an error
{ const w3 = world(); const f = w3.sandbox.UrlFetchApp.fetch; w3.sandbox.UrlFetchApp.fetch = (u, o) => u.includes('firestore') ? { getResponseCode: () => 429, getContentText: () => '{}' } : f(u, o);
  const r = w3.sandbox.syncNow(); assert(!r.ok && /daily free limit/.test(r.summary), JSON.stringify(r));
  w3.sandbox.setup(); assert.strictEqual(w3.triggers.length, 2, 'setup still turns the timers on'); }
// the check you can run in the script
const logs = []; w.sandbox.console.log = x => logs.push(x); w.sandbox.checkLeadEmails(); w.sandbox.console.log = () => {};
assert(logs.some(l => l.includes('✓ lead') && l.includes('gina@green.io')), logs.join('\n'));
assert(logs.some(l => l.includes('lead emails found')), logs.join('\n'));
// a second, overlapping run must not double count
const nEv = w.count('salesEvents/'), nLead = w.count('salesLeads/');
w.props.gmailSince = String(NOW - 4 * D); w.props.ghlSince = String(NOW - 4 * D); w.props.ghlContactsSince = String(NOW - 4 * D);
w.sandbox.syncNow();
assert.strictEqual(w.count('salesEvents/'), nEv); assert.strictEqual(w.get('salesLeads/ann@acme.com').followups, 2);
// "also any new sender": the lead rules change → this mailbox is rebuilt, and the supplier now shows up
w.db['settings/performance'].leadMode = { stringValue: 'all' };
w.sandbox.syncNow();
assert(w.get('salesLeads/rep@vendor.com'), 'any-sender mode includes the supplier');
assert.strictEqual(w.get('salesLeads/ann@acme.com').followups, 2, 'rebuild does not double count');
assert(w.get('salesEvents/man_1') && w.get('salesLeads/zoe@z.com').followups === 1, 'a rebuild keeps hand-added leads');
assert.strictEqual(w.get('salesLeads/bob@client.ca').status, 'won', 'syncs and rebuilds keep the status a rep set');
// back to lead emails only; then mark Ann's company as not a lead
w.db['settings/performance'].leadMode = { stringValue: 'subjects' };
w.sandbox.syncNow();
assert(!w.get('salesLeads/rep@vendor.com'));
assert.strictEqual(w.count('salesLeads/'), nLead);
w.db['settings/performance'].notLeads = { arrayValue: { values: [{ stringValue: 'acme.com' }] } };
w.sandbox.syncNow();
assert(!w.get('salesLeads/ann@acme.com') && !w.get('salesEvents/gm_m1'), 'not-a-lead removes the lead and its messages');
w.sandbox.resetSync(); w.sandbox.syncNow();
assert(!w.get('salesLeads/ann@acme.com'), 'stays out after a full rebuild');
assert(w.get('salesLeads/bob@client.ca'));
// pure helpers
const { leadSource_, parseLead_ } = { leadSource_: vm.runInContext('leadSource_', w.sandbox), parseLead_: vm.runInContext('parseLead_', w.sandbox) };
const ctx = { subjects: ['New lead from', 'Quote request'], ignore: [], domain: 'aurorapromotions.ca' };
assert.strictEqual(leadSource_(ctx, 'New lead from Paid Search!'), 'Paid Search');
assert.strictEqual(leadSource_(ctx, 'RE: New lead from Meta!'), 'Meta'); // any prefix counts (a copy without the form is skipped later)
assert.strictEqual(leadSource_(ctx, 'Quote request'), 'Quote request');
assert.strictEqual(leadSource_(ctx, 'Hello'), null);
const p = parseLead_(ctx, {}, '**Full Name:** Zed Q\n**E-mail Address:** ZED@Q.com\nMobile: +1 (416) 555-0101', '');
assert.deepStrictEqual([p.name, p.email, p.phone], ['Zed Q', 'zed@q.com', '+1 (416) 555-0101']);
// the Refresh button: a request newer than the last sync runs it; otherwise nothing happens
{ w.props.needsMore = '0'; w.props.lastSyncAt = String(NOW); w.props.gmailSince = String(NOW);
  assert.strictEqual(w.sandbox.checkRefresh().summary, 'nothing to do');
  w.db['settings/performance'].refreshRequestedAt = { stringValue: new Date(NOW + 60e3).toISOString() };
  w.sandbox.Date.now = (n => () => n)(NOW + 120e3);
  const r = w.sandbox.checkRefresh(); w.sandbox.Date.now = () => NOW;
  assert(r.summary && r.summary !== 'nothing to do', 'refresh request runs the sync');
  assert.strictEqual(w.get('settings/performance').syncs.jessica_aurorapromotions_ca.reason, 'refresh');
  delete w.db['settings/performance'].refreshRequestedAt; assert.strictEqual(w.get('salesLeads/gina@green.io').followups, 1, 'the history look-back does not count an email twice'); }
// an older lead without a summary is queued and brought up to date on the next run
{ w.db['salesLeads/legacy@x.com'] = { owner: { stringValue: J }, name: { stringValue: 'Legacy' }, email: { stringValue: 'legacy@x.com' } };
  w.db['salesEvents/L1'] = { owner: { stringValue: J }, leadKey: { stringValue: 'legacy@x.com' }, at: { stringValue: iso(NOW - 50 * D) }, channel: { stringValue: 'gmail' }, dir: { stringValue: 'in' }, kind: { stringValue: 'form' }, via: { stringValue: 'Meta' } };
  w.db['salesEvents/L2'] = { owner: { stringValue: J }, leadKey: { stringValue: 'legacy@x.com' }, at: { stringValue: iso(NOW - 49 * D) }, channel: { stringValue: 'ghl' }, dir: { stringValue: 'out' }, kind: { stringValue: 'sms' }, auto: { booleanValue: false }, snippet: { stringValue: 'Hi there' } };
  w.props.lastSyncAt = String(NOW); w.props.gmailSince = String(NOW); w.sandbox.syncNow('refresh');
  assert(JSON.parse(w.props.recomputeQueue).includes('legacy@x.com'), 'queued');
  w.sandbox.syncNow('refresh');
  const lg = w.get('salesLeads/legacy@x.com');
  assert(lg.sumV === 1 && lg.latest.ch === 'GHL SMS' && lg.followups === 1 && lg.source === 'Meta', 'legacy lead summarised ' + JSON.stringify(lg));
  delete w.db['salesLeads/legacy@x.com']; delete w.db['salesEvents/L1']; delete w.db['salesEvents/L2']; }
console.log('sales-sync: all checks passed (' + nEv + ' messages, ' + nLead + ' leads, ' + w.aiCalls.length + ' AI summaries)');
