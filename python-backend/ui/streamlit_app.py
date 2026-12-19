import sys
from pathlib import Path
import streamlit as st

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import indicators  # noqa: F401
from core.registry import compute_indicator, list_indicators
from ui.panel_renderer import render_indicator_panel

st.set_page_config(page_title="Trading Indicator Dashboard", layout="wide")
st.title("Market Regime & Indicator Dashboard")

all_panels = list_indicators()
panel_ids = [p["id"] for p in all_panels]

with st.sidebar:
    st.header("Global Controls")
    symbol = st.selectbox("Symbol", ["QQQ", "SPY", "SPXL", "TQQQ", "IWM"], index=0)
    lookback = st.slider("Lookback (Trading Days)", 90, 1000, 252, step=21)
    selected = st.multiselect("Active Panels", options=panel_ids, default=panel_ids)
    if st.button("Refresh Data", width="stretch"):
        st.cache_data.clear()
        st.rerun()


@st.cache_data(ttl=900, show_spinner=False)
def _cached_panel(indicator_id: str, sym: str, days: int):
    return compute_indicator(indicator_id, sym, days)


cols = st.columns(2)
for idx, ind_id in enumerate(selected):
    with cols[idx % 2]:
        with st.spinner(f"Loading {ind_id}..."):
            payload = _cached_panel(ind_id, symbol, lookback)
        render_indicator_panel(payload)
