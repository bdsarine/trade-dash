import { buildDemoTrkyPayload } from "./demo-data.js";

const STORAGE_KEY_API = "quantpanel_custom_api_base";

const els = {
  symbolSelect: document.getElementById("symbol-select"),
  customSymbol: document.getElementById("custom-symbol"),
  lookbackSelect: document.getElementById("lookback-select"),
  refreshBtn: document.getElementById("refresh-btn"),
  settingsBtn: document.getElementById("settings-btn"),
  toggleOverlays: document.getElementById("toggle-overlays"),
  banner: document.getElementById("mode-banner"),
  globalStatus: document.getElementById("global-status"),
  globalSymbol: document.getElementById("global-symbol"),
  globalPosition: document.getElementById("global-position"),
  globalFeed: document.getElementById("global-feed"),
  trkyTitle: document.getElementById("trky-title"),
  trkyMeta: document.getElementById("trky-meta"),
  trkyBadge: document.getElementById("trky-badge"),
  trkyKpis: document.getElementById("trky-kpis"),
  trkyBacktest: document.getElementById("trky-backtest"),
  vixKpis: document.getElementById("vix-kpis"),
  vixBadge: document.getElementById("vix-badge"),
  signalTbody: document.getElementById("signal-tbody"),
  chartTrky: document.getElementById("chart-trky"),
  chartVix: document.getElementById("chart-vix"),
  modal: document.getElementById("settings-modal"),
  closeModal: document.getElementById("close-modal"),
  apiBaseInput: document.getElementById("api-base-input"),
  saveApiBtn: document.getElementById("save-api-btn"),
  clearApiBtn: document.getElementById("clear-api-btn")
};

let trkyChart = null;
let vixChart = null;
let lastPayload = null;
let lastBannerMsg = "";

function getApiBase() {
  return (localStorage.getItem(STORAGE_KEY_API) || "").trim().replace(/\/+$/, "");
}

function getActiveSymbol() {
  const custom = els.customSymbol.value.trim().toUpperCase().replace(/[^A-Z0-9^.\-]/g, "");
  return custom || els.symbolSelect.value;
}

/**
 * Builds a continuous 0/1 stepped series so Bear Regime shading renders as a
 * smooth solid wash at every zoom level (6M, 1Y, 2Y, 3Y) without vertical stripes.
 */
function buildRegimeAreaData(series, spans) {
  return series.map((pt) => {
    const inBear = spans.some((s) => pt.time >= s.start && pt.time <= s.end);
    return {
      time: pt.time,
      value: inBear ? 1 : 0
    };
  });
}

function addBearRegimeWash(chart, series, spans, scaleId) {
  const area = chart.addAreaSeries({
    priceScaleId: scaleId,
    lineColor: "rgba(0, 0, 0, 0)",
    lineWidth: 1,
    lineType: window.LightweightCharts.LineType.WithSteps,
    topColor: "rgba(242, 54, 69, 0.16)",
    bottomColor: "rgba(242, 54, 69, 0.16)",
    priceLineVisible: false,
    lastValueVisible: false,
    crosshairMarkerVisible: false,
    autoscaleInfoProvider: () => ({
      priceRange: { minValue: 0, maxValue: 1 }
    })
  });
  chart.priceScale(scaleId).applyOptions({
    scaleMargins: { top: 0, bottom: 0 },
    visible: false
  });
  area.setData(buildRegimeAreaData(series, spans));
  return area;
}

/**
 * Formats chart markers cleanly:
 * - Trade entries/exits show compact labels ("LONG" / "EXIT").
 * - Overlay indicators (Major Top, Kerb Top, Major Bottom) render as crisp icon-only
 *   triangles/dots so text never collides with trade labels.
 */
