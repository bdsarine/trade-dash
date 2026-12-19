export function buildDemoTrkyPayload(symbol = "QQQ", lookback = 252) {
  const totalDays = Math.max(lookback + 90, 420);
  const dates = [];
  const d = new Date();
  d.setHours(0, 0, 0, 0);

  while (dates.length < totalDays) {
    const day = d.getDay();
    if (day !== 0 && day !== 6) {
      dates.unshift(d.toISOString().slice(0, 10));
    }
    d.setDate(d.getDate() - 1);
  }

  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const targetPrice = { QQQ: 585, SPY: 605, SPXL: 175, TQQQ: 86, IWM: 230 }[symbol] || 300;
  const rawClose = [];
  const vixRatio = [];
  const hull = [];
  const bearFlags = [];

  let p = 100.0;
  let vr = 1.12;
  for (let i = 0; i < totalDays; i++) {
    const inStress1 = i > totalDays - 210 && i < totalDays - 170;
    const inStress2 = i > totalDays - 55 && i < totalDays - 12;
    const stress = inStress1 || inStress2;

    const drift = stress ? -0.0038 : 0.0009;
    const vol = stress ? 0.015 : 0.0075;
    p = Math.max(20, p * (1 + drift + (rand() - 0.5) * 2 * vol));
    rawClose.push(p);

    const targetVr = stress ? 0.94 : 1.14;
    vr = vr * 0.85 + targetVr * 0.15 + (rand() - 0.5) * 0.035;
    vixRatio.push(vr);
    bearFlags.push(stress);
  }

  // Scale synthetic path so final price matches realistic targetPrice
  const scale = targetPrice / rawClose[totalDays - 1];
  const close = rawClose.map((v) => v * scale);

  for (let i = 0; i < totalDays; i++) {
    const start = Math.max(0, i - 18);
    let s = 0;
    for (let j = start; j <= i; j++) s += vixRatio[j];
    hull.push(s / (i - start + 1));
  }

  const startIdx = totalDays - lookback;
  const priceSeries = [];
  const smaSeries = [];
  const vixSeries = [];
  const hullSeries = [];
  const markers = [];
  const regimeSpans = [];
  const recentSignals = [];

  let pos = 1;
  let spanStart = null;
  let trades = 0;

  for (let i = startIdx; i < totalDays; i++) {
    const t = dates[i];
    const px = Number(close[i].toFixed(2));
    priceSeries.push({ time: t, value: px });

    let s50 = 0;
    for (let j = i - 49; j <= i; j++) s50 += close[j];
    smaSeries.push({ time: t, value: Number((s50 / 50).toFixed(2)) });

    vixSeries.push({ time: t, value: Number(vixRatio[i].toFixed(4)) });
    hullSeries.push({ time: t, value: Number(hull[i].toFixed(4)) });

    const f2 = bearFlags[i];
    if (f2 && spanStart === null) spanStart = t;
    else if (!f2 && spanStart !== null) {
      regimeSpans.push({ start: spanStart, end: t, label: "Bear Regime", color: "rgba(242, 54, 69, 0.15)" });
      spanStart = null;
    }

    const hBull = hull[i] > hull[i - 2];
    const hBear = hull[i] < hull[i - 2];
    if (hBear && f2 && pos === 1) {
      pos = 0;
      markers.push({ time: t, price: px, label: "EXIT", kind: "trade", position: "aboveBar", shape: "arrowDown", color: "#d500f9" });
      recentSignals.push({ time: t, type: "SELL (Risk-Off)", price: px, vix_ratio: Number(vixRatio[i].toFixed(2)), tone: "negative" });
    } else if (hBull && !f2 && pos === 0) {
      pos = 1;
      trades++;
      markers.push({ time: t, price: px, label: "LONG", kind: "trade", position: "belowBar", shape: "arrowUp", color: "#2979ff" });
      recentSignals.push({ time: t, type: "BUY", price: px, vix_ratio: Number(vixRatio[i].toFixed(2)), tone: "positive" });
    }

    if (i === totalDays - 58 || i === totalDays - 213) {
      markers.push({ time: t, price: px, label: "Major Top", kind: "overlay", position: "aboveBar", shape: "arrowDown", color: "#ff5252" });
    }
    if (i === totalDays - 14 || i === totalDays - 172) {
      markers.push({ time: t, price: px, label: "Major Bottom", kind: "overlay", position: "belowBar", shape: "arrowUp", color: "#00bfa5" });
    }
  }
  if (spanStart !== null) {
    regimeSpans.push({ start: spanStart, end: dates[totalDays - 1], label: "Bear Regime", color: "rgba(242, 54, 69, 0.15)" });
  }

  const last = totalDays - 1;
  return {
    id: "trky_1001_v3",
    title: `TRKY 1001 DAY v3 · ${symbol} (Demo Preview)`,
    symbol,
    source: "demo-fallback",
    as_of: dates[last],
    last_price: Number(close[last].toFixed(2)),
    daily_change_pct: Number((((close[last] / close[last - 1]) - 1) * 100).toFixed(2)),
    score: 1,
    status_label: "RISK-ON / LONG",
    status_color: "#00c853",
    position: pos === 1 ? "LONG" : "CASH",
    metrics: [
      { label: "VIX3M / VIX", value: vixRatio[last].toFixed(2), delta: "Bull Hull", tone: "positive" },
      { label: "Breadth Z (RSP/SPY)", value: "+0.48", delta: "Bull", tone: "positive" },
      { label: "HY Credit OAS Z", value: "-0.31", delta: "Calm", tone: "positive" },
      { label: "Bear Regime", value: "CLEAR", delta: "HOLD", tone: "positive" }
    ],
    vol_metrics: [
      { label: "VIX (1M)", value: "15.40", delta: "Calm", tone: "positive" },
      { label: "VIX3M (3M)", value: "17.75", delta: "Contango", tone: "positive" },
      { label: "VVIX", value: "88.2", delta: "Normal", tone: "neutral" },
      { label: "HY Credit OAS", value: "3.28%", delta: "Stable", tone: "positive" }
    ],
    backtest: {
      strat_cagr_pct: 19.4,
      bh_cagr_pct: 14.8,
      strat_max_dd_pct: -8.6,
      bh_max_dd_pct: -18.2,
      sharpe: 1.42,
      trades: Math.max(trades, 2),
      closed_wins: Math.max(trades - 1, 1)
    },
    price_series: priceSeries,
    overlays: [{ name: "50d Trend SMA", color: "rgba(226, 232, 240, 0.45)", dashed: true, data: smaSeries }],
    vix_ratio_series: vixSeries,
    vix_hull_series: hullSeries,
    markers,
    regime_spans: regimeSpans,
    recent_signals: recentSignals.slice(-10).reverse()
  };
}
