from typing import Callable
from core.schemas import IndicatorPanelPayload

IndicatorFn = Callable[[str, int], IndicatorPanelPayload]
_REGISTRY: dict[str, dict] = {}


def register_indicator(indicator_id: str, name: str, description: str):
    def decorator(fn: IndicatorFn) -> IndicatorFn:
        _REGISTRY[indicator_id] = {
            "id": indicator_id,
            "name": name,
            "description": description,
            "fn": fn,
        }
        return fn
    return decorator


def list_indicators() -> list[dict]:
    return [
        {"id": v["id"], "name": v["name"], "description": v["description"]}
        for v in _REGISTRY.values()
    ]


def compute_indicator(indicator_id: str, symbol: str, lookback: int = 252) -> IndicatorPanelPayload:
    if indicator_id not in _REGISTRY:
        raise KeyError(f"Unknown indicator '{indicator_id}'. Available: {list(_REGISTRY)}")
    return _REGISTRY[indicator_id]["fn"](symbol, lookback)
