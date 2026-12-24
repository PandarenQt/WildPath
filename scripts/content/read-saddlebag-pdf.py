"""Read the magic items of a Griffon's Saddlebag PDF the maintainer owns into JSON, with each item's picture.

    python scripts/content/read-saddlebag-pdf.py <book.pdf> <output folder>

Needs `pip install pymupdf pillow` (used by this script only, never by the system). Writes `<output>/items.json` (name,
type line, body as HTML, page, picture), `<output>/index.json` (the book's own item table, to check the items against)
and `<output>/images/*.webp`. Next: build-saddlebag-module.mjs. The output is the book's text and art: for personal use,
never inside this repository.

The layout is read by typeface: a small-caps heading is an item's name, the italic lines under it its type line, and the
body runs down two columns. A caption under a picture names its item.
"""
import difflib
import html
import io
import json
import re
import sys
from pathlib import Path

import pymupdf
from PIL import Image

NAME, TYPE_LINE, CAPTION, QUOTE = "DollyPro", "Vollkorn-Italic", "ZatannaMisdirection", "IM_FELL"
TABLE = ("UnitRoundedPro", "ScalaSansPro")
FOOTER_Y, TAB_X, MIDDLE_X, INDENT = 760, 585, 306, 5
FLAGS = pymupdf.TEXT_PRESERVE_WHITESPACE | pymupdf.TEXT_MEDIABOX_CLIP
plain = lambda text: text.replace("\ufeff", "").replace("\u00a0", " ").replace("\u200b", "")
key = lambda text: re.sub(r"[^a-z0-9]", "", text.lower())


def lines_of(page):
    """A page's text lines: (x, y, right, spans), each span (font, size, text)."""
    found, seen = [], set()
    for block in page.get_text("dict", flags=FLAGS)["blocks"]:
        for line in block.get("lines", []):
            spans = [(span["font"].split("+")[-1], span["size"], plain(span["text"])) for span in line["spans"]]
            text = "".join(span[2] for span in spans)
            x, y, right, _ = line["bbox"]
            # A layered PDF can hold one line twice.
            if text.strip() and (round(x), round(y), text) not in seen:
                seen.add((round(x), round(y), text))
                found.append((x, y, right, [span for span in spans if span[2]]))
    return found


def font_of(line):
    return next((span[0] for span in line[3] if span[2].strip()), "")


def markup(spans):
    """A line's words with their emphasis, soft hyphens kept for `join`."""
    out = ""
    for font, _, text in spans:
        words = html.escape(text, quote=False)
        if "BoldItal" in font:
            out += f"<strong><em>{words}</em></strong>"
        elif "Bold" in font or "Black" in font:
            out += f"<strong>{words}</strong>"
        elif "Italic" in font:
            out += f"<em>{words}</em>"
        else:
            out += words
    return out


def join(lines):
    """A paragraph's lines as one: a line-end soft hyphen is no hyphen, a hard one needs no space."""
    text = ""
    for line in lines:
        # Emphasis running over the line's end is one run.
        closed = re.search(r"((?:</\w+>)*)$", text).group(1)
        core = text[:len(text) - len(closed)]
        if core.endswith("\u00ad"):
            text = core[:-1] + closed + line
        elif not text or re.search(r"[-\u2014\u2013/]$", core):
            text += line
        else:
            text = text.rstrip() + " " + line.lstrip()
    for _ in range(2):
        text = re.sub(r"</em></strong>( ?)<strong><em>", r"\1", text)
        text = re.sub(r"</(em|strong)>( ?)<\1>", r"\2", text)
    return re.sub(r"\s+", " ", text.replace("\u00ad", "")).strip()


def table_html(lines):
    """Lines of table text as rows and cells: a column starts at its heading, a cell's lines sit closer than its rows do,
    and every cell is centred on its row's height."""
    lines = sorted(lines, key=lambda line: (line[1], line[0]))
    heads = [line for line in lines if font_of(line).startswith("ScalaSansPro")]
    starts = []
    for x in sorted(line[0] for line in heads or lines):
        if not starts or x - starts[-1] > 14:
            starts.append(x)
    column = lambda line: min(range(len(starts)), key=lambda at: abs(starts[at] - line[0]))
    columns = [[] for _ in starts]
    for line in lines:
        if line in heads:
            continue
        cells = columns[column(line)]
        if cells and line[1] - cells[-1][-1][1] < 13:
            cells[-1].append(line)
        else:
            cells.append([line])
    middle = lambda cell: (cell[0][1] + cell[-1][1]) / 2
    anchors = [middle(cell) for cell in max(columns, key=len)]
    rows = [[[] for _ in starts] for _ in anchors]
    for at, cells in enumerate(columns):
        for cell in cells:
            rows[min(range(len(anchors)), key=lambda row: abs(anchors[row] - middle(cell)))][at] += [markup(line[3]) for line in cell]
    head = [join([html.escape("".join(span[2] for span in line[3])) for line in heads if column(line) == at]) for at in range(len(starts))]
    row_html = lambda cells, tag: "<tr>" + "".join(f"<{tag}>{cell}</{tag}>" for cell in cells) + "</tr>"
    return (f"<table>{'<thead>' + row_html(head, 'th') + '</thead>' if heads else ''}<tbody>"
            + "".join(row_html([join(cell) for cell in row], "td") for row in rows) + "</tbody></table>")


