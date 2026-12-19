from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

import indicators  # noqa: F401
from core.registry import compute_indicator, list_indicators
from core.schemas import IndicatorPanelPayload

app = FastAPI(title="Trading Indicator API", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET"],
    allow_headers=["*"],
)


@app.get("/api/indicators")
def get_available_indicators():
    return list_indicators()


@app.get("/api/indicators/{indicator_id}", response_model=IndicatorPanelPayload)
def get_indicator_panel(
    indicator_id: str,
    symbol: str = Query("QQQ", min_length=1, max_length=10),
    lookback: int = Query(252, ge=60, le=1260),
):
    try:
        return compute_indicator(indicator_id, symbol.upper(), lookback)
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))