function buildCleanMarkers(rawMarkers, showOverlays) {
  const isTrade = (m) =>
    m.kind === "trade" ||
    m.label === "LONG" ||
    m.label === "LONG*" ||
    m.label === "EXIT" ||
    m.label.startsWith("BUY") ||
    m.label.startsWith("SELL");

  const compactLabel = (m) => {
    if (!isTrade(m)) return ""; // Icon-only for tops/bottoms (matches TradingView style)
    if (m.label.startsWith("BUY")) return m.label.includes("Washout") ? "LONG*" : "LONG";
    if (m.label.startsWith("SELL")) return "EXIT";
    return m.label;
  };

  // Track exact trade dates so we don't stack an overlay icon directly on top of a trade arrow on the same bar+side
  const tradeSlots = new Set();
  for (const m of rawMarkers) {
    if (isTrade(m)) tradeSlots.add(`${m.time}|${m.position}`);
  }

  return rawMarkers
    .filter((m) => {
      if (isTrade(m)) return true;
      if (!showOverlays) return false;
      return !tradeSlots.has(`${m.time}|${m.position}`);
    })
    .map((m) => ({
      time: m.time,
      position: m.position,
      color: m.color,
      shape: m.shape,
      size: isTrade(m) ? 1.2 : 0.9,
      text: compactLabel(m)
    }))
    .sort((a, b) => (a.time > b.time ? 1 : a.time < b.time ? -1 : 0));
}

function createBaseChart(container) {
  container.innerHTML = "";
  if (typeof window.LightweightCharts === "undefined") {
    container.innerHTML =
      '<div style="padding:20px;color:#8b9bb4;font-size:0.85rem;">Chart library unavailable offline. Connect to the internet to load TradingView Lightweight Charts.</div>';
    return null;
  }
  return window.LightweightCharts.createChart(container, {
    width: container.clientWidth,
    height: container.clientHeight,
    layout: {
      background: { type: "solid", color: "#0e1320" },
      textColor: "#94a3b8"
    },
    grid: {
      vertLines: { color: "rgba(148, 163, 184, 0.06)" },
      horzLines: { color: "rgba(148, 163, 184, 0.06)" }
    },
    rightPriceScale: {
      borderColor: "#253047"
    },
    timeScale: {
      borderColor: "#253047",
      timeVisible: false
    },
    crosshair: {
      mode: window.LightweightCharts.CrosshairMode.Normal
    }
  });
}

function renderKpis(container, items) {
  container.innerHTML = items
    .map(
      (m) => `
      <div class="kpi-card">
        <div class="kpi-label">${m.label}</div>
        <div class="kpi-val">${m.value}</div>
        <div class="kpi-delta tone-${m.tone || "neutral"}">${m.delta || ""}</div>
      </div>`
    )
    .join("");
}

function renderBacktest(bt) {
  if (!bt) {
    els.trkyBacktest.innerHTML = "";
    return;
  }
  const stratBeat = bt.strat_cagr_pct >= bt.bh_cagr_pct;
  els.trkyBacktest.innerHTML = `
    <div class="bt-cell">
      <div class="bt-label">Strategy CAGR</div>
      <div class="bt-val ${stratBeat ? "tone-positive" : ""}">${bt.strat_cagr_pct >= 0 ? "+" : ""}${bt.strat_cagr_pct}%</div>
    </div>
    <div class="bt-cell">
      <div class="bt-label">Buy & Hold CAGR</div>
      <div class="bt-val">${bt.bh_cagr_pct >= 0 ? "+" : ""}${bt.bh_cagr_pct}%</div>
    </div>
    <div class="bt-cell">
      <div class="bt-label">Strategy Max DD</div>
      <div class="bt-val tone-warning">${bt.strat_max_dd_pct}%</div>
    </div>
    <div class="bt-cell">
      <div class="bt-label">Buy & Hold Max DD</div>
      <div class="bt-val tone-negative">${bt.bh_max_dd_pct}%</div>
    </div>
    <div class="bt-cell">
      <div class="bt-label">Sharpe Ratio</div>
      <div class="bt-val">${bt.sharpe}</div>
    </div>
    <div class="bt-cell">
      <div class="bt-label">Entries (Window)</div>
      <div class="bt-val">${bt.trades}</div>
    </div>
  `;
}

