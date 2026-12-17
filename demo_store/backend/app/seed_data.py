"""Deterministic synthetic catalog and fake customer accounts for Frosty Finds."""

from __future__ import annotations

from typing import Any

from .models import hash_password, utc_now_iso

# Synthetic fixture accounts documented in demo_store/README.md.
# Passwords are only used here at seed time to compute salted PBKDF2-SHA256 digests.
SEED_USERS_SPEC: tuple[dict[str, str], ...] = (
    {
        "user_id": "usr_clara",
        "username": "clara.winter",
        "display_name": "Clara Frost",
        "email": "clara.winter@frostyfinds.example",
        "salt_hex": "7a1d84e90c3f51ab8e2c44d01f98a23b",
        "password_demo": "frost-demo-clara",
    },
    {
        "user_id": "usr_rohan",
        "username": "rohan.snow",
        "display_name": "Rohan Verma",
        "email": "rohan.snow@frostyfinds.example",
        "salt_hex": "49b2c108fe7145da6392c80b5e4d1a77",
        "password_demo": "frost-demo-rohan",
    },
    {
        "user_id": "usr_shopper1",
        "username": "shopper1",
        "display_name": "Demo Shopper",
        "email": "shopper1@frostyfinds.example",
        "salt_hex": "9c04e317a2b568dc1094fe7a2c835b12",
        "password_demo": "frost-demo-shopper",
    },
    {
        "user_id": "usr_meera",
        "username": "meera.owner",
        "display_name": "Meera Nair",
        "email": "meera.owner@frostyfinds.example",
        "salt_hex": "15e8a6429b3c07fd28a1469c73be0584",
        "password_demo": "frost-demo-meera",
    },
)


