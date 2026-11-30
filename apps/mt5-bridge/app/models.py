"""Pydantic request/response models for the MT5 bridge."""

from datetime import datetime
from pydantic import BaseModel


# ─── Shared credentials ───────────────────────────────────────────────────────

class Credentials(BaseModel):
    login: int
    password: str
    server: str


# ─── /verify ─────────────────────────────────────────────────────────────────

class VerifyRequest(Credentials):
    pass

class VerifyResponse(BaseModel):
    login: int
    name: str
    server: str
    currency: str
    balance: str        # Decimal string — never float
    margin_mode: str    # "NETTING" | "HEDGING"
    trade_mode: str | None = None  # "DEMO" | "CONTEST" | "REAL" (MT5 account_info().trade_mode)


# ─── /diagnose ───────────────────────────────────────────────────────────────

class DiagnoseRequest(Credentials):
    pass


# ─── /account ────────────────────────────────────────────────────────────────

class AccountRequest(Credentials):
    pass

class AccountResponse(BaseModel):
    login: int
    name: str
    server: str
    currency: str
    balance: str
    equity: str
    margin: str
    free_margin: str
    margin_mode: str
    leverage: int


# ─── /deals ──────────────────────────────────────────────────────────────────

class DealsRequest(Credentials):
    from_time: datetime
    to_time: datetime

class RawDeal(BaseModel):
    deal_ticket: int
    order_ticket: int
    position_id: int
    symbol: str
    type: int           # MT5 DEAL_TYPE_* constant (0=BUY, 1=SELL, 2=BALANCE …)
    entry: int          # MT5 DEAL_ENTRY_* constant (0=IN, 1=OUT, 2=INOUT, 3=OUT_BY)
    volume: str         # Decimal string
    price: str
    profit: str
    commission: str
    swap: str
    fee: str
    deal_time: int      # Seconds since epoch in the trade SERVER's wall clock (not UTC)
    magic: int
    comment: str
    reason: int
    # Stop loss / take profit of the order that opened the position (entry IN
    # deals only), from history_orders_get. Optional and absent on older bridges;
    # None when the order had none.
    sl: str | None = None
    tp: str | None = None

class DealsResponse(BaseModel):
    deals: list[RawDeal]
    total: int
    # Server wall clock (newest live quote) and the bridge's UTC clock, epoch
    # seconds, read together. server_time is None when quotes weren't moving.
    server_time: int | None = None
    utc_now: int | None = None


# ─── /positions ──────────────────────────────────────────────────────────────

class PositionsRequest(Credentials):
    pass

class OpenPosition(BaseModel):
    position_id: int
    symbol: str
    type: int           # 0=BUY, 1=SELL
    volume: str
    price_open: str
    price_current: str
    profit: str
    commission: str
    swap: str
    open_time: int      # Unix timestamp
    # Current stop loss / take profit on the position (None = not set), and when
    # the position was last modified (Unix seconds). Optional: older bridges
    # don't send them and the API works without.
    sl: str | None = None
    tp: str | None = None
    update_time: int | None = None

class PositionsResponse(BaseModel):
    positions: list[OpenPosition]
    total: int


# ─── /candles ────────────────────────────────────────────────────────────────

class CandlesRequest(Credentials):
    symbol: str
    timeframe: str                    # '1m' | '5m' | '15m' | '30m' | '1h' | '4h' | '1d' | '1w' | '1M'
    count: int | None = None          # latest N bars (takes precedence over the range)
    from_time: datetime | None = None # inclusive lower bound (used when count is absent)
    to_time: datetime | None = None   # inclusive upper bound (defaults to "now")

class Candle(BaseModel):
    time: int           # bar open time, Unix seconds
    open: str           # Decimal strings — never float
    high: str
    low: str
    close: str
    volume: str         # tick_volume as a Decimal string
    spread: int

class CandlesResponse(BaseModel):
    candles: list[Candle]
    total: int
