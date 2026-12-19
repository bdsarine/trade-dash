import plotly.graph_objects as go
import streamlit as st
from core.schemas import IndicatorPanelPayload


def render_indicator_panel(payload: IndicatorPanelPayload) -> None:
    with st.container(border=True):
        left, right = st.columns([3, 2])
        with left:
            st.markdown(f"**{payload.title}**")
            st.caption(f"As of {payload.as_of} · Position: **{payload.position}**")
        with right:
            st.markdown(
                f'''
                <div style="text-align:right;">
                    <span style="background:{payload.status_color}22; color:{payload.status_color};
                                 border:1px solid {payload.status_color}; padding:4px 10px;
                                 border-radius:6px; font-weight:700; font-size:0.82rem;">
                        {payload.score:+d} · {payload.status_label}
                    </span>
                </div>
                ''',
                unsafe_allow_html=True,
            )

        if payload.metrics:
            cols = st.columns(len(payload.metrics))
            for col, m in zip(cols, payload.metrics):
                col.metric(m.label, m.value, m.delta, delta_color="off")

        fig = go.Figure()
        for span in payload.regime_spans:
            fig.add_vrect(x0=span.start, x1=span.end, fillcolor=span.color, line_width=0, layer="below")

        fig.add_trace(go.Scatter(
            x=[p.time for p in payload.price_series],
            y=[p.value for p in payload.price_series],
            name=payload.symbol,
            line=dict(color="#4c8bf5", width=2),
        ))

        for ov in payload.overlays:
            fig.add_trace(go.Scatter(
                x=[p.time for p in ov.data],
                y=[p.value for p in ov.data],
                name=ov.name,
                line=dict(color=ov.color, width=1.2, dash="dot" if ov.dashed else "solid"),
            ))

        groups: dict[str, list] = {}
        for mk in payload.markers:
            groups.setdefault(mk.label, []).append(mk)

        symbol_map = {"arrowUp": "triangle-up", "arrowDown": "triangle-down", "circle": "circle"}
        for label, items in groups.items():
            mult = 1.018 if items[0].position == "aboveBar" else 0.982
            fig.add_trace(go.Scatter(
                x=[m.time for m in items],
                y=[m.price * mult for m in items],
                mode="markers",
                name=label,
                marker=dict(symbol=symbol_map[items[0].shape], size=10, color=items[0].color),
                hovertemplate="%{x}<br>" + label + " @ $%{y:.2f}<extra></extra>",
            ))

        fig.update_layout(
            template="plotly_dark",
            height=360,
            margin=dict(l=8, r=8, t=12, b=8),
            paper_bgcolor="rgba(0,0,0,0)",
            plot_bgcolor="rgba(19,23,34,0.6)",
            legend=dict(orientation="h", yanchor="bottom", y=1.01, xanchor="left", x=0, font=dict(size=10)),
            xaxis=dict(showgrid=False),
            yaxis=dict(side="right", gridcolor="rgba(255,255,255,0.06)"),
            hovermode="x unified",
        )
        st.plotly_chart(fig, width="stretch")
