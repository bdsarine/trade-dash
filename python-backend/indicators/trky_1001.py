import math
import numpy as np
import pandas as pd
import yfinance as yf
from core.registry import register_indicator
from core.schemas import (
    BacktestSummary,
    ChartMarker,
    IndicatorPanelPayload,
    LineOverlay,
    MetricItem,
    RegimeSpan,
    SignalRow,
    TimeValuePoint,
)


def _fetch_yahoo_closes(tickers: list[str], start: str) -> pd.DataFrame:
    raw = yf.download(
        tickers, start=start, interval="1d", auto_adjust=True, progress=False, group_by="column"
    )
    if isinstance(raw.columns, pd.MultiIndex):
        closes = raw["Close"].copy()
    else:
        closes = raw[["Close"]].rename(columns={"Close": tickers[0]})
    closes.index = pd.to_datetime(closes.index).tz_localize(None)
    return closes.sort_index().ffill()


def _fetch_fred_hy_oas() -> pd.Series:
    url = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=BAMLH0A0HYM2"
    try:
        df = pd.read_csv(url)
        dates = pd.to_datetime(df.iloc[:, 0], errors="coerce")
        vals = pd.to_numeric(df.iloc[:, 1], errors="coerce")
        s = pd.Series(vals.values, index=dates).dropna()
        s.index = s.index.tz_localize(None)
        return s.sort_index()
    except Exception:
        return pd.Series(dtype=float)


def _wma(s: pd.Series, length: int) -> pd.Series:
    w = np.arange(1, length + 1, dtype=float)
    return s.rolling(length).apply(lambda x: np.dot(x, w) / w.sum(), raw=True)


