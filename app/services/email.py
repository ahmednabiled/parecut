import logging
from typing import Protocol

import httpx
from fastapi import Request

logger = logging.getLogger(__name__)


class EmailSender(Protocol):
    async def send_password_reset(self, to_email: str, reset_url: str) -> None: ...


class LogEmailSender:
    """Development/test email sender that logs reset links instead of sending email."""

    def __init__(self) -> None:
        self.sent: list[tuple[str, str]] = []

    async def send_password_reset(self, to_email: str, reset_url: str) -> None:
        self.sent.append((to_email, reset_url))
        logger.info("Password reset link for %s: %s", to_email, reset_url)


class ResendEmailSender:
    """Transactional email sender backed by the Resend HTTP API."""

    def __init__(self, api_key: str, from_email: str) -> None:
        self._api_key = api_key
        self._from_email = from_email

    async def send_password_reset(self, to_email: str, reset_url: str) -> None:
        html = (
            "<p>You requested a password reset for your Parecut account.</p>"
            f'<p><a href="{reset_url}">Reset your password</a></p>'
            "<p>If you did not request this, you can safely ignore this email.</p>"
        )
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.post(
                "https://api.resend.com/emails",
                headers={"Authorization": f"Bearer {self._api_key}"},
                json={
                    "from": self._from_email,
                    "to": [to_email],
                    "subject": "Reset your Parecut password",
                    "html": html,
                },
            )
            response.raise_for_status()


def get_email_sender(request: Request) -> EmailSender:
    return request.app.state.email_sender
