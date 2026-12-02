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

  const api = { DEFAULT_UNIT_MARGIN, DEFAULT_FIXED_MARGIN, MARGIN_OPTIONS, MAX_MARGIN, priceQuote };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AuroraPricing = api;
})(typeof window !== 'undefined' ? window : globalThis);
