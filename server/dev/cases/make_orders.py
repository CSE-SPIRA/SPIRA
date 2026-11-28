#!/usr/bin/env python3
"""Draw synthetic App share images into out/ from the case matrix."""

from __future__ import annotations

import argparse
from datetime import date
from pathlib import Path

import yaml
from PIL import Image, ImageDraw, ImageFont

CASES = Path(__file__).resolve().parent
FONTS = CASES.parents[2] / "demo-shell" / "design" / "fonts"


def won(amount: int) -> str:
    return f"{amount:,}원"


def render(items: list[dict], order_date: date) -> Image.Image:
    width, row_height = 1080, 174
    rows_top = 440
    total_top = rows_top + len(items) * row_height + 36
    image = Image.new("RGB", (width, total_top + 216), "#f5f6f4")
    draw = ImageDraw.Draw(image)
    ink, muted, green = "#202824", "#525d56", "#216249"
    regular = FONTS / "IBMPlexSansKR-Regular.otf"
    bold = FONTS / "IBMPlexSansKR-Bold.otf"

    def label(x, y, value, size, *, color=ink, strong=False, anchor="lt"):
        font = ImageFont.truetype(str(bold if strong else regular), size)
        draw.text((x, y), value, font=font, fill=color, anchor=anchor)

    draw.rectangle((0, 0, width, 340), fill="white")
    label(56, 29, "10:24", 31, strong=True)
    for i, height in enumerate((11, 17, 23, 29)):
        draw.rounded_rectangle((906 + i * 12, 59 - height, 913 + i * 12, 59), radius=3, fill=ink)
    draw.rounded_rectangle((973, 32, 1024, 58), radius=6, outline=ink, width=3)
    draw.rectangle((980, 39, 1016, 51), fill=ink)
    draw.rectangle((1025, 40, 1029, 51), fill=ink)
    draw.line(((72, 116), (58, 129), (72, 142)), fill=ink, width=5)
    label(540, 116, "오늘장보기", 36, color=green, strong=True, anchor="mt")
    draw.line((0, 177, width, 177), fill="#e3e8e4", width=2)
    label(56, 222, "주문 완료", 59, strong=True)
    label(56, 294, f"주문일  {order_date:%Y.%m.%d}  10:24", 31, color=muted)

    draw.rounded_rectangle((40, 367, 1040, total_top - 18), radius=24, fill="white")
    label(70, 393, f"주문 상품 {len(items)}종", 36, strong=True)
    total = 0
    for i, item in enumerate(items):
        y = rows_top + i * row_height
        draw.line((70, y + 8, 1010, y + 8), fill="#e3e8e4", width=2)
        label(70, y + 30, item["name"], 39, strong=True)
        label(70, y + 87, f'옵션  {item["option"]}  ·  수량 {item["qty"]}개', 31, color=muted)
        if item["qty"] > 1:
            label(70, y + 130, f'개당 {won(item["price"])}', 28, color=muted)
        label(1010, y + 127, won(item["price"] * item["qty"]), 35, strong=True, anchor="rt")
        total += item["price"] * item["qty"]

    draw.rounded_rectangle((40, total_top, 1040, total_top + 158), radius=24, fill="#e9f1ec")
    label(70, total_top + 24, "총 결제 금액", 40, strong=True)
    label(1010, total_top + 25, won(total), 46, color=green, strong=True, anchor="rt")
    label(70, total_top + 102, "배송비 무료", 29, color=muted)
    return image


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", type=date.fromisoformat, default=date(2026, 7, 18),
                        help="displayed order date (YYYY-MM-DD)")
    args = parser.parse_args()
    cases = yaml.safe_load((CASES / "cases.yaml").read_text(encoding="utf-8"))
    out = CASES / "out"
    out.mkdir(exist_ok=True)
    for case in cases:
        image = render(case["items"], args.date)
        path = out / f'{case["id"]}.png'
        image.save(path, optimize=True)
        print(f"{path.name:24} {image.width} × {image.height}  {path.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
