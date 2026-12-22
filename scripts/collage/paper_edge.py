#!/usr/bin/env python3
"""给已经去底的 PNG 加一圈 3px 米白撕纸边，写进故事包的 collage/。

没有输入文件，或本机没有 rembg 时，打印跳过并以 0 退出，避免空跑挡住别的脚本。
播放器在 PNG 缺失时会留下色块，这里不改播放器。

用法：
    python3 scripts/collage/paper_edge.py content/stories/ch01-wind/collage/prop_coral_left.png
"""
from __future__ import annotations

import sys
from pathlib import Path

CREAM = (247, 241, 230, 255)
# MaxFilter 的核必须是奇数。7 对应向四周膨胀 3px，落在 2–4px 里。
EDGE_FILTER = 7


def paint_paper_edge(image):
    """沿不透明像素向外铺一圈米白。原图像素盖在边缘之上。"""
    from PIL import Image, ImageFilter

    rgba = image.convert("RGBA")
    dilated = rgba.getchannel("A").filter(ImageFilter.MaxFilter(EDGE_FILTER))
    edge = Image.new("RGBA", rgba.size, CREAM)
    edge.putalpha(dilated)
    edge.alpha_composite(rgba)
    return edge


def collage_destination(src: Path) -> Path:
    for parent in (src.parent, *src.parents):
        if (parent / "story.json").is_file():
            folder = parent / "collage"
            folder.mkdir(exist_ok=True)
            return folder / src.name
    folder = Path("collage")
    folder.mkdir(exist_ok=True)
    return folder / src.name


def main(argv: list[str]) -> int:
    if len(argv) < 2 or not Path(argv[1]).is_file():
        print("跳过：没有输入文件")
        return 0
    try:
        from rembg import remove
    except ImportError:
        print("跳过：没有 rembg")
        return 0
    try:
        from PIL import Image
    except ImportError:
        print("跳过：没有 Pillow")
        return 0

    src = Path(argv[1])
    raw = Image.open(src)
    cut = remove(raw)
    if not hasattr(cut, "convert"):
        import io
        cut = Image.open(io.BytesIO(cut))
    image = cut.convert("RGBA")
    if image.getextrema()[3][0] == 255:
        print("跳过：输入没有可撕的透明边")
        return 0
    dest = collage_destination(src)
    paint_paper_edge(image).save(dest)
    print(dest)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
