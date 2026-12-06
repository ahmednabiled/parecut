import hashlib
import hmac
import json
import logging
import time
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.config import Settings
from app.db import get_session
from app.deps import get_current_user
from app.models import CreditLedger, User, UserProfile
from app.schemas import CheckoutRequest, CheckoutResponse, TopUpPackRead
from app.services.credits import add_ledger_entry

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/billing", tags=["billing"])

TOPUP_PACKS: list[TopUpPackRead] = [
    TopUpPackRead(id="pack_2", label="$2 Top-up", price_usd=2, credits=400, bonus_percent=0),
    TopUpPackRead(id="pack_5", label="$5 Top-up", price_usd=5, credits=1000, bonus_percent=0),
    TopUpPackRead(id="pack_10", label="$10 Top-up", price_usd=10, credits=2100, bonus_percent=5),
    TopUpPackRead(id="pack_25", label="$25 Top-up", price_usd=25, credits=5500, bonus_percent=10),
    TopUpPackRead(id="pack_50", label="$50 Top-up", price_usd=50, credits=11500, bonus_percent=15),
    TopUpPackRead(id="pack_100", label="$100 Top-up", price_usd=100, credits=24000, bonus_percent=20),
]

_PACKS_BY_ID = {pack.id: pack for pack in TOPUP_PACKS}
_WEBHOOK_MAX_AGE_SECONDS = 300


def verify_paddle_signature(
    raw_body: bytes,
    signature_header: str | None,
    webhook_secret: str,
    *,
    now: float | None = None,
) -> bool:
    """Verify Paddle-Signature (`ts=...;h1=...`) HMAC-SHA256 header."""
    if not signature_header or not webhook_secret:
        return False

    ts_value: str | None = None
    signatures: list[str] = []
    for part in signature_header.split(";"):
        part = part.strip()
        if not part or "=" not in part:
            continue
        key, value = part.split("=", 1)
        key = key.strip()
        value = value.strip()
        if key == "ts":
            ts_value = value
        elif key == "h1":
            signatures.append(value)

    if not ts_value or not signatures:
        return False

    try:
        ts_int = int(ts_value)
    except ValueError:
        return False

    current_ts = time.time() if now is None else now
    if abs(current_ts - ts_int) > _WEBHOOK_MAX_AGE_SECONDS:
        return False

    signed_payload = f"{ts_value}:".encode("utf-8") + raw_body
    expected = hmac.new(
        webhook_secret.encode("utf-8"),
        signed_payload,
        hashlib.sha256,
    ).hexdigest()

    return any(hmac.compare_digest(expected, sig) for sig in signatures)


def _credits_for_transaction(data: dict[str, Any], settings: Settings) -> Decimal:
    total = Decimal("0")
    items = data.get("items") or []
    for item in items:
        if not isinstance(item, dict):
            continue
        price = item.get("price") or {}
        price_id = price.get("id") if isinstance(price, dict) else None
        if not price_id:
            price_id = item.get("price_id")
        if not isinstance(price_id, str):
            continue
        pack_id = settings.paddle_pack_id_for_price(price_id)
        pack = _PACKS_BY_ID.get(pack_id) if pack_id else None
        if pack is None:
            continue
        qty_raw = item.get("quantity", 1)
        try:
            qty = max(1, int(qty_raw))
        except (TypeError, ValueError):
            qty = 1
        total += Decimal(pack.credits * qty)

    if total > 0:
        return total

    custom_data = data.get("custom_data") or {}
    if isinstance(custom_data, dict):
        pack_id = custom_data.get("pack_id")
        if isinstance(pack_id, str) and pack_id in _PACKS_BY_ID:
            return Decimal(_PACKS_BY_ID[pack_id].credits)

    return Decimal("0")


@router.get("/packs", response_model=list[TopUpPackRead])
async def list_packs() -> list[TopUpPackRead]:
    return TOPUP_PACKS


