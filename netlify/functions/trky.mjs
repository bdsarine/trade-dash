const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "application/json,text/csv,*/*"
};

async function fetchWithTimeout(url, options = {}, timeoutMs = 3500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function parseDateToIso(str) {
  const s = (str || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) {
    return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  }
  return null;
}

async function fetchYahooOnce(host, ticker, range, timeoutMs) {
  const url = `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    ticker
  )}?range=${range}&interval=1d&includePrePost=false`;

  const res = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, timeoutMs);
  if (!res.ok) throw new Error(`Yahoo ${host} HTTP ${res.status} for ${ticker}`);
  const json = await res.json();
  const result = json?.chart?.result?.[0];
  if (!result || !result.timestamp) throw new Error(`No Yahoo data for ${ticker}`);

  const timestamps = result.timestamp;
  const adj = result.indicators?.adjclose?.[0]?.adjclose;
  const rawClose = result.indicators?.quote?.[0]?.close;
  const closes = adj && adj.length === timestamps.length ? adj : rawClose;

  const map = new Map();
  for (let i = 0; i < timestamps.length; i++) {
    const val = closes?.[i];
    if (val !== null && val !== undefined && Number.isFinite(val)) {
      const dt = new Date(timestamps[i] * 1000).toISOString().slice(0, 10);
      map.set(dt, Number(val));
    }
  }
  if (map.size < 30) throw new Error(`Too few Yahoo bars for ${ticker}`);
  return map;
}

async function fetchStooqSeries(ticker, timeoutMs = 3000) {
  const clean = ticker.toLowerCase().replace(/^\^/, "");
  const stooqSym = clean.includes(".") ? clean : `${clean}.us`;
  const url = `https://stooq.com/q/d/l/?s=${encodeURIComponent(stooqSym)}&i=d`;
  const res = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, timeoutMs);
  if (!res.ok) throw new Error(`Stooq HTTP ${res.status} for ${ticker}`);
  const text = await res.text();
  const lines = text.split(/\r?\n/);
  const map = new Map();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const cols = line.split(",");
    if (cols.length < 5) continue;
    const dt = parseDateToIso(cols[0]);
    const val = Number(cols[4]);
    if (dt && Number.isFinite(val) && val > 0) {
      map.set(dt, val);
    }
  }
  if (map.size < 30) throw new Error(`Too few Stooq bars for ${ticker}`);
  return map;
}

async function fetchEquitySeries(ticker, range = "2y") {
  try {
    return await fetchYahooOnce("query2", ticker, range, 3200);
  } catch {
    try {
      return await fetchYahooOnce("query1", ticker, range, 2500);
    } catch {
      return await fetchStooqSeries(ticker, 2500);
    }
  }
}

async function fetchCboeSeries(indexName, yahooFallback, range = "2y") {
  const url = `https://cdn.cboe.com/api/global/us_indices/daily_prices/${indexName}_History.csv`;
  try {
    const res = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, 3000);
    if (!res.ok) throw new Error(`CBOE HTTP ${res.status}`);
    const text = await res.text();
    const lines = text.split(/\r?\n/);
    const map = new Map();
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const cols = line.split(",");
      if (cols.length < 2) continue;
      const dt = parseDateToIso(cols[0]);
      const val = Number(cols[cols.length - 1]);
      if (dt && Number.isFinite(val) && val > 0) {
        map.set(dt, val);
      }
    }
    if (map.size >= 30) return map;
  } catch {
    // Fall through to Yahoo backup
  }
  return await fetchYahooOnce("query2", yahooFallback, range, 2500);
}