def build_seed_products(now_iso: str | None = None) -> list[dict[str, Any]]:
    """Return deterministic winter storefront catalog items."""
    ts = now_iso or utc_now_iso()
    return [
        {
            "id": "merino-cable-scarf",
            "name": "Alpine Merino Cable Scarf",
            "subtitle": "Extra-fine 100% Australian merino wool",
            "category": "Knitwear",
            "price_minor": 4800,
            "currency": "USD",
            "description": (
                "Knit in small winter batches using lofty three-ply merino yarn. "
                "Generous length wraps comfortably for brisk morning commutes and alpine walks."
            ),
            "badge": "Best Seller",
            "image_url": "/images/merino-cable-scarf.jpg",
            "highlights": [
                "190 cm x 32 cm generous wrap sizing",
                "Breathable itch-free 19.5 micron merino",
                "Hand-finished ribbed end borders",
            ],
            "stock_available": 320,
            "updated_at": ts,
        },
        {
            "id": "fairisle-wool-sweater",
            "name": "Nordic Fair Isle Crewneck",
            "subtitle": "Heritage pine & cranberry jacquard knit",
            "category": "Knitwear",
            "price_minor": 11800,
            "currency": "USD",
            "description": (
                "Midweight lambswool sweater featuring traditional Nordic geometric yoke work. "
                "Warm enough as a solo layer indoors and neat under winter coats."
            ),
            "badge": "Small Batch",
            "image_url": "/images/fairisle-wool-sweater.jpg",
            "highlights": [
                "100% combed Shetland & lambswool blend",
                "Reinforced ribbed collar, cuffs, and hem",
                "Pre-washed for softness from first wear",
            ],
            "stock_available": 180,
            "updated_at": ts,
        },
        {
            "id": "pinecone-waxed-parka",
            "name": "Highland Waxed Canvas Parka",
            "subtitle": "Weather-resistant shell with shearling collar",
            "category": "Outerwear",
            "price_minor": 18500,
            "currency": "USD",
            "description": (
                "Built for sleet and biting coastal winds. Dry-waxed cotton canvas sheds snow "
                "while quilted recycled insulation locks in steady warmth."
            ),
            "badge": "Winter Essential",
            "image_url": "/images/pinecone-waxed-parka.jpg",
            "highlights": [
                "10 oz Scottish dry-waxed cotton exterior",
                "Fleece-lined handwarmer pockets and storm flap",
                "Two-way antique brass zipper",
            ],
            "stock_available": 90,
            "updated_at": ts,
        },
        {
            "id": "shearling-field-mittens",
            "name": "Shearling-Lined Trail Mittens",
            "subtitle": "Supple split suede with plush fleece interior",
            "category": "Outerwear",
            "price_minor": 5400,
            "currency": "USD",
            "description": (
                "Soft brushed suede exterior paired with dense shearling lining to keep "
                "fingers warm on frosty market evenings and snowy trails."
            ),
            "badge": None,
            "image_url": "/images/shearling-field-mittens.jpg",
            "highlights": [
                "Water-repellent treated suede palm and back",
                "Fold-back shearling cuff seals out drafts",
                "Reinforced thumb saddle stitching",
            ],
            "stock_available": 240,
            "updated_at": ts,
        },
        {
            "id": "cedar-hearth-candle",
            "name": "Spiced Cedar & Birch Candle",
            "subtitle": "Hand-poured soy & beeswax blend, 55 hr burn",
            "category": "Home & Hearth",
            "price_minor": 3200,
            "currency": "USD",
            "description": (
                "Earthy Atlas cedarwood, smoked birch bark, and crushed clove poured into a "
                "reusable apothecary amber jar with a turned cedar lid."
            ),
            "badge": "Festive Pick",
            "image_url": "/images/cedar-hearth-candle.jpg",
            "highlights": [
                "9 oz clean-burning cotton wick",
                "Essential-oil blend with subtle pine resin notes",
                "55-hour approximate burn time",
            ],
            "stock_available": 300,
            "updated_at": ts,
        },
        {
            "id": "tartan-lambswool-throw",
            "name": "Highland Tartan Wool Throw",
            "subtitle": "Loom-woven cabin blanket in spruce & cranberry",
            "category": "Home & Hearth",
            "price_minor": 9400,
            "currency": "USD",
            "description": (
                "Brushed pure lambswool throw woven on heritage shuttle looms. Adds instant "
                "warmth across reading chairs, guest beds, and fireside benches."
            ),
            "badge": None,
            "image_url": "/images/tartan-lambswool-throw.jpg",
            "highlights": [
                "145 cm x 190 cm including purled fringe",
                "100% pure new lambswool",
                "Naturally insulating and breathable weave",
            ],
            "stock_available": 140,
            "updated_at": ts,
        },
        {
            "id": "enamel-campfire-mug",
            "name": "Speckled Enamel Cocoa Mug Set",
            "subtitle": "Pair of heavy-gauge kiln-fired steel mugs",
            "category": "Festive Gifts",
            "price_minor": 3600,
            "currency": "USD",
            "description": (
                "Set of two slate-navy speckled enamelware mugs fired twice over heavy carbon steel. "
                "Designed for spiced hot chocolate, mulled cider, and crisp porch mornings."
            ),
            "badge": None,
            "image_url": "/images/enamel-campfire-mug.jpg",
            "highlights": [
                "Set of 2 mugs, 350 ml (12 oz) capacity each",
                "Chip-resistant rolled stainless rim",
                "Dishwasher safe; boxed for gifting",
            ],
            "stock_available": 280,
            "updated_at": ts,
        },
        {
            "id": "solstice-gift-hamper",
            "name": "Winter Solstice Cocoa & Knit Box",
            "subtitle": "Curated wooden crate with socks, cocoa & cedar sprig",
            "category": "Festive Gifts",
            "price_minor": 8600,
            "currency": "USD",
            "description": (
                "Ready-to-gift pine keepsake box packed with ribbed cabin wool socks, "
                "single-origin dark hot cocoa tin, and a handwritten winter greeting card."
            ),
            "badge": "Limited Batch",
            "image_url": "/images/solstice-gift-hamper.jpg",
            "highlights": [
                "Includes brushed merino cabin socks (one size)",
                "250 g stone-ground dark spiced cocoa tin",
                "Presented in reusable twine-bound pine crate",
            ],
            "stock_available": 25,
            "updated_at": ts,
        },
    ]


def build_seed_users() -> list[dict[str, Any]]:
    """Return synthetic user items containing only salted PBKDF2 password hashes."""
    users: list[dict[str, Any]] = []
    for spec in SEED_USERS_SPEC:
        users.append(
            {
                "user_id": spec["user_id"],
                "username": spec["username"],
                "display_name": spec["display_name"],
                "email": spec["email"],
                "password_salt": spec["salt_hex"],
                "password_hash": hash_password(spec["password_demo"], spec["salt_hex"]),
                "role": "customer",
            }
        )
    return users