@router.post("/checkout", response_model=CheckoutResponse)
async def create_checkout(
    payload: CheckoutRequest,
    request: Request,
    user: User = Depends(get_current_user),
) -> CheckoutResponse:
    pack = _PACKS_BY_ID.get(payload.pack_id)
    if pack is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Credit pack not found",
        )

    settings: Settings = request.app.state.settings
    price_id = settings.paddle_price_id_for_pack(pack.id)
    if settings.is_paddle_enabled() and price_id:
        return CheckoutResponse(
            status="ready",
            pack_id=pack.id,
            message="Opening Paddle checkout...",
            provider="paddle",
            environment=settings.paddle_environment,
            client_token=settings.paddle_client_token,
            price_id=price_id,
            customer_email=(
                None if user.email.endswith(".local") else user.email
            ),
            custom_data={"user_id": user.id, "pack_id": pack.id},
        )

    return CheckoutResponse(
        status="coming_soon",
        pack_id=pack.id,
        message="Online checkout is coming soon. Contact support to top up manually during beta.",
    )


@router.post("/webhook/paddle")
async def paddle_webhook(
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> dict[str, str]:
    settings: Settings = request.app.state.settings
    webhook_secret = (settings.paddle_webhook_secret or "").strip()
    if not webhook_secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Paddle webhook is not configured",
        )

    raw_body = await request.body()
    signature = request.headers.get("paddle-signature")
    if not verify_paddle_signature(raw_body, signature, webhook_secret):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid Paddle webhook signature",
        )

    try:
        event = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid JSON payload",
        ) from exc

    event_type = event.get("event_type")
    data = event.get("data") or {}
    if not isinstance(data, dict):
        return {"status": "ignored"}

    if event_type == "transaction.completed":
        txn_id = data.get("id")
        if not isinstance(txn_id, str) or not txn_id.strip():
            return {"status": "ignored"}

        reason = f"paddle_topup:{txn_id}"
        existing = (
            await session.exec(
                select(CreditLedger).where(CreditLedger.reason == reason)
            )
        ).first()
        if existing is not None:
            return {"status": "already_processed"}

        custom_data = data.get("custom_data") or {}
        user_id = (
            custom_data.get("user_id") if isinstance(custom_data, dict) else None
        )
        profile: UserProfile | None = None
        if isinstance(user_id, str) and user_id:
            profile = await session.get(UserProfile, user_id)

        if profile is None:
            logger.warning(
                "Paddle transaction.completed %s missing valid user_id in custom_data",
                txn_id,
            )
            return {"status": "user_not_found"}

        credits = _credits_for_transaction(data, settings)
        if credits <= 0:
            logger.warning(
                "Paddle transaction.completed %s had no recognized Parecut pack items",
                txn_id,
            )
            return {"status": "no_matching_pack"}

        await add_ledger_entry(
            session,
            profile,
            delta=credits,
            reason=reason,
        )
        await session.commit()
        return {"status": "credited"}

    if event_type == "adjustment.updated":
        if data.get("status") != "approved" or data.get("action") not in (
            "refund",
            "chargeback",
        ):
            return {"status": "ignored"}

        adj_id = data.get("id")
        txn_id = data.get("transaction_id")
        if not isinstance(adj_id, str) or not isinstance(txn_id, str):
            return {"status": "ignored"}

        refund_reason = f"paddle_refund:{adj_id}"
        existing_refund = (
            await session.exec(
                select(CreditLedger).where(CreditLedger.reason == refund_reason)
            )
        ).first()
        if existing_refund is not None:
            return {"status": "already_processed"}

        original_topup = (
            await session.exec(
                select(CreditLedger).where(
                    CreditLedger.reason == f"paddle_topup:{txn_id}"
                )
            )
        ).first()
        if original_topup is None:
            return {"status": "ignored"}

        profile = await session.get(UserProfile, original_topup.user_id)
        if profile is None:
            return {"status": "ignored"}

        deduct = min(
            Decimal(profile.credit_balance_minutes or 0),
            Decimal(original_topup.delta_minutes),
        )
        if deduct > 0:
            await add_ledger_entry(
                session,
                profile,
                delta=-deduct,
                reason=refund_reason,
            )
            await session.commit()
        return {"status": "refunded"}

    return {"status": "ignored"}
