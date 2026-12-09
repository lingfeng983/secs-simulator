#!/usr/bin/env python3
"""生成应用图标：与界面左上角的 AppMark 同款——圆角渐变底 + 五根信号柱。

口径与 `secs-simulator-ui/src/shared/ui/AppMark.tsx` 保持一致：
32 单位画布、圆角半径 8.5、底色从 --accent-bright 渐变到 --accent、
五根白色信号柱（线宽 2.4、圆头）。图标要跟着界面标记走，不再单独设计一套。

输出（secs-simulator-gui/assets/）：
  icon.png     1024x1024，唯一被消费的源图：`npm run icon`（tauri icon）用它
               生成 src-tauri/icons/ 下的 NSIS 图标与托盘图
  icon.ico     16..256 多尺寸
  icon-<n>.png 16/32/48/64/128/256（留作他用，构建链路不消费）
"""

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "assets"
SCALE = 2
SIZE = 1024
S = SIZE * SCALE
UNIT = S / 32  # AppMark 的 viewBox 是 0..32

ACCENT_BRIGHT = (0x14, 0xB8, 0xA6)
ACCENT = (0x0F, 0x76, 0x6E)
BAR_FILL = (255, 255, 255, 242)  # #fff，opacity 0.95

# AppMark 里五根信号柱：(x, 上端 y, 下端 y)
BARS = (
    (8.0, 16.0, 20.5),
    (12.0, 13.5, 22.5),
    (16.0, 13.5, 20.0),
    (20.0, 11.0, 22.0),
    (24.0, 15.5, 19.0),
)


def gradient() -> Image.Image:
    """圆角矩形内的左上→右下线性渐变（对应 SVG 的 x1=0,y1=0,x2=1,y2=1）。"""
    ys, xs = np.mgrid[0:S, 0:S]
    origin = 1.0 * UNIT
    span = 30.0 * UNIT
    t = np.clip(((xs - origin) + (ys - origin)) / (2.0 * span), 0.0, 1.0)
    channels = [
        ACCENT_BRIGHT[i] + (ACCENT[i] - ACCENT_BRIGHT[i]) * t for i in range(3)
    ]
    alpha = np.full_like(t, 255.0)
    return Image.fromarray(
        np.dstack([*channels, alpha]).astype(np.uint8), mode="RGBA"
    )


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)

    rect = [1 * UNIT, 1 * UNIT, 31 * UNIT, 31 * UNIT]
    radius = 8.5 * UNIT
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(rect, radius=radius, fill=255)

    img = gradient()

    bars = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bd = ImageDraw.Draw(bars)
    width = round(2.4 * UNIT)
    cap = width / 2
    for x, top, bottom in BARS:
        cx = x * UNIT
        bd.line([(cx, top * UNIT), (cx, bottom * UNIT)], fill=BAR_FILL, width=width)
        for cy in (top * UNIT, bottom * UNIT):
            bd.ellipse([cx - cap, cy - cap, cx + cap, cy + cap], fill=BAR_FILL)
    img.alpha_composite(bars)
    img.putalpha(mask)

    icon = img.resize((SIZE, SIZE), Image.LANCZOS)
    icon.save(OUT / "icon.png", "PNG", optimize=True)
    for n in (16, 32, 48, 64, 128, 256):
        icon.resize((n, n), Image.LANCZOS).save(OUT / f"icon-{n}.png", "PNG", optimize=True)
    icon.save(OUT / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48),
                                       (64, 64), (128, 128), (256, 256)])
    print("written:", OUT)


if __name__ == "__main__":
    main()
