"""
Image uploads -> PDF, so photos and scans go through the same local OCR -> redaction -> extraction
path as scanned PDFs. File types are recognised by their bytes, never by the file name.

Each frame becomes one page (multi-page TIFFs keep their pages). Photos are rotated upright from
their EXIF orientation, transparency is flattened onto white, and very large images are scaled
down so OCR time stays bounded. Pages are sized to fit US Letter so OCR renders them at a
consistent resolution regardless of the camera's DPI metadata.
"""

import io
import warnings
from typing import List, Optional

from PIL import Image, ImageOps, ImageSequence

try:  # HEIC/HEIF (iPhone photos) needs the pillow-heif plugin
    import pillow_heif

    pillow_heif.register_heif_opener()
    HEIF_SUPPORTED = True
except ImportError:  # pragma: no cover - depends on the install
    HEIF_SUPPORTED = False

IMAGE_FORMATS = {"PNG", "JPEG", "TIFF", "WEBP", "BMP", "GIF"} | ({"HEIF"} if HEIF_SUPPORTED else set())
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".webp", ".bmp", ".gif"} | (
    {".heic", ".heif"} if HEIF_SUPPORTED else set())

# ISO-BMFF brands used by HEIC/HEIF still images and sequences (bursts, Live Photo stills)
HEIF_BRANDS = {b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"mif1", b"msf1"}

MAX_IMAGE_PIXELS = 80_000_000   # per frame; larger files are refused as likely decompression bombs
MAX_FRAMES = 200
MAX_LONG_SIDE_PX = 5000         # ~2.5x what OCR needs at 200 DPI on a letter page
PAGE_WIDTH_IN, PAGE_HEIGHT_IN = 8.5, 11.0


class ImageConversionError(ValueError):
    pass


def sniff_kind(data: bytes) -> Optional[str]:
    """'pdf', 'image', 'heic' (HEIC without the plugin installed), or None for anything unsupported."""
    head = data[:32]
    if head.startswith(b"%PDF"):
        return "pdf"
    if head[4:8] == b"ftyp" and head[8:12] in HEIF_BRANDS:
        return "image" if HEIF_SUPPORTED else "heic"
    signatures = (
        b"\x89PNG\r\n\x1a\n",  # PNG
        b"\xff\xd8\xff",       # JPEG
        b"II*\x00", b"MM\x00*",  # TIFF
        b"BM",                 # BMP
        b"GIF87a", b"GIF89a",  # GIF
    )
    if head.startswith(signatures) or (head.startswith(b"RIFF") and head[8:12] == b"WEBP"):
        return "image"
    return None


def _flatten(frame: Image.Image) -> Image.Image:
    """RGB or greyscale with any transparency composited onto white paper."""
    if frame.mode in ("RGBA", "LA") or (frame.mode == "P" and "transparency" in frame.info):
        rgba = frame.convert("RGBA")
        paper = Image.new("RGB", rgba.size, (255, 255, 255))
        paper.paste(rgba, mask=rgba.getchannel("A"))
        return paper
    if frame.mode in ("1", "L"):
        return frame.convert("L")
    return frame.convert("RGB")


def _prepare_frame(frame: Image.Image) -> Image.Image:
    frame = ImageOps.exif_transpose(frame.copy())
    frame = _flatten(frame)
    if max(frame.size) > MAX_LONG_SIDE_PX:
        frame.thumbnail((MAX_LONG_SIDE_PX, MAX_LONG_SIDE_PX), Image.LANCZOS)
    return frame


def image_to_pdf(data: bytes) -> bytes:
    """Converts an image file (any page count) into a PDF with one page per frame."""
    previous_limit = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as image:
                if image.format not in IMAGE_FORMATS:
                    raise ImageConversionError(f"Unsupported image format: {image.format or 'unknown'}.")
                pages: List[Image.Image] = []
                for frame in ImageSequence.Iterator(image):
                    if len(pages) >= MAX_FRAMES:
                        raise ImageConversionError(f"Images with more than {MAX_FRAMES} pages are not supported.")
                    pages.append(_prepare_frame(frame))
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise ImageConversionError("The image is too large to process.")
    except ImageConversionError:
        raise
    except Exception as exc:  # truncated or corrupt files
        raise ImageConversionError("The image could not be read.") from exc
    finally:
        Image.MAX_IMAGE_PIXELS = previous_limit

    if not pages:
        raise ImageConversionError("The image contains no pages.")

    # One resolution for the whole file: the one that fits the largest page onto US Letter
    resolution = max(max(p.width / PAGE_WIDTH_IN, p.height / PAGE_HEIGHT_IN) for p in pages)
    buffer = io.BytesIO()
    pages[0].save(buffer, format="PDF", save_all=True, append_images=pages[1:], resolution=max(resolution, 1.0))
    return buffer.getvalue()