function renderSignalsTable(rows) {
  if (!rows || rows.length === 0) {
    els.signalTbody.innerHTML = `<tr><td colspan="4" class="muted">No regime transitions in this lookback window.</td></tr>`;
    return;
  }
  els.signalTbody.innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td>${r.time}</td>
        <td class="tone-${r.tone || "neutral"}" style="font-weight:700;">${r.type}</td>
        <td>$${Number(r.price).toFixed(2)}</td>
        <td>${r.vix_ratio !== undefined ? Number(r.vix_ratio).toFixed(2) : "—"}</td>
      </tr>`
    )
    .join("");
}

function renderDashboard(payload, bannerMessage = "") {
  lastPayload = payload;
  lastBannerMsg = bannerMessage;

  if (bannerMessage) {
    els.banner.innerHTML = bannerMessage;
    els.banner.classList.remove("hidden");
  } else {
    els.banner.classList.add("hidden");
  }

  const scorePrefix = payload.score > 0 ? `+${payload.score}` : `${payload.score}`;
  const chg = payload.daily_change_pct ?? 0;
  const chgText = `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`;

  els.globalStatus.textContent = `${scorePrefix} · ${payload.status_label}`;
  els.globalStatus.style.color = payload.status_color;
  els.globalSymbol.textContent = `${payload.symbol} ($${payload.last_price?.toFixed(2) ?? "—"} · ${chgText})`;
  els.globalPosition.textContent = payload.position;
  els.globalPosition.style.color = payload.position === "LONG" ? "#00c853" : "#ffb300";
  els.globalFeed.textContent =
    payload.source === "live-netlify"
      ? "LIVE · Netlify Function"
      : payload.source === "demo-fallback"
      ? "DEMO MODE (Static)"
      : "LIVE · Custom Python API";

  els.trkyTitle.textContent = payload.title;
  els.trkyMeta.textContent = `As of ${payload.as_of} · Position: ${payload.position} · VIX3M/VIX Hull(30) + Hysteresis + 7d Cooldown`;
  els.trkyBadge.textContent = `${scorePrefix} · ${payload.status_label}`;
  els.trkyBadge.style.color = payload.status_color;
  els.trkyBadge.style.background = `${payload.status_color}22`;
  els.trkyBadge.style.borderColor = payload.status_color;

  renderKpis(els.trkyKpis, payload.metrics || []);
  renderBacktest(payload.backtest);
  renderSignalsTable(payload.recent_signals || []);

  if (trkyChart) trkyChart.remove();
  trkyChart = createBaseChart(els.chartTrky);

  if (trkyChart) {
    addBearRegimeWash(trkyChart, payload.price_series, payload.regime_spans || [], "regime");

    for (const ov of payload.overlays || []) {
      const ovSeries = trkyChart.addLineSeries({
        color: ov.color,
        lineWidth: 1,
        lineStyle: ov.dashed ? window.LightweightCharts.LineStyle.Dashed : window.LightweightCharts.LineStyle.Solid,
        priceLineVisible: false,
        lastValueVisible: false
      });
      ovSeries.setData(ov.data);
    }

    const priceSeries = trkyChart.addLineSeries({
      color: "#4c8bf5",
      lineWidth: 2
    });
    priceSeries.setData(payload.price_series);

    const showOverlays = Boolean(els.toggleOverlays?.checked);
    priceSeries.setMarkers(buildCleanMarkers(payload.markers || [], showOverlays));
    trkyChart.timeScale().fitContent();
  }

  renderKpis(els.vixKpis, payload.vol_metrics || []);
  const latestVr = payload.vix_ratio_series?.at(-1)?.value ?? 1.0;
  els.vixBadge.textContent = latestVr >= 1.0 ? `CONTANGO (${latestVr.toFixed(2)})` : `BACKWARDATION (${latestVr.toFixed(2)})`;
  els.vixBadge.style.color = latestVr >= 1.0 ? "#00c853" : "#ff3d57";
  els.vixBadge.style.borderColor = latestVr >= 1.0 ? "#00c853" : "#ff3d57";
  els.vixBadge.style.background = latestVr >= 1.0 ? "rgba(0,200,83,0.14)" : "rgba(255,61,87,0.14)";

  if (vixChart) vixChart.remove();
  vixChart = createBaseChart(els.chartVix);

  if (vixChart && payload.vix_ratio_series?.length) {
    addBearRegimeWash(vixChart, payload.vix_ratio_series, payload.regime_spans || [], "regime2");

    const vrLine = vixChart.addLineSeries({
      color: "#22d3ee",
      lineWidth: 2
    });
    vrLine.setData(payload.vix_ratio_series);
    vrLine.createPriceLine({
      price: 1.0,
      color: "#ff3d57",
      lineWidth: 1,
      lineStyle: window.LightweightCharts.LineStyle.Dashed,
      axisLabelVisible: true,
      title: "1.00 Backwardation"
    });
    vrLine.createPriceLine({
      price: 1.14,
      color: "#00c853",
      lineWidth: 1,
      lineStyle: window.LightweightCharts.LineStyle.Dotted,
      axisLabelVisible: true,
      title: "1.14 Gate"
    });

    if (payload.vix_hull_series?.length) {
      const hullLine = vixChart.addLineSeries({
        color: "#ffb300",
        lineWidth: 2,
        priceLineVisible: false
      });
      hullLine.setData(payload.vix_hull_series);
    }
    vixChart.timeScale().fitContent();
  }
}

async function loadData() {
  const symbol = getActiveSymbol();
  const lookback = Number(els.lookbackSelect.value) || 252;
  const apiBase = getApiBase();

  els.refreshBtn.disabled = true;
  els.refreshBtn.textContent = "Loading...";

  const endpoint = apiBase
    ? `${apiBase}/api/indicators/trky_1001_v3?symbol=${encodeURIComponent(symbol)}&lookback=${lookback}`
    : `/api/indicators/trky_1001_v3?symbol=${encodeURIComponent(symbol)}&lookback=${lookback}`;

  try {
    const res = await fetch(endpoint);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) {
      throw new Error("Non-JSON response (serverless function inactive)");
    }
    const payload = await res.json();
    if (payload.error) throw new Error(payload.error);
    if (!payload.source) payload.source = apiBase ? "custom-python-api" : "live-netlify";
    renderDashboard(payload);
  } catch (err) {
    const demo = buildDemoTrkyPayload(symbol, lookback);
    const msg = apiBase
      ? `Could not reach custom API <code>${apiBase}</code> (${err.message}). Showing interactive Demo Preview.`
      : `<strong>Static Preview Mode:</strong> Live Netlify Functions aren't active on drag-and-drop previews. Connect this repo via <strong>GitHub → Netlify</strong> (or run <code>npx netlify-cli deploy --prod</code>) to activate live Yahoo Finance + FRED data.`;
    renderDashboard(demo, msg);
  } finally {
    els.refreshBtn.disabled = false;
    els.refreshBtn.textContent = "Refresh";
  }
}

