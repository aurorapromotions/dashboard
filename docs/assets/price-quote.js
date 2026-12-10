/**
 * Promo product pricing (Aurora Promotions).
 * All cost inputs are NET costs. Margin is applied per cost type:
 *   sell = net / (1 - margin)     e.g. 40% -> net / 0.6, 20% -> net / 0.8
 *   - Unit cost and run charge (per unit): unitMargin, default 40%
 *   - Setup and other fixed costs (LTM, second setup), whole order: fixedMargin, default 20%
 *   - Shipping, whole order: no margin, passed through at cost
 * Final unit price = unit sell + run sell + (setup sell + other fixed sell) / qty + shipping / qty
 *
 * Copied from the Price Calculator handoff without changing the formulas. Loaded by
 * price-calculator/index.html as window.AuroraPricing (and by Node's require() for testing).
 */
(function (root) {
  'use strict';

  const DEFAULT_UNIT_MARGIN = 0.40;
  const DEFAULT_FIXED_MARGIN = 0.20;
  const MARGIN_OPTIONS = [0.40, 0.35, 0.30, 0.25]; // quick picks for unit & run margin
  const MAX_MARGIN = 0.95;

  const money = v => Math.max(0, Number(v) || 0);                        // blank/negative -> 0
  const clampMargin = (v, def) =>
    Math.min(MAX_MARGIN, Math.max(0, v === undefined || v === null || v === "" ? def : Number(v) || 0));

  function priceQuote({
    qty, unitNet, runCharge, setup, otherFixed, shipping,
    unitMargin = DEFAULT_UNIT_MARGIN, fixedMargin = DEFAULT_FIXED_MARGIN,
  } = {}) {
    const q = Math.max(1, Math.floor(Number(qty) || 0));                  // 0/blank -> 1
    const mU = clampMargin(unitMargin, DEFAULT_UNIT_MARGIN);
    const mF = clampMargin(fixedMargin, DEFAULT_FIXED_MARGIN);
    const net = { unit: money(unitNet), run: money(runCharge), setup: money(setup), otherFixed: money(otherFixed), shipping: money(shipping) };

    const sell = {
      unit: net.unit / (1 - mU),
      run: net.run / (1 - mU),
      setup: net.setup / (1 - mF),
      otherFixed: net.otherFixed / (1 - mF),
      shipping: net.shipping,                                            // no margin
    };

    const priceBeforeShipping = (sell.unit + sell.run) * q + sell.setup + sell.otherFixed;
    const costBeforeShipping = (net.unit + net.run) * q + net.setup + net.otherFixed;
    const totalPrice = priceBeforeShipping + sell.shipping;
    const marginAmount = priceBeforeShipping - costBeforeShipping;       // shipping excluded

    return {
      qty: q, unitMargin: mU, fixedMargin: mF, net, sell,
      unitPriceBeforeShipping: priceBeforeShipping / q,
      shippingPerUnit: sell.shipping / q,
      finalUnitPrice: totalPrice / q,
      priceBeforeShipping, costBeforeShipping, totalPrice, marginAmount,
      overallMarginPct: priceBeforeShipping > 0 ? (marginAmount / priceBeforeShipping) * 100 : 0,
    };
  }

  /**
   * Currency: final prices are always in CAD. Costs/prices entered in USD are converted at USD_TO_CAD.
   */
  const USD_TO_CAD = 1.44;
  const toCad = (v, currency) => money(v) * (currency === 'USD' ? USD_TO_CAD : 1);

  /**
   * Promo industry price codes: each letter pair is the distributor's margin on a coded (catalogue) price.
   *   P/A 50%, Q/B 45%, R/C 40%, S/D 35%, T/E 30%, U/F 25%, V/G 20%, W/H 15%, X/I 10%
   */
  const CODES = [['P', 'A', 0.50], ['Q', 'B', 0.45], ['R', 'C', 0.40], ['S', 'D', 0.35], ['T', 'E', 0.30],
    ['U', 'F', 0.25], ['V', 'G', 0.20], ['W', 'H', 0.15], ['X', 'I', 0.10]];
  const codeMargin = c => { const k = String(c || '').toUpperCase(); const r = CODES.find(x => x[0] === k || x[1] === k || x[0] + '/' + x[1] === k); return r ? r[2] : null; };

  /**
   * Coded prices: the amounts are already the selling prices (catalogue price), each with its code.
   *   sell = coded price, net cost = coded price x (1 - code margin), profit = the difference.
   * Shipping is passed through at cost. Returns the same shape as priceQuote, plus margins per line.
   */
  function codedQuote({ qty, unitNet, runCharge, setup, otherFixed, shipping, codes = {} } = {}) {
    const q = Math.max(1, Math.floor(Number(qty) || 0));
    const m = k => { const v = codeMargin(codes[k]); return v === null ? (k === 'setup' || k === 'otherFixed' ? DEFAULT_FIXED_MARGIN : DEFAULT_UNIT_MARGIN) : v; };
    const margins = { unit: m('unit'), run: m('run'), setup: m('setup'), otherFixed: m('otherFixed') };
    const sell = { unit: money(unitNet), run: money(runCharge), setup: money(setup), otherFixed: money(otherFixed), shipping: money(shipping) };
    const net = { unit: sell.unit * (1 - margins.unit), run: sell.run * (1 - margins.run), setup: sell.setup * (1 - margins.setup),
      otherFixed: sell.otherFixed * (1 - margins.otherFixed), shipping: sell.shipping };
    const priceBeforeShipping = (sell.unit + sell.run) * q + sell.setup + sell.otherFixed;
    const costBeforeShipping = (net.unit + net.run) * q + net.setup + net.otherFixed;
    const totalPrice = priceBeforeShipping + sell.shipping;
    const marginAmount = priceBeforeShipping - costBeforeShipping;
    return {
      qty: q, unitMargin: margins.unit, fixedMargin: margins.setup, margins, net, sell,
      unitPriceBeforeShipping: priceBeforeShipping / q,
      shippingPerUnit: sell.shipping / q,
      finalUnitPrice: totalPrice / q,
      priceBeforeShipping, costBeforeShipping, totalPrice, marginAmount,
      overallMarginPct: priceBeforeShipping > 0 ? (marginAmount / priceBeforeShipping) * 100 : 0,
    };
  }

  const api = { DEFAULT_UNIT_MARGIN, DEFAULT_FIXED_MARGIN, MARGIN_OPTIONS, MAX_MARGIN, priceQuote, USD_TO_CAD, toCad, CODES, codeMargin, codedQuote };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AuroraPricing = api;
})(typeof window !== 'undefined' ? window : globalThis);
