import httpx

from server.config import get_settings

RESEND_URL = "https://api.resend.com/emails"


class EmailError(Exception):
    def __init__(self, status_code: int) -> None:
        super().__init__(f"email provider returned {status_code}")
        self.status_code = status_code


def send_login_code(to: str, code: str) -> None:
    settings = get_settings()
    body = {
        "from": f"{settings.email_sender_name} <{settings.email_sender_address}>",
        "to": [to],
        "subject": "Your Keepsake sign-in code",
        "text": f"Your Keepsake sign-in code is {code}. It expires in 10 minutes.",
        "html": (
            f'<p>Your Keepsake sign-in code is</p><p style="font-size:24px"><b>{code}</b></p>'
            "<p>It expires in 10 minutes. If you didn't ask for it, ignore this email.</p>"
        ),
    }
    try:
        res = httpx.post(
            RESEND_URL,
            json=body,
            headers={"Authorization": f"Bearer {settings.resend_api_key}"},
            timeout=10,
        )
    except httpx.HTTPError:
        raise EmailError(0) from None
    if res.status_code >= 300:
        raise EmailError(res.status_code)
