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
    const res = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, 2500);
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
    for (let j = i - len +