def body_html(parts):
    """An item's body: paragraphs (a new one starts indented) and tables."""
    out, paragraph, table = [], [], []
    bullet = None

    def flush():
        if paragraph:
            out.append(f"<li>{join(paragraph)}</li>" if bullet else f"<p>{join(paragraph)}</p>")
            paragraph.clear()
        if table:
            out.append(table_html(table))
            table.clear()

    for kind, line, indented in parts:
        if kind == "table":
            if paragraph:
                flush()
                bullet = None
            table.append(line)
            continue
        spans = line[3]
        if font_of(line).startswith("Wingdings"):
            flush()
            bullet = line[0]
            spans = [span for span in spans if not span[0].startswith("Wingdings")]
        elif bullet is not None and line[0] - bullet > 5:
            pass
        elif table or indented or bullet is not None:
            flush()
            bullet = None
        paragraph.append(markup(spans))
    flush()
    return re.sub(r"((?:<li>.*?</li>)+)", r"<ul>\1</ul>", "".join(out))


def read_items(document, first, last):
    items, captions = [], []
    for number in range(first, last):
        columns = ([], [])
        for line in lines_of(document[number]):
            x, y, right, spans = line
            font = font_of(line)
            if y > FOOTER_Y or x > TAB_X or font.startswith((QUOTE, "MrsEaves", "Rift")):
                continue
            if font.startswith(CAPTION):
                captions.append((number, line))
                continue
            columns[0 if x < MIDDLE_X else 1].append(line)
        for column in columns:
            column.sort(key=lambda line: (round(line[1]), line[0]))
            body = [line[0] for line in column if font_of(line).startswith("Bookmania")]
            left = min(body) if body else 0
            for line in column:
                font, text = font_of(line), "".join(span[2] for span in line[3]).strip()
                current = items[-1] if items else None
                if font.startswith(NAME) and line[3][0][1] > 12:
                    # A name over two lines: no type line has come yet.
                    if current and not current["type"] and not current["parts"]:
                        current["name"] += f" {text}"
                    else:
                        items.append({"name": text, "type": "", "page": number + 1, "parts": []})
                elif current is None:
                    continue
                elif font.startswith(TYPE_LINE) and not current["parts"]:
                    current["type"] = f"{current['type']} {text}".strip()
                else:
                    kind = "table" if font.startswith(TABLE) else "text"
                    current["parts"].append((kind, line, line[0] - left > INDENT))
    return items, captions


def read_index(document, first, last):
    """The book's own table of its items: name, type, rarity, attunement and page."""
    rows = []
    for number in range(first, last):
        lines = [line for line in lines_of(document[number]) if line[1] < FOOTER_Y]
        # Left and right pages set the table at different distances from the edge: its header says where.
        if number == first:
            # The first page is the legend and what comes before the table.
            legend = max((line[1] for line in lines if "".join(span[2] for span in line[3]).strip() == "Item Name"), default=0)
            lines = [line for line in lines if line[1] >= legend]
        starts = {"".join(span[2] for span in line[3]).strip(): line[0] for line in lines if font_of(line).startswith("ScalaSansPro")}
        if "Item Name" not in starts or "Page" not in starts:
            continue
        cells = [line for line in lines if font_of(line).startswith("UnitRoundedPro") and "Black" not in font_of(line)]
        columns = [("name", starts["Item Name"], starts["Type"]), ("type", starts["Type"], starts["Rarity"]), ("rarity", starts["Rarity"], starts["Sub"]),
                   ("attunement", starts["Requires Attunement?"], starts["Page"])]
        pages = sorted((line for line in cells if line[0] > starts["Page"] - 4), key=lambda line: line[1])
        for page in pages:
            row = {"page": int(re.sub(r"\D", "", "".join(span[2] for span in page[3])) or 0)}
            for name, low, high in columns:
                # A row's cell may run over two lines, set about its middle.
                own = [line for line in cells if low - 4 <= line[0] < high - 4 and min(pages, key=lambda at: abs(at[1] - line[1])) is page]
                row[name] = " ".join("".join(span[2] for span in line[3]).strip() for line in sorted(own, key=lambda line: line[1]))
            rows.append(row)
    return rows


def picture(document, xref, mask):
    """An embedded picture with its transparency, at most 512 pixels across."""
    pixels = pymupdf.Pixmap(document, xref)
    if pixels.colorspace is None or pixels.colorspace.n != 3:
        pixels = pymupdf.Pixmap(pymupdf.csRGB, pixels)
    image = Image.open(io.BytesIO(pixels.tobytes("png"))).convert("RGB")
    cover = Image.open(io.BytesIO(pymupdf.Pixmap(document, mask).tobytes("png"))).convert("L")
    image.putalpha(cover.resize(image.size))
    image.thumbnail((512, 512))
    return image


