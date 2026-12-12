"""Render a conference report to one A4 page."""
import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageOps
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.utils import ImageReader, simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas

directory = Path(sys.argv[1])
data = json.loads((directory / "report.json").read_text(encoding="utf-8"))
font, bold = "Helvetica", "Helvetica-Bold"
dejavu = Path("/usr/share/fonts/truetype/dejavu")
if (dejavu / "DejaVuSans.ttf").is_file() and (dejavu / "DejaVuSans-Bold.ttf").is_file():
    pdfmetrics.registerFont(TTFont("Confere", str(dejavu / "DejaVuSans.ttf")))
    pdfmetrics.registerFont(TTFont("ConfereBold", str(dejavu / "DejaVuSans-Bold.ttf")))
    font, bold = "Confere", "ConfereBold"

width, height = landscape(A4)
left = 30
body_width = width - 2 * left
paper = canvas.Canvas(str(directory / "conferencia.pdf"), pagesize=(width, height), pageCompression=1)
paper.setTitle("Conferência de pedido — Confere")
paper.setAuthor("Confere")
ink, muted, line = map(HexColor, ("#171b2e", "#545c6c", "#d9dce5"))

def text(x, y, value, size=10, face=font, color=ink):
    paper.setFont(face, size)
    paper.setFillColor(color)
    paper.drawString(x, y, value)

def wrapped(x, y, value, available, size=10):
    value = " ".join((value or "—").split())
    lines = simpleSplit(value, font, size, available)
    for row in lines:
        if pdfmetrics.stringWidth(row, font, size) <= available:
            text(x, y, row, size)
            y -= 13
            continue
        part = ""
        for letter in row:
            if pdfmetrics.stringWidth(part + letter, font, size) > available:
                text(x, y, part, size)
                y -= 13
                part = ""
            part += letter
        if part:
            text(x, y, part, size)
            y -= 13
    return y

text(left, height - 40, "CONFERE", 9, bold, HexColor("#925646"))
text(left, height - 69, "Conferência de pedido", 24, bold)
text(left, height - 88, "Gerado em " + data["generated"], 9, font, muted)

pairs = data["details"]
column_width = (body_width - 24) / 2
y = height - 115
for i in range(0, len(pairs), 2):
    ends = []
    for col, (label, value) in enumerate(pairs[i:i + 2]):
        x = left + col * (column_width + 24)
        text(x, y, label, 8, bold, muted)
        ends.append(wrapped(x, y - 14, value, column_width))
    y = min(ends) - 8

paper.setStrokeColor(line)
paper.line(left, y + 2, width - left, y + 2)
y -= 16
photos = data["photos"]
text(left, y, "Fotos da conferência", 11, bold)
if not photos:
    text(left, y - 21, "Nenhuma foto anexada.", 9, font, muted)
else:
    top = y - 12
    area_height = top - 30
    count = len(photos)
    columns = max(1, min(count, math.ceil(math.sqrt(count * body_width / area_height))))
    rows = math.ceil(count / columns)
    step_x, step_y = body_width / columns, area_height / rows
    gap = min(8, step_x * 0.12, step_y * 0.12)
    caption = 12 if step_y >= 34 and step_x >= 64 else 0
    for i, photo in enumerate(photos):
        col, row = i % columns, i // columns
        x, bottom = left + col * step_x, top - (row + 1) * step_y
        tile_width, tile_height = step_x - gap, step_y - gap
        box_height = tile_height - caption
        # Embed only the pixels useful on paper while keeping every attached photo.
        with Image.open(directory / photo["file"]) as source:
            picture = ImageOps.exif_transpose(source).convert("RGB")
            picture.thumbnail((max(1, int(tile_width * 2.8)), max(1, int(box_height * 2.8))), Image.Resampling.LANCZOS)
            paper.drawImage(ImageReader(picture), x, bottom + caption, tile_width, box_height,
                            preserveAspectRatio=True, anchor="c")
        if caption:
            text(x, bottom + 3, photo["title"], 7, font, muted)
paper.showPage()
paper.save()
