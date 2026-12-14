"""Checks on free text from the browser. Structured payloads are checked by fixed schemas instead
(see server/routers/agent.py), so only ids, known scene labels and bounded numbers get through.

The instruction check is a heuristic: it catches capitalised names, file names, paths, emails, phone
numbers and image data, but a lowercase name ("anna") looks like any other word. The browser's
name-to-id mapping stays the primary control.
"""

import re

PERSON_ID = re.compile(r"^P\d{1,6}$")
PHOTO_ID = re.compile(r"^photo_\d{1,9}$")

# The scene labels the browser's classifier may send. Shared with web/src/agent/client.ts.
SCENE_LABELS: tuple[str, ...] = (
    "ceremony",
    "vows",
    "rings",
    "first kiss",
    "speeches",
    "toast",
    "first dance",
    "dancing",
    "dinner",
    "cake",
    "party",
    "group photo",
    "portrait",
    "couple",
    "family",
    "kids",
    "candid",
    "getting ready",
    "venue",
    "decor",
    "details",
    "food",
    "drinks",
    "games",
    "presents",
    "outdoors",
    "beach",
    "mountains",
    "city",
    "landmark",
    "travel",
    "night",
    "sunset",
    "pets",
    "sports",
    "stage",
    "workshop",
    "office",
)

_ID_TOKEN = re.compile(r"\bP\d{1,6}\b|\bphoto_\d{1,9}\b")
_FILENAME = re.compile(
    r"[\w-]\.(jpe?g|png|gif|webp|heic|heif|avif|tiff?|bmp|raw|dng|cr[23]|nef|arw|orf|rw2|mov|mp4|m4v|avi)\b",
    re.IGNORECASE,
)
_IMAGE_DATA = re.compile(r"data:|base64,|[A-Za-z0-9+/=_-]{40,}")
_PATH = re.compile(r"[\\/][\w.-]+[\\/]|^[A-Za-z]:\\|~/")
_EMAIL = re.compile(r"\S@\S")
_PHONE = re.compile(r"(?:\d[\s().-]?){9,}")


class NotPseudonymous(ValueError):
    pass


def check_instruction(text: str) -> None:
    """The browser lowercases the instruction after replacing people with ids, so any capital letter
    outside an id is treated as a name that slipped through."""
    if _FILENAME.search(text):
        raise NotPseudonymous("looks_like_filename")
    if _IMAGE_DATA.search(text):
        raise NotPseudonymous("looks_like_image_data")
    if _PATH.search(text):
        raise NotPseudonymous("looks_like_path")
    if _EMAIL.search(text):
        raise NotPseudonymous("looks_like_email")
    if _PHONE.search(text):
        raise NotPseudonymous("looks_like_phone_number")
    if any(c.isupper() for c in _ID_TOKEN.sub("", text)):
        raise NotPseudonymous("uppercase_outside_ids")