def _hma(s: pd.Series, length: int) -> pd.Series:
    half = max(1, length // 2)
    sqrt_len = max(1, int(round(math.sqrt(length))))
    return _wma(2.0 * _wma(s, half) - _wma(s, length), sqrt_len)


def _linreg(s: pd.Series, length: int) -> pd.Series:
    x = np.arange(length, dtype=float)
    xm = x.mean()
    denom = ((x - xm) ** 2).sum()

    def _lr(y):
        slope = np.dot(x - xm, y - y.mean()) / denom
        intercept = y.mean() - slope * xm
        return intercept + slope * (length - 1)

    return s.rolling(length).apply(_lr, raw=True)


def _series_to_points(series: pd.Series, decimals: int = 4) -> list[TimeValuePoint]:
    clean = series.dropna()
    return [
        TimeValuePoint(time=dt.strftime("%Y-%m-%d"), value=round(float(val), decimals))
        for dt, val in clean.items()
    ]


def _extract_spans(df: pd.DataFrame, col: str, label: str) -> list[RegimeSpan]:
    spans: list[RegimeSpan] = []
    start_dt = None
    for dt, active in df[col].fillna(False).astype(bool).items():
        if active and start_dt is None:
            start_dt = dt
        elif not active and start_dt is not None:
            spans.append(RegimeSpan(start=start_dt.strftime("%Y-%m-%d"), end=dt.strftime("%Y-%m-%d"), label=label))
            start_dt = None
    if start_dt is not None:
        spans.append(RegimeSpan(start=start_dt.strftime("%Y-%m-%d"), end=df.index[-1].strftime("%Y-%m-%d"), label=label))
    return spans


@register_indicator(
    indicator_id="trky_1001_v3",
    name="TRKY 1001 DAY v3",
    description="VIX3M/VIX Hull MA strategy with RSP/SPY breadth & HY OAS credit regime hysteresis.",
)
def build_trky_panel(symbol: str, lookback: int = 252) -> IndicatorPanelPayload:
    warmup_days = max(int(lookback * 1.6) + 180, 450)
    start_date = (pd.Timestamp.today() - pd.Timedelta(days=warmup_days)).strftime("%Y-%m-%d")

    tickers = list(dict.fromkeys([symbol, "SPY", "RSP", "GLD", "HYG", "IEF", "^VIX", "^VIX3M", "^VVIX"]))
    raw = _fetch_yahoo_closes(tickers, start_date)

    fred_oas = _fetch_fred_hy_oas()
    hy_proxy = (raw["IEF"] / raw["HYG"]) * 10.0
    hy_series = fred_oas.reindex(raw.index).ffill().combine_first(hy_proxy) if not fred_oas.empty else hy_proxy

    df = pd.DataFrame(index=raw.index)
    df["close"] = raw[symbol]
    df["vix"] = raw["^VIX"]
    df["vix3m"] = raw["^VIX3M"]
    df["vvix"] = raw["^VVIX"]
    df["gld"] = raw["GLD"]
    df["vix_ratio"] = df["vix3m"] / df["vix"]
    df["hy_oas"] = hy_series

    br = raw["RSP"] / raw["SPY"]
    b_std = br.rolling(10).std(ddof=0)
    df["breadth_z"] = np.where(b_std > 0, (br - br.rolling(10).mean()) / b_std, 0.0)

    h_std = df["hy_oas"].rolling(20).std(ddof=0)
    df["hy_z"] = np.where(h_std > 0, (df["hy_oas"] - df["hy_oas"].rolling(20).mean()) / h_std, 0.0)
    hy_rising = df["hy_oas"] > df["hy_oas"].shift(5)

    df["hull"] = _hma(df["vix_ratio"], 30)
    df["trend_sma"] = df["close"].rolling(50).mean()
    df["hull_bull"] = df["hull"] > df["hull"].shift(2)
    df["hull_bear"] = df["hull"] < df["hull"].shift(2)

    log_ret = np.log(df["close"] / df["close"].shift(1))
    hv_scale = (log_ret.rolling(20).std(ddof=0) * math.sqrt(252) / 0.16).clip(0.5, 2.0)
    vix_move = (df["vix_ratio"] - df["vix_ratio"].shift(1)).abs().ewm(alpha=1 / 14, adjust=False).mean()
    compl_band = _linreg(df["vix_ratio"], 50) + vix_move * 2.0 * hv_scale

    price_hi = df["close"] >= df["close"].rolling(15).max().shift(1)
    vix_div = price_hi & (df["vix"] > df["vix"].rolling(15).min().shift(1) * 1.10) & (df["vix"] > df["vix"].shift(3))
    vix_compl = (df["vix_ratio"] > compl_band) & price_hi
    df["major_top"] = (vix_compl | vix_div) & ~(vix_compl | vix_div).shift(1, fill_value=False)

    c_vg = df["vix"].rolling(20).corr(df["gld"])
    c_vvg = df["vvix"].rolling(20).corr(df["gld"])
    c_vv = df["vix"].rolling(20).corr(df["vvix"])
    kerb = (c_vg > 0.35) & (c_vvg > 0.35) & (c_vv > 0.5) & (df["close"] > df["close"].rolling(20).mean())
    df["swing_high"] = kerb & ~kerb.shift(1, fill_value=False)

    vix_panic = (df["vix_ratio"] < 0.95) | (df["vix"] > df["vix"].rolling(20).mean() * 1.20)
    rsp_os = raw["RSP"] < raw["RSP"].rolling(20).mean() * 0.96
    wash_raw = vix_panic & rsp_os & (df["close"] > df["close"].shift(1))
    df["major_bottom"] = wash_raw & ~wash_raw.shift(1, fill_value=False)

    n = len(df)
    b_bear_arr, h_stress_arr, f2_arr = np.zeros(n, bool), np.zeros(n, bool), np.zeros(n, bool)
    pos_arr, osc_arr = np.zeros(n, int), np.zeros(n, int)
    act_arr = [""] * n

    b_bear = h_stress = False
    pos, last_exit, last_bot = 0, -1000, -1000

    for i in range(n):
        if pd.isna(df["hull"].iloc[i]) or pd.isna(df["trend_sma"].iloc[i]):
            continue
        bz, hz = df["breadth_z"].iloc[i], df["hy_z"].iloc[i]
        if bz < -0.50:
            b_bear = True
        elif bz > 0.25:
            b_bear = False

        if hz > 1.00 and bool(hy_rising.iloc[i]):
            h_stress = True
        elif hz < 0.25:
            h_stress = False

        f2 = b_bear or h_stress
        if bool(df["major_bottom"].iloc[i]):
            last_bot = i

        h_bull, h_bear = bool(df["hull_bull"].iloc[i]), bool(df["hull_bear"].iloc[i])
        trend_ok = (df["close"].iloc[i] > df["trend_sma"].iloc[i]) or (df["vix_ratio"].iloc[i] >= 1.14)
        long_gate = (not f2) or trend_ok
        cooldown_ok = (i - last_exit) >= 7
        washout_ok = (i - last_bot) <= 3

        if h_bull and ((long_gate and cooldown_ok) or washout_ok) and pos == 0:
            pos = 1
            act_arr[i] = "BUY (Washout)" if (washout_ok and not (long_gate and cooldown_ok)) else "BUY"
        elif h_bear and f2 and pos == 1:
            pos = 0
            last_exit = i
            act_arr[i] = "SELL (Risk-Off)"

        b_bear_arr[i], h_stress_arr[i], f2_arr[i] = b_bear, h_stress, f2
        pos_arr[i] = pos
        osc_arr[i] = 1 if (h_bull and not f2) else (-1 if (h_bear and f2) else 0)

    df["breadth_bear"], df["hy_stress"], df["filter2"] = b_bear_arr, h_stress_arr, f2_arr
    df["position"], df["trky_osc"], df["action"] = pos_arr, osc_arr, act_arr

    view = df.tail(lookback)
    ret = view["close"].pct_change().fillna(0.0)
    strat_ret = ret * view["position"].shift(1).fillna(0.0) - view["position"].diff().abs().fillna(0.0) * 0.0005
    eq_s = (1.0 + strat_ret).cumprod()
    eq_b = (1.0 + ret).cumprod()
    years = max(len(view) / 252.0, 0.1)

    closed_wins = 0
    entry_px = None
    for _, row in view.iterrows():
        if row["action"].startswith("BUY"):
            entry_px = float(row["close"])
        elif row["action"].startswith("SELL") and entry_px is not None:
            if float(row["close"]) > entry_px:
                closed_wins += 1
            entry_px = None

    last = view.iloc[-1]
    prev_close = view["close"].iloc[-2] if len(view) > 1 else last["close"]
    osc = int(last["trky_osc"])
    label, color = {
        1: ("RISK-ON / LONG", "#00c853"),
        0: ("REDUCE / MIXED", "#ffb300"),
        -1: ("RISK-OFF / CASH", "#ff1744"),
    }[osc]

    markers: list[ChartMarker] = []
    recent: list[SignalRow] = []
    for dt, row in view.iterrows():
        t = dt.strftime("%Y-%m-%d")
        p = round(float(row["close"]), 2)
        if row["action"].startswith("BUY"):
            short_lbl = "LONG*" if "Washout" in row["action"] else "LONG"
            markers.append(ChartMarker(time=t, price=p, label=short_lbl, kind="trade", position="belowBar", shape="arrowUp", color="#2979ff"))
            recent.append(SignalRow(time=t, type=row["action"], price=p, vix_ratio=round(float(row["vix_ratio"]), 2), tone="positive"))
        elif row["action"].startswith("SELL"):
            markers.append(ChartMarker(time=t, price=p, label="EXIT", kind="trade", position="aboveBar", shape="arrowDown", color="#d500f9"))
            recent.append(SignalRow(time=t, type=row["action"], price=p, vix_ratio=round(float(row["vix_ratio"]), 2), tone="negative"))
        if bool(row["major_top"]):
            markers.append(ChartMarker(time=t, price=p, label="Major Top", kind="overlay", position="aboveBar", shape="arrowDown", color="#ff5252"))
        if bool(row["swing_high"]):
            markers.append(ChartMarker(time=t, price=p, label="Kerb Top", kind="overlay", position="aboveBar", shape="circle", color="#e91e63"))
        if bool(row["major_bottom"]):
            markers.append(ChartMarker(time=t, price=p, label="Major Bottom", kind="overlay", position="belowBar", shape="arrowUp", color="#00bfa5"))

    return IndicatorPanelPayload(
        id="trky_1001_v3",
        title=f"TRKY 1001 DAY v3 · {symbol}",
        symbol=symbol,
        source="custom-python-api",
        as_of=view.index[-1].strftime("%Y-%m-%d"),
        last_price=round(float(last["close"]), 2),
        daily_change_pct=round(float((last["close"] / prev_close - 1) * 100), 2) if prev_close > 0 else 0.0,
        score=osc,
        status_label=label,
        status_color=color,
        position="LONG" if int(last["position"]) == 1 else "CASH",
        metrics=[
            MetricItem(label="VIX3M / VIX", value=f"{last['vix_ratio']:.2f}", delta="Bull Hull" if last["hull_bull"] else "Bear Hull", tone="positive" if last["hull_bull"] else "negative"),
            MetricItem(label="Breadth Z (RSP/SPY)", value=f"{last['breadth_z']:.2f}", delta="Bear" if last["breadth_bear"] else "Bull", tone="negative" if last["breadth_bear"] else "positive"),
            MetricItem(label="HY Credit OAS Z", value=f"{last['hy_z']:.2f}", delta="Stress" if last["hy_stress"] else "Calm", tone="negative" if last["hy_stress"] else "positive"),
            MetricItem(label="Bear Regime", value="ACTIVE" if last["filter2"] else "CLEAR", delta=last["action"] or "HOLD", tone="warning" if last["filter2"] else "positive"),
        ],
        vol_metrics=[
            MetricItem(label="VIX (1M)", value=f"{last['vix']:.2f}", delta="Elevated" if last["vix"] > 20 else "Calm", tone="warning" if last["vix"] > 20 else "positive"),
            MetricItem(label="VIX3M (3M)", value=f"{last['vix3m']:.2f}", delta="Contango" if last["vix_ratio"] >= 1 else "Backwardation", tone="positive" if last["vix_ratio"] >= 1 else "negative"),
            MetricItem(label="VVIX", value=f"{last['vvix']:.1f}", delta="Hedging Bid" if last["vvix"] > 105 else "Normal", tone="warning" if last["vvix"] > 105 else "neutral"),
            MetricItem(label="HY Credit OAS", value=f"{last['hy_oas']:.2f}%", delta="Widening" if last["hy_stress"] else "Stable", tone="negative" if last["hy_stress"] else "positive"),
        ],
        backtest=BacktestSummary(
            strat_cagr_pct=round(float((eq_s.iloc[-1] ** (1 / years) - 1) * 100), 1),
            bh_cagr_pct=round(float((eq_b.iloc[-1] ** (1 / years) - 1) * 100), 1),
            strat_max_dd_pct=round(float((eq_s / eq_s.cummax() - 1).min() * 100), 1),
            bh_max_dd_pct=round(float((eq_b / eq_b.cummax() - 1).min() * 100), 1),
            sharpe=round(float((strat_ret.mean() / strat_ret.std() * math.sqrt(252)) if strat_ret.std() > 0 else 0.0), 2),
            trades=int(view["action"].str.startswith("BUY").sum()),
            closed_wins=closed_wins,
        ),
        price_series=_series_to_points(view["close"], 2),
        overlays=[LineOverlay(name="50d Trend SMA", color="rgba(226, 232, 240, 0.45)", dashed=True, data=_series_to_points(view["trend_sma"], 2))],
        vix_ratio_series=_series_to_points(view["vix_ratio"], 4),
        vix_hull_series=_series_to_points(view["hull"], 4),
        markers=markers,
        regime_spans=_extract_spans(view, "filter2", "Bear Regime"),
        recent_signals=list(reversed(recent[-10:])),
    )