def stain(document, xref, mask):
    """Whether a picture is a paint stain on white, not an item: much of what shows is pure white."""
    image = picture(document, xref, mask)
    image.thumbnail((64, 64))
    shown = [pixel for pixel in image.getdata() if pixel[3] > 200]
    return not shown or sum(min(pixel[:3]) > 247 for pixel in shown) / len(shown) > 0.15


def distance(box, x, y):
    """How far a point is from a picture's inner part (its edges are often clear), a little more the further from its middle."""
    left, top, right, bottom = box
    inset_x, inset_y = (right - left) * 0.1, (bottom - top) * 0.1
    away = max(left + inset_x - x, 0, x - right + inset_x) + max(top + inset_y - y, 0, y - bottom + inset_y)
    return away + (abs(x - (left + right) / 2) + abs(y - (top + bottom) / 2)) * 0.15


def read_pictures(document, captions, items, folder):
    """Each caption's picture, the nearest embedded one. Returns the captions that found none."""
    folder.mkdir(parents=True, exist_ok=True)
    named, missing = {key(item["name"]): item for item in items}, []
    # A picture on several pages is the page's own decoration.
    uses = [image[0] for page in document for image in page.get_images()]
    shared = {xref for xref in set(uses) if uses.count(xref) > 2}
    for number in sorted({number for number, _ in captions}):
        lines = sorted((line for at, line in captions if at == number), key=lambda line: line[1])
        groups = []
        for line in lines:
            centre = (line[0] + line[2]) / 2
            above = next((group for group in groups if abs(group["centre"] - centre) < 12 and 0 < line[1] - group["bottom"] < 13), None)
            text = "".join(span[2] for span in line[3]).strip()
            if above:
                above.update(text=f"{above['text']} {text}", bottom=line[1])
            else:
                groups.append({"text": text, "centre": centre, "top": line[1], "bottom": line[1]})
        # An item's art is cut out (it has a mask); a paint stain or a scene behind the page is not.
        masks = {image[0]: image[1] for image in document[number].get_images() if image[1]}
        placed = {info["xref"]: info["bbox"] for info in document[number].get_image_info(xrefs=True)
                  if info["xref"] in masks and info["xref"] not in shared and info["bbox"][2] - info["bbox"][0] > 25 and 25 < info["bbox"][3] - info["bbox"][1] < 780}
        placed = {xref: box for xref, box in placed.items() if not stain(document, xref, masks[xref])}
        # Nearest first, one picture each: a caption stands under, beside or on its picture.
        pairs = sorted((distance(box, group["centre"], (group["top"] + group["bottom"]) / 2), at, xref)
                       for at, group in enumerate(groups) for xref, box in placed.items())
        taken = {}
        for away, at, xref in pairs:
            if at not in taken and xref not in taken.values() and away < 130:
                taken[at] = xref
        # Two captions that would each be nearer with the other's picture trade.
        cost = {(at, xref): away for away, at, xref in pairs}
        for one in list(taken):
            for other in list(taken):
                if cost[one, taken[other]] + cost[other, taken[one]] < cost[one, taken[one]] + cost[other, taken[other]]:
                    taken[one], taken[other] = taken[other], taken[one]
        for at, group in enumerate(groups):
            if at not in taken:
                missing.append((number + 1, group["text"]))
                continue
            xref = taken[at]
            name = f"{re.sub(r'[^a-z0-9]+', '-', group['text'].lower()).strip('-')}.webp"
            picture(document, xref, masks[xref]).save(folder / name, "WEBP", quality=85)
            # A caption may be misspelled or shortened ("Gossiper's Cuff"): the closest name near its page.
            close = difflib.get_close_matches(key(group["text"]), [name for name, item in named.items() if abs(item["page"] - number - 1) < 4], 1, 0.72)
            item = named.get(key(group["text"])) or (named[close[0]] if close else None)
            if item is None:
                missing.append((number + 1, f"{group['text']} (a picture, but no such item)"))
            if item is not None:
                item["image"] = name
    return missing


def main(source, output):
    document, output = pymupdf.open(source), Path(output)
    contents = document.get_toc()
    page_of = {title: page - 1 for _, title, page in reversed(contents)}
    first = next(page - 1 for level, title, page in contents if level == 2 and title == "A")
    items, captions = read_items(document, first, len(document))
    items = [item for item in items if item["type"]]
    for item in items:
        item["html"] = body_html(item.pop("parts"))
    missing = read_pictures(document, captions, items, output / "images")
    index = read_index(document, page_of["Magic Items Table"], page_of["Random Treasure Tables"])
    output.mkdir(parents=True, exist_ok=True)
    for name, value in (("items.json", items), ("index.json", index)):
        (output / name).write_text(json.dumps(value, ensure_ascii=False, indent=1), encoding="utf8")
    print(f"{len(items)} items ({sum('image' in item for item in items)} with a picture), {len(index)} in the book's table")
    for page, text in missing:
        print(f"  page {page}: {text}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    sys.stdout.reconfigure(encoding="utf8")
    main(*sys.argv[1:])
