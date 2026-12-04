// طلقة - hourly public-data refresh.
// Rules: only write values that were parsed and passed a sanity check.
// If a source fails, keep the previous value and record the error.
// Never invent a number, never overwrite a human-verified snapshot.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const OUT = 'data.json';

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

async function getJson(url, ms = 20000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, {
      signal: c.signal,
      headers: { accept: 'application/json', 'user-agent': 'talqa-eg-price-refresh' },
    });
    if (!r.ok) return { error: 'http ' + r.status };
    return { json: await r.json() };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  } finally {
    clearTimeout(t);
  }
}

let prev = {};
if (existsSync(OUT)) {
  try {
    prev = JSON.parse(readFileSync(OUT, 'utf8'));
  } catch {
    prev = {};
  }
}

const now = new Date().toISOString();
const out = {
  fetched_at: now,
  refreshed_at: now,
  values: { ...(prev.values || {}) },
  errors: {},
  notes: {
    scope:
      'Market data only: global gold ounce in USD and the USD/EGP market rate. Jewellers gold, official CBE rates and fuel prices are dated snapshots and are never written by this job.',
    formula: 'egp_per_gram = ounce_usd / 31.1034768 * usd_egp * karat / 24',
  },
};

// 1) Global gold ounce, USD.
const gold = await getJson('https://api.gold-api.com/price/XAU');
const ozUsd = gold.json ? num(gold.json.price) : null;
if (ozUsd && ozUsd > 500 && ozUsd < 50000) {
  out.values.gold_usd_oz = {
    value: ozUsd,
    source: 'https://api.gold-api.com/price/XAU',
    at: gold.json.updatedAt || now,
    at_kind: 'source',
    fetched_at: now,
  };
} else {
  out.errors.gold_usd_oz = gold.error || 'value failed the sanity check';
}

// 2) USD -> EGP market rate.
const fx = await getJson('https://open.er-api.com/v6/latest/USD');
const egp = fx.json && fx.json.rates ? num(fx.json.rates.EGP) : null;
if (egp && egp > 10 && egp < 200) {
  out.values.usd_egp = {
    value: egp,
    source: 'https://open.er-api.com/v6/latest/USD',
    at: fx.json.time_last_update_unix
      ? new Date(fx.json.time_last_update_unix * 1000).toISOString()
      : fx.json.updated_at_utc || now,
    at_kind: 'source',
    fetched_at: now,
  };
  if (fx.json && fx.json.rates && typeof fx.json.rates === 'object') {
    out.values.fx_rates = {
      value: fx.json.rates,
      source: 'https://open.er-api.com/v6/latest/USD',
      at: fx.json.time_last_update_unix
        ? new Date(fx.json.time_last_update_unix * 1000).toISOString()
        : fx.json.updated_at_utc || now,
      at_kind: 'source',
      fetched_at: now,
    };
  }
} else {
  out.errors.usd_egp = fx.error || 'value failed the sanity check';
}

// 3) Gold per gram in EGP, computed from the two values above.
const g = out.values.gold_usd_oz;
const u = out.values.usd_egp;
if (g && u && g.value && u.value) {
  const k24 = (g.value / 31.1034768) * u.value;
  out.values.egp_per_gram = {
    computed: true,
    k24: Math.round(k24),
    k21: Math.round((k24 * 21) / 24),
    k18: Math.round((k24 * 18) / 24),
    k14: Math.round((k24 * 14) / 24),
    gold_pound_21: Math.round(((k24 * 21) / 24) * 8),
    at: g.at,
    at_kind: 'source',
    fetched_at: now,
    computed_from: { gold_at: g.at, fx_at: u.at },
  };
}

writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
