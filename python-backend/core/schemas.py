from typing import Literal
from pydantic import BaseModel, Field


class MetricItem(BaseModel):
    label: str
    value: str
    delta: str | None = None
    tone: Literal["positive", "negative", "neutral", "warning"] = "neutral"


class TimeValuePoint(BaseModel):
    time: str
    value: float


class LineOverlay(BaseModel):
    name: str
    color: str
    dashed: bool = False
    data: list[TimeValuePoint]


class ChartMarker(BaseModel):
    time: str
    price: float
    label: str
    kind: Literal["trade", "overlay"] = "overlay"
    position: Literal["aboveBar", "belowBar"]
    shape: Literal["arrowUp", "arrowDown", "circle"]
    color: str


class RegimeSpan(BaseModel):
    start: str
    end: str
    label: str
    color: str = "rgba(242, 54, 69, 0.15)"


class BacktestSummary(BaseModel):
    strat_cagr_pct: float
    bh_cagr_pct: float
    strat_max_dd_pct: float
    bh_max_dd_pct: float
    sharpe: float
    trades: int
    closed_wins: int


class SignalRow(BaseModel):
    time: str
    type: str
    price: float
    vix_ratio: float
    tone: Literal["positive", "negative", "neutral", "warning"] = "neutral"


class IndicatorPanelPayload(BaseModel):
    id: str
    title: str
    symbol: str
    source: str = "custom-python-api"
    as_of: str
    last_price: float
    daily_change_pct: float
    score: int = Field(..., description="Normalized directional score (-1, 0, +1)")
    status_label: str
    status_color: str
    position: str
    metrics: list[MetricItem]
    vol_metrics: list[MetricItem] = []
    backtest: BacktestSummary | None = None
    price_series: list[TimeValuePoint]
    overlays: list[LineOverlay] = []
    vix_ratio_series: list[TimeValuePoint] = []
    vix_hull_series: list[TimeValuePoint] = []
    markers: list[ChartMarker] = []
    regime_spans: list[RegimeSpan] = []
    recent_signals: list[SignalRow] = []
