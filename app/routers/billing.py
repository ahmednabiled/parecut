from fastapi import APIRouter, Depends, HTTPException, status

from app.deps import get_current_user
from app.models import User
from app.schemas import CheckoutRequest, CheckoutResponse, TopUpPackRead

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


@router.get("/packs", response_model=list[TopUpPackRead])
async def list_packs() -> list[TopUpPackRead]:
    return TOPUP_PACKS


@router.post("/checkout", response_model=CheckoutResponse)
async def create_checkout(
    payload: CheckoutRequest,
    user: User = Depends(get_current_user),
) -> CheckoutResponse:
    pack = _PACKS_BY_ID.get(payload.pack_id)
    if pack is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Credit pack not found",
        )
    return CheckoutResponse(
        status="coming_soon",
        pack_id=pack.id,
        message="Online checkout is coming soon. Contact support to top up manually during beta.",
    )
