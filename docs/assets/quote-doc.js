/* Aurora Promotions: the quotation / invoice document (one layout for the dashboard preview, the PDF and the
   client's page). Supplier numbers are never part of it: they live in quoteInternal/{id}, staff only.
   QuoteDoc.totals(q)  -> {lines:[{...line, amount}], subtotal, tax, total}
   QuoteDoc.html(q, company, {kind:"quote"|"invoice", invoiceNumber, terms, payUrl}) -> HTML string
   QuoteDoc.print(html, title) opens the print window (choose "Save as PDF" to download). */
(function(root){
"use strict";
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const num=v=>{const n=parseFloat(String(v??"").replace(/[$,\s]/g,""));return isFinite(n)?n:0};
const r2=v=>Math.round(v*100)/100;
const money=v=>new Intl.NumberFormat("en-CA",{style:"currency",currency:"CAD"}).format(+v||0);
const unitMoney=v=>new Intl.NumberFormat("en-CA",{style:"currency",currency:"CAD",minimumFractionDigits:2,maximumFractionDigits:4}).format(+v||0);
const fmtD=d=>d?new Date(d+"T12:00").toLocaleDateString("en-CA",{year:"numeric",month:"long",day:"numeric"}):"";

function totals(q){
  const lines=(q.lines||[]).map(l=>Object.assign({},l,{qty:num(l.qty),unitPrice:num(l.unitPrice),setup:num(l.setup),amount:r2(num(l.qty)*num(l.unitPrice)+num(l.setup))}));
  const shipping=r2(num(q.shipping));
  const subtotal=r2(lines.reduce((a,l)=>a+l.amount,0)+shipping);
  const tax=r2(subtotal*num(q.taxPct)/100);
  return {lines,shipping,subtotal,tax,total:r2(subtotal+tax)};
}
// what a product line says under its name (never the supplier number)
function details(l){
  return [l.extra,l.productId&&`Product ID: ${l.productId}`,l.color&&`Colour: ${l.color}`,l.size&&`Size: ${l.size}`,l.imprintType&&`Imprint: ${l.imprintType}`,
    l.imprintColors&&`Imprint colours: ${l.imprintColors}`,l.imprintLocation&&`Imprint location: ${/^\d+$/.test(l.imprintLocation)?l.imprintLocation+(l.imprintLocation==="1"?" location":" locations"):l.imprintLocation}`].filter(Boolean);
}
const party=(t,p)=>{p=p||{};const rows=[p.company&&`<b>${esc(p.company)}</b>`,p.name&&esc(p.name),p.address&&esc(p.address).replace(/\n/g,"<br>"),p.phone&&esc(p.phone),p.email&&esc(p.email)].filter(Boolean);
  return `<div class="qd-party"><div class="qd-k">${t}</div>${rows.join("<br>")||'<span class="qd-mute">—</span>'}</div>`};
const CSS=`
.qd{background:#fff;color:#1d1d24;font-family:Figtree,system-ui,sans-serif;font-size:13px;line-height:1.45;padding:36px 40px;max-width:860px;margin:0 auto;border-radius:12px}
.qd *{box-sizing:border-box}
.qd-top{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;border-bottom:2px solid #625f8f;padding-bottom:14px}
.qd-co b{font-family:"Bricolage Grotesque",Figtree,sans-serif;font-size:20px;color:#625f8f}
.qd-co div{color:#55556a;font-size:12px}
.qd-title{text-align:right}
.qd-title h1{font-family:"Bricolage Grotesque",Figtree,sans-serif;font-size:26px;letter-spacing:.04em;margin:0;color:#1d1d24}
.qd-title div{font-size:12px;color:#55556a}
.qd-parties{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:18px 0}
.qd-party{background:#f6f6fa;border-radius:8px;padding:10px 12px}
.qd-k{font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#77778a;margin-bottom:3px}
.qd-info{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;border:1px solid #e3e3ec;border-radius:8px;padding:10px 12px;margin-bottom:18px}
.qd-info b{font-weight:600}
.qd table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
.qd th{font-size:10px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#77778a;text-align:left;border-bottom:1px solid #cfcfdc;padding:7px 6px}
.qd td{padding:9px 6px;border-bottom:1px solid #ececf2;vertical-align:top}
.qd .n{text-align:right;white-space:nowrap}
.qd-d{color:#55556a;font-size:12px}
.qd tfoot td{border-bottom:0;padding:5px 6px}
.qd tfoot tr.qd-tot td{font-size:16px;font-weight:700;border-top:2px solid #1d1d24;padding-top:8px}
.qd-note{white-space:pre-wrap;background:#f6f6fa;border-radius:8px;padding:10px 12px;margin-top:16px;color:#3a3a48}
.qd-pay{margin-top:16px;padding:10px 12px;border:1px solid #625f8f;border-radius:8px}
.qd-pay a{color:#625f8f;font-weight:600;word-break:break-all}
.qd-terms{margin-top:26px;border-top:1px solid #cfcfdc;padding-top:14px;font-size:11.5px;color:#3a3a48}
.qd-terms h2{font-size:15px;margin:0 0 6px;color:#1d1d24}
.qd-terms h3{font-size:12px;margin:10px 0 2px;color:#1d1d24}
.qd-terms p{margin:0 0 4px}
.qd-mute{color:#99a}
.qd-foot{margin-top:22px;font-size:11px;color:#77778a;text-align:center}
@media (max-width:640px){.qd{padding:20px 16px}.qd-parties{grid-template-columns:1fr}.qd-info{grid-template-columns:1fr 1fr}}
@media print{.qd{padding:0;max-width:none;border-radius:0}.qd-terms{break-before:auto}.qd tr{break-inside:avoid}}`;

function html(q,co,opt){
  opt=opt||{};co=co||{};const t=totals(q),inv=opt.kind==="invoice";
  const fill=s=>String(s||"").replace(/\{company\}/g,co.name||"Aurora Promotions").replace(/\{province\}/g,co.province||"Ontario");
  const info=[["Payment terms",q.paymentTerms],["In-hands date",q.inHandsDate?fmtD(q.inHandsDate):""],["Delivery date",q.deliveryDate?fmtD(q.deliveryDate):""],["Ship via",q.shipVia]]
    .filter(x=>x[1]).map(([k,v])=>`<div><div class="qd-k">${k}</div><b>${esc(v)}</b></div>`).join("");
  return `<div class="qd">
  <div class="qd-top"><div class="qd-co"><b>${esc(co.name||"Aurora Promotions")}</b>${[co.address,co.phone,co.email,co.website].filter(Boolean).map(x=>`<div>${esc(x)}</div>`).join("")}</div>
    <div class="qd-title"><h1>${inv?"INVOICE":"QUOTATION"}</h1>
      <div>${inv?`Invoice # <b>${esc(opt.invoiceNumber||"")}</b>${q.quoteNumber?` · Quote # ${esc(q.quoteNumber)}`:""}`:`Quote # <b>${esc(q.quoteNumber||"")}</b>`}</div>
      <div>Date: ${esc(fmtD(inv?(opt.invoiceDate||new Date().toLocaleDateString("en-CA")):q.quoteDate))}</div>
      ${!inv&&q.validUntil?`<div>Valid until: ${esc(fmtD(q.validUntil))}</div>`:""}
      ${q.salesRep?`<div>Sales rep: ${esc(q.salesRep)}</div>`:""}</div></div>
  <div class="qd-parties">${party("Bill to",q.billTo)}${party("Ship to",q.shipTo)}</div>
  ${info?`<div class="qd-info">${info}</div>`:""}
  <table><thead><tr><th style="width:28px">#</th><th>Product</th><th class="n">Qty</th><th class="n">Unit price</th><th class="n">Setup</th><th class="n">Amount</th></tr></thead><tbody>
  ${t.lines.map((l,i)=>`<tr><td>${i+1}</td><td><b>${esc(l.name||"Item")}</b>${details(l).map(d=>`<div class="qd-d">${esc(d)}</div>`).join("")}</td>
    <td class="n">${esc(l.qty)}</td><td class="n">${unitMoney(l.unitPrice)}</td><td class="n">${l.setup?money(l.setup):"—"}</td><td class="n">${money(l.amount)}</td></tr>`).join("")||'<tr><td colspan="6" class="qd-mute">No products yet.</td></tr>'}
  </tbody><tfoot>
    ${t.shipping?`<tr><td colspan="5" class="n">Shipping</td><td class="n">${money(t.shipping)}</td></tr>`:""}
    <tr><td colspan="5" class="n">Subtotal</td><td class="n">${money(t.subtotal)}</td></tr>
    <tr><td colspan="5" class="n">Tax${num(q.taxPct)?` (${num(q.taxPct)}%)`:""}</td><td class="n">${money(t.tax)}</td></tr>
    <tr class="qd-tot"><td colspan="5" class="n">Total (CAD)</td><td class="n">${money(t.total)}</td></tr></tfoot></table>
  ${q.notes?`<div class="qd-note">${esc(q.notes)}</div>`:""}
  ${inv&&opt.payUrl?`<div class="qd-pay"><div class="qd-k">Pay online</div><a href="${esc(opt.payUrl)}">${esc(opt.payUrl)}</a></div>`:""}
  ${opt.terms&&opt.terms.sections?`<div class="qd-terms"><h2>Terms &amp; Conditions <span class="qd-mute" style="font-weight:400;font-size:11px">· version ${esc(opt.terms.version)}</span></h2>
    ${opt.terms.sections.map((s,i)=>`<h3>${i+1}. ${esc(s.title)}</h3>${fill(s.body).split(/\n+/).map(p=>`<p>${esc(p)}</p>`).join("")}`).join("")}</div>`:""}
  <div class="qd-foot">${inv?"Thank you for your business.":"Prices in Canadian dollars. Quantities may vary within the usual over/under-run allowance."}</div></div>`;
}
// opens a clean window with just the document and the print dialog ("Save as PDF" downloads it)
function print(doc,title){
  const w=window.open("","_blank");if(!w)return false;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700&family=Figtree:wght@400;500;600;700&display=swap">
    <style>@page{margin:14mm}body{margin:0;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}${CSS}</style></head>
    <body>${doc}<script>window.onload=function(){setTimeout(function(){window.print()},350)}<\/script></body></html>`);
  w.document.close();return true;
}
const api={totals,details,html,print,CSS,money,fmtD};
if(typeof module==="object"&&module.exports)module.exports=api;else root.QuoteDoc=api;
})(typeof window!=="undefined"?window:globalThis);