window.addEventListener("resize", () => {
  if (trkyChart) trkyChart.applyOptions({ width: els.chartTrky.clientWidth });
  if (vixChart) vixChart.applyOptions({ width: els.chartVix.clientWidth });
});

els.symbolSelect.addEventListener("change", () => {
  els.customSymbol.value = "";
  loadData();
});
els.customSymbol.addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadData();
});
els.lookbackSelect.addEventListener("change", loadData);
els.refreshBtn.addEventListener("click", loadData);
els.toggleOverlays.addEventListener("change", () => {
  if (lastPayload) renderDashboard(lastPayload, lastBannerMsg);
});

els.settingsBtn.addEventListener("click", () => {
  els.apiBaseInput.value = getApiBase();
  els.modal.classList.remove("hidden");
});
els.closeModal.addEventListener("click", () => els.modal.classList.add("hidden"));
els.saveApiBtn.addEventListener("click", () => {
  localStorage.setItem(STORAGE_KEY_API, els.apiBaseInput.value.trim());
  els.modal.classList.add("hidden");
  loadData();
});
els.clearApiBtn.addEventListener("click", () => {
  localStorage.removeItem(STORAGE_KEY_API);
  els.apiBaseInput.value = "";
  els.modal.classList.add("hidden");
  loadData();
});

loadData();