async function fetchFredHyOas(startDate) {
  try {
    const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=BAMLH0A0HYM2&cosd=${startDate}`;
    // FRED stalls requests that send a full browser User-Agent, so use plain headers here.
    const res = await fetchWithTimeout(url, { headers: { Accept: "text/csv,*/*" } }, 2500);
    if (!res.ok) return new Map();
    const text = await res.text();
    const map = new Map();
    const lines = text.split(/\r?\n/);
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const parts = line.split(",");
      const dt = parseDateToIso(parts[0]);
      const valStr = parts[1];
      if (!dt || !valStr || valStr === ".") continue;
      const num = Number(valStr);
      if (Number.isFinite(num)) map.set(dt, num);
    }
    return map;
  } catch {
    return new Map();
  }
}

function alignSeries(dates, map, defaultVal = NaN) {
  const out = new Array(dates.length).fill(defaultVal);
  if (!map || map.size === 0) return out;
  let lastVal = NaN;
  const sortedKeys = Array.from(map.keys()).sort();
  let k = 0;
  for (let i = 0; i < dates.length; i++) {
    const d = dates[i];
    while (k < sortedKeys.length && sortedKeys[k] <= d) {
      lastVal = map.get(sortedKeys[k]);
      k++;
    }
    out[i] = lastVal;
  }
  const firstValid = out.find((v) => Number.isFinite(v));
  if (firstValid !== undefined) {
    for (let i = 0; i < out.length && !Number.isFinite(out[i]); i++) {
      out[i] = firstValid;
    }
  }
  return out;
}

function sma(arr, len) {
  const out = new Array(arr.length).fill(NaN);
  let sum = 0;
  let valid = 0;
  for (let i = 0; i < arr.length; i++) {
    if (Number.isFinite(arr[i])) {
      sum += arr[i];
      valid++;
    }
    if (i >= len && Number.isFinite(arr[i - len])) {
      sum -= arr[i - len];
      valid--;
    }
    if (i >= len - 1 && valid === len) out[i] = sum / len;
  }
  return out;
}

function stdev(arr, len) {
  const out = new Array(arr.length).fill(NaN);
  for (let i = len - 1; i < arr.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = i - len + 1; j <= i; j++) {
      if (!Number.isFinite(arr[j])) {
        ok = false;
        break;
      }
      sum += arr[j];
    }
    if (!ok) continue;
    const mean = sum / len;
    let sq = 0;
    for (let j = i - len + 1; j <= i; j++) {
      const diff = arr[j] - mean;
      sq += diff * diff;
    }
    out[i] = Math.sqrt(sq / len);
  }
  return out;
}

function wma(arr, len) {
  const out = new Array(arr.length).fill(NaN);
  const denom = (len * (len + 1)) / 2;
  for (let i = len - 1; i < arr.length; i++) {
    let weighted = 0;
    let ok = true;
    for (let k = 0; k < len; k++) {
      const v = arr[i - len + 1 + k];
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      weighted += v * (k + 1);
    }
    if (ok) out[i] = weighted / denom;
  }
  return out;
}

function hma(arr, len) {
  const half = Math.max(1, Math.floor(len / 2));
  const sqrtLen = Math.max(1, Math.round(Math.sqrt(len)));
  const wHalf = wma(arr, half);
  const wFull = wma(arr, len);
  const diff = arr.map((_, i) =>
    Number.isFinite(wHalf[i]) && Number.isFinite(wFull[i]) ? 2 * wHalf[i] - wFull[i] : NaN
  );
  return wma(diff, sqrtLen);
}

function linreg(arr, len) {
  const out = new Array(arr.length).fill(NaN);
  const xMean = (len - 1) / 2;
  let denom = 0;
  for (let k = 0; k < len; k++) denom += (k - xMean) ** 2;

  for (let i = len - 1; i < arr.length; i++) {
    let ySum = 0;
    let ok = true;
    for (let k = 0; k < len; k++) {
      const v = arr[i - len + 1 + k];
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      ySum += v;
    }
    if (!ok) continue;
    const yMean = ySum / len;
    let num = 0;
    for (let k = 0; k < len; k++) {
      num += (k - xMean) * (arr[i - len + 1 + k] - yMean);
    }
    const slope = num / denom;
    const intercept = yMean - slope * xMean;
    out[i] = intercept + slope * (len - 1);
  }
  return out;
}

function rma(arr, len) {
  const out = new Array(arr.length).fill(NaN);
  const alpha = 1 / len;
  let prev = NaN;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (!Number.isFinite(v)) continue;
    prev = Number.isFinite(prev) ? alpha * v + (1 - alpha) * prev : v;
    out[i] = prev;
  }
  return out;
}

function rollingCorr(a, b, len) {
  const out = new Array(a.length).fill(NaN);
  for (let i = len - 1; i < a.length; i++) {
    let sa = 0;
    let sb = 0;
    let ok = true;
    for (let j = i - len + 1; j <= i; j++) {
      if (!Number.isFinite(a[j]) || !Number.isFinite(b[j])) {
        ok = false;
        break;
      }
      sa += a[j];
      sb += b[j];
    }
    if (!ok) continue;
    const ma = sa / len;
    const mb = sb / len;
    let cov = 0;
    let va = 0;
    let vb = 0;
    for (let j = i - len + 1; j <= i; j++) {
      const da = a[j] - ma;
      const db = b[j] - mb;
      cov += da * db;
      va += da * da;
      vb += db * db;
    }
    out[i] = va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0;
  }
  return out;
}

function rollingMax(arr, len) {
  const out = new Array(arr.length).fill(NaN);
  for (let i = len - 1; i < arr.length; i++) {
    let m = -Infinity;
    for (let j = i - len + 1; j <= i; j++) if (arr[j] > m) m = arr[j];
    out[i] = m;
  }
  return out;
}

function rollingMin(arr, len) {
  const out = new Array(arr.length).fill(NaN);
  for (let i = len - 1; i < arr.length; i++) {
    let m = Infinity;
    for (let j = i - len + 1; j <= i; j++) if (arr[j] < m) m = arr[j];
    out[i] = m;
  }
  return out;
}

function computeTrkyPayload(symbol, dates, seriesMap, lookback) {
  const n = dates.length;
  const close = seriesMap.symbol;
  const spy = seriesMap.spy;
  const rsp = seriesMap.rsp;
  const gld = seriesMap.gld;
  const hyg = seriesMap.hyg;
  const ief = seriesMap.ief;
  const vix = seriesMap.vix;
  const vix3m = seriesMap.vix3m;
  const vvix = seriesMap.vvix;
  const fredOas = seriesMap.fredOas;

  const vixRatio = close.map((_, i) => (vix[i] > 0 ? vix3m[i] / vix[i] : 1.0));
  const hyOas = close.map((_, i) =>
    Number.isFinite(fredOas[i]) ? fredOas[i] : hyg[i] > 0 ? (ief[i] / hyg[i]) * 10.0 : 4.0
  );

  const breadthRatio = close.map((_, i) => (spy[i] > 0 ? rsp[i] / spy[i] : 1.0));
  const bSma = sma(breadthRatio, 10);
  const bStd = stdev(breadthRatio, 10);
  const breadthZ = breadthRatio.map((v, i) =>
    Number.isFinite(bStd[i]) && bStd[i] > 0 ? (v - bSma[i]) / bStd[i] : 0
  );

  const hSma = sma(hyOas, 20);
  const hStd = stdev(hyOas, 20);
  const hyZ = hyOas.map((v, i) =>
    Number.isFinite(hStd[i]) && hStd[i] > 0 ? (v - hSma[i]) / hStd[i] : 0
  );

  const hull = hma(vixRatio, 30);
  const trendSma = sma(close, 50);
  const sma20 = sma(close, 20);
  const vixSma20 = sma(vix, 20);
  const rspSma20 = sma(rsp, 20);

  const logRet = close.map((v, i) => (i > 0 && v > 0 && close[i - 1] > 0 ? Math.log(v / close[i - 1]) : 0));
  const hvStd = stdev(logRet, 20);
  const vixLR = linreg(vixRatio, 50);
  const vixAbsDiff = vixRatio.map((v, i) => (i > 0 ? Math.abs(v - vixRatio[i - 1]) : 0));
  const vixMove = rma(vixAbsDiff, 14);
  const closeHi15 = rollingMax(close, 15);
  const vixLo15 = rollingMin(vix, 15);

  const cVixGld = rollingCorr(vix, gld, 20);
  const cVvixGld = rollingCorr(vvix, gld, 20);
  const cVixVvix = rollingCorr(vix, vvix, 20);

  const majorTop = new Array(n).fill(false);
  const swingHigh = new Array(n).fill(false);
  const majorBottom = new Array(n).fill(false);

  let prevTopRaw = false;
  let prevKerbRaw = false;
  let prevBotRaw = false;

  for (let i = 1; i < n; i++) {
    const annHv = Number.isFinite(hvStd[i]) ? hvStd[i] * Math.sqrt(252) : 0.16;
    const hvScale = Math.max(0.5, Math.min(2.0, annHv / 0.16));
    const complBand =
      Number.isFinite(vixLR[i]) && Number.isFinite(vixMove[i])
        ? vixLR[i] + vixMove[i] * 2.0 * hvScale
        : Infinity;

    const priceHi = Number.isFinite(closeHi15[i - 1]) && close[i] >= closeHi15[i - 1];
    const vixDiv =
      priceHi &&
      i >= 3 &&
      Number.isFinite(vixLo15[i - 1]) &&
      vix[i] > vixLo15[i - 1] * 1.1 &&
      vix[i] > vix[i - 3];
    const vixCompl = vixRatio[i] > complBand && priceHi;
    const topRaw = Boolean(vixCompl || vixDiv);
    majorTop[i] = topRaw && !prevTopRaw;
    prevTopRaw = topRaw;

    const kerbRaw =
      cVixGld[i] > 0.35 &&
      cVvixGld[i] > 0.35 &&
      cVixVvix[i] > 0.5 &&
      Number.isFinite(sma20[i]) &&
      close[i] > sma20[i];
    swingHigh[i] = Boolean(kerbRaw && !prevKerbRaw);
    prevKerbRaw = kerbRaw;

    const vixPanic =
      vixRatio[i] < 0.95 || (Number.isFinite(vixSma20[i]) && vix[i] > vixSma20[i] * 1.2);
    const rspOs = Number.isFinite(rspSma20[i]) && rsp[i] < rspSma20[i] * 0.96;
    const botRaw = Boolean(vixPanic && rspOs && close[i] > close[i - 1]);
    majorBottom[i] = botRaw && !prevBotRaw;
    prevBotRaw = botRaw;
  }

  const breadthBearArr = new Array(n).fill(false);
  const hyStressArr = new Array(n).fill(false);
  const filter2Arr = new Array(n).fill(false);
  const hullBullArr = new Array(n).fill(false);
  const posArr = new Array(n).fill(0);
  const oscArr = new Array(n).fill(0);
  const actionArr = new Array(n).fill("");

  let bBear = false;
  let hStress = false;
  let pos = 0;
  let lastExit = -1000;
  let lastBot = -1000;

  for (let i = 2; i < n; i++) {
    if (!Number.isFinite(hull[i]) || !Number.isFinite(hull[i - 2]) || !Number.isFinite(trendSma[i])) {
      continue;
    }

    if (breadthZ[i] < -0.5) bBear = true;
    else if (breadthZ[i] > 0.25) bBear = false;

    const hyRising = i >= 5 && hyOas[i] > hyOas[i - 5];
    if (hyZ[i] > 1.0 && hyRising) hStress = true;
    else if (hyZ[i] < 0.25) hStress = false;

    const f2 = bBear || hStress;
    if (majorBottom[i]) lastBot = i;

    const hBull = hull[i] > hull[i - 2];
    const hBear = hull[i] < hull[i - 2];
    const trendOk = close[i] > trendSma[i] || vixRatio[i] >= 1.14;
    const longGate = !f2 || trendOk;
    const cooldownOk = i - lastExit >= 7;
    const washoutOk = i - lastBot <= 3;

    if (hBull && ((longGate && cooldownOk) || washoutOk) && pos === 0) {
      pos = 1;
      actionArr[i] = washoutOk && !(longGate && cooldownOk) ? "BUY (Washout)" : "BUY";
    } else if (hBear && f2 && pos === 1) {
      pos = 0;
      lastExit = i;
      actionArr[i] = "SELL (Risk-Off)";
    }

    breadthBearArr[i] = bBear;
    hyStressArr[i] = hStress;
    filter2Arr[i] = f2;
    hullBullArr[i] = hBull;
    posArr[i] = pos;
    oscArr[i] = hBull && !f2 ? 1 : hBear && f2 ? -1 : 0;
  }

  const startIdx = Math.max(0, n - lookback);
  const viewLen = n - startIdx;

  let eqStrat = 1.0;
  let eqBh = 1.0;
  let peakStrat = 1.0;
  let peakBh = 1.0;
  let maxDdStrat = 0.0;
  let maxDdBh = 0.0;
  const stratRets = [];
  let tradeCount = 0;
  let wins = 0;
  let entryPrice = null;

  for (let i = startIdx; i < n; i++) {
    if (actionArr[i].startsWith("BUY")) {
      tradeCount++;
      entryPrice = close[i];
    } else if (actionArr[i].startsWith("SELL") && entryPrice !== null) {
      if (close[i] > entryPrice) wins++;
      entryPrice = null;
    }

    if (i > startIdx && close[i - 1] > 0) {
      const r = close[i] / close[i - 1] - 1;
      const prevPos = posArr[i - 1];
      const flip = Math.abs(posArr[i] - prevPos);
      const sr = r * prevPos - flip * 0.0005;
      stratRets.push(sr);

      eqStrat *= 1 + sr;
      eqBh *= 1 + r;
      if (eqStrat > peakStrat) peakStrat = eqStrat;
      if (eqBh > peakBh) peakBh = eqBh;
      const ddS = eqStrat / peakStrat - 1;
      const ddB = eqBh / peakBh - 1;
      if (ddS < maxDdStrat) maxDdStrat = ddS;
      if (ddB < maxDdBh) maxDdBh = ddB;
    }
  }

  const years = Math.max(viewLen / 252, 0.1);
  const cagrStrat = Math.pow(eqStrat, 1 / years) - 1;
  const cagrBh = Math.pow(eqBh, 1 / years) - 1;
  const meanSr = stratRets.length ? stratRets.reduce((a, b) => a + b, 0) / stratRets.length : 0;
  const varSr = stratRets.length
    ? stratRets.reduce((a, b) => a + (b - meanSr) ** 2, 0) / stratRets.length
    : 0;
  const sharpe = varSr > 0 ? (meanSr / Math.sqrt(varSr)) * Math.sqrt(252) : 0;

  const priceSeries = [];
  const smaSeries = [];
  const vixRatioSeries = [];
  const hullSeries = [];
  const markers = [];
  const regimeSpans = [];
  const recentSignals = [];

  let spanStart = null;
  for (let i = startIdx; i < n; i++) {
    const t = dates[i];
    const p = Number(close[i].toFixed(2));
    priceSeries.push({ time: t, value: p });

    if (Number.isFinite(trendSma[i])) {
      smaSeries.push({ time: t, value: Number(trendSma[i].toFixed(2)) });
    }
    if (Number.isFinite(vixRatio[i])) {
      vixRatioSeries.push({ time: t, value: Number(vixRatio[i].toFixed(4)) });
    }
    if (Number.isFinite(hull[i])) {
      hullSeries.push({ time: t, value: Number(hull[i].toFixed(4)) });
    }

    if (filter2Arr[i] && spanStart === null) {
      spanStart = t;
    } else if (!filter2Arr[i] && spanStart !== null) {
      regimeSpans.push({ start: spanStart, end: t, label: "Bear Regime", color: "rgba(242, 54, 69, 0.15)" });
      spanStart = null;
    }

    if (actionArr[i].startsWith("BUY")) {
      const shortLbl = actionArr[i].includes("Washout") ? "LONG*" : "LONG";
      markers.push({ time: t, price: p, label: shortLbl, kind: "trade", position: "belowBar", shape: "arrowUp", color: "#2979ff" });
      recentSignals.push({ time: t, type: actionArr[i], price: p, vix_ratio: Number(vixRatio[i].toFixed(2)), tone: "positive" });
    } else if (actionArr[i].startsWith("SELL")) {
      markers.push({ time: t, price: p, label: "EXIT", kind: "trade", position: "aboveBar", shape: "arrowDown", color: "#d500f9" });
      recentSignals.push({ time: t, type: actionArr[i], price: p, vix_ratio: Number(vixRatio[i].toFixed(2)), tone: "negative" });
    }

    if (majorTop[i]) {
      markers.push({ time: t, price: p, label: "Major Top", kind: "overlay", position: "aboveBar", shape: "arrowDown", color: "#ff5252" });
    }
    if (swingHigh[i]) {
      markers.push({ time: t, price: p, label: "Kerb Top", kind: "overlay", position: "aboveBar", shape: "circle", color: "#e91e63" });
    }
    if (majorBottom[i]) {
      markers.push({ time: t, price: p, label: "Major Bottom", kind: "overlay", position: "belowBar", shape: "arrowUp", color: "#00bfa5" });
    }
  }
  if (spanStart !== null) {
    regimeSpans.push({
      start: spanStart,
      end: dates[n - 1],
      label: "Bear Regime",
      color: "rgba(242, 54, 69, 0.15)"
    });
  }

  const last = n - 1;
  const osc = oscArr[last];
  const stateMap = {
    1: { label: "RISK-ON / LONG", color: "#00c853" },
    0: { label: "REDUCE / MIXED", color: "#ffb300" },
    "-1": { label: "RISK-OFF / CASH", color: "#ff1744" }
  };
  const st = stateMap[String(osc)] || stateMap["0"];

  return {
    id: "trky_1001_v3",
    title: `TRKY 1001 DAY v3 · ${symbol}`,
    symbol,
    source: "live-netlify",
    as_of: dates[last],
    last_price: Number(close[last].toFixed(2)),
    daily_change_pct:
      last > 0 && close[last - 1] > 0
        ? Number((((close[last] / close[last - 1]) - 1) * 100).toFixed(2))
        : 0,
    score: osc,
    status_label: st.label,
    status_color: st.color,
    position: posArr[last] === 1 ? "LONG" : "CASH",
    metrics: [
      {
        label: "VIX3M / VIX",
        value: vixRatio[last].toFixed(2),
        delta: hullBullArr[last] ? "Bull Hull" : "Bear Hull",
        tone: hullBullArr[last] ? "positive" : "negative"
      },
      {
        label: "Breadth Z (RSP/SPY)",
        value: breadthZ[last].toFixed(2),
        delta: breadthBearArr[last] ? "Bear" : "Bull",
        tone: breadthBearArr[last] ? "negative" : "positive"
      },
      {
        label: "HY Credit OAS Z",
        value: hyZ[last].toFixed(2),
        delta: hyStressArr[last] ? "Stress" : "Calm",
        tone: hyStressArr[last] ? "negative" : "positive"
      },
      {
        label: "Bear Regime",
        value: filter2Arr[last] ? "ACTIVE" : "CLEAR",
        delta: actionArr[last] || "HOLD",
        tone: filter2Arr[last] ? "warning" : "positive"
      }
    ],
    vol_metrics: [
      { label: "VIX (1M)", value: vix[last].toFixed(2), delta: vix[last] > 20 ? "Elevated" : "Calm", tone: vix[last] > 20 ? "warning" : "positive" },
      { label: "VIX3M (3M)", value: vix3m[last].toFixed(2), delta: vixRatio[last] >= 1 ? "Contango" : "Backwardation", tone: vixRatio[last] >= 1 ? "positive" : "negative" },
      { label: "VVIX", value: vvix[last].toFixed(1), delta: vvix[last] > 105 ? "Hedging Bid" : "Normal", tone: vvix[last] > 105 ? "warning" : "neutral" },
      { label: "HY Credit OAS", value: hyOas[last].toFixed(2) + "%", delta: hyStressArr[last] ? "Widening" : "Stable", tone: hyStressArr[last] ? "negative" : "positive" }
    ],
    backtest: {
      strat_cagr_pct: Number((cagrStrat * 100).toFixed(1)),
      bh_cagr_pct: Number((cagrBh * 100).toFixed(1)),
      strat_max_dd_pct: Number((maxDdStrat * 100).toFixed(1)),
      bh_max_dd_pct: Number((maxDdBh * 100).toFixed(1)),
      sharpe: Number(sharpe.toFixed(2)),
      trades: tradeCount,
      closed_wins: wins
    },
    price_series: priceSeries,
    overlays: [
      {
        name: "50d Trend SMA",
        color: "rgba(226, 232, 240, 0.45)",
        dashed: true,
        data: smaSeries
      }
    ],
    vix_ratio_series: vixRatioSeries,
    vix_hull_series: hullSeries,
    markers,
    regime_spans: regimeSpans,
    recent_signals: recentSignals.slice(-10).reverse()
  };
}

function rangeForLookback(lookback) {
  // Extra history beyond the lookback window warms up the 50-bar indicators.
  if (lookback <= 400) return { range: "2y", years: 2 };
  if (lookback <= 1000) return { range: "5y", years: 5 };
  return { range: "10y", years: 10 };
}

function startDateForYears(years) {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
}

// Secondary inputs are optional: if a source fails, fall back to an empty series
// so the indicator still renders for the requested symbol.
async function optionalSeries(promise) {
  try {
    return await promise;
  } catch {
    return new Map();
  }
}

export default async (request) => {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "public, max-age=300"
  };

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }

  try {
    const url = new URL(request.url);
    const rawSym = (url.searchParams.get("symbol") || "QQQ").toUpperCase().replace(/[^A-Z0-9^.\-]/g, "");
    const symbol = rawSym || "QQQ";
    const lookback = Math.max(60, Math.min(1260, parseInt(url.searchParams.get("lookback") || "252", 10) || 252));
    const { range, years } = rangeForLookback(lookback);
    const startDate = startDateForYears(years);

    const [
      symMap,
      spyMap,
      rspMap,
      gldMap,
      hygMap,
      iefMap,
      vixMap,
      vix3mMap,
      vvixMap,
      fredMap
    ] = await Promise.all([
      fetchEquitySeries(symbol, range),
      symbol === "SPY" ? Promise.resolve(null) : optionalSeries(fetchEquitySeries("SPY", range)),
      optionalSeries(fetchEquitySeries("RSP", range)),
      optionalSeries(fetchEquitySeries("GLD", range)),
      optionalSeries(fetchEquitySeries("HYG", range)),
      optionalSeries(fetchEquitySeries("IEF", range)),
      optionalSeries(fetchCboeSeries("VIX", "^VIX", range)),
      optionalSeries(fetchCboeSeries("VIX3M", "^VIX3M", range)),
      optionalSeries(fetchCboeSeries("VVIX", "^VVIX", range)),
      fetchFredHyOas(startDate)
    ]);

    const dates = Array.from(symMap.keys()).sort();
    if (dates.length < 70) {
      throw new Error(`Insufficient history returned for ${symbol} (${dates.length} bars).`);
    }

    const aligned = {
      symbol: alignSeries(dates, symMap),
      spy: alignSeries(dates, spyMap || symMap),
      rsp: alignSeries(dates, rspMap),
      gld: alignSeries(dates, gldMap),
      hyg: alignSeries(dates, hygMap),
      ief: alignSeries(dates, iefMap),
      vix: alignSeries(dates, vixMap),
      vix3m: alignSeries(dates, vix3mMap),
      vvix: alignSeries(dates, vvixMap),
      fredOas: alignSeries(dates, fredMap)
    };

    const payload = computeTrkyPayload(symbol, dates, aligned, lookback);
    return new Response(JSON.stringify(payload), { status: 200, headers });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err?.message || "Failed to compute TRKY 1001 payload" }),
      { status: 500, headers }
    );
  }
};
