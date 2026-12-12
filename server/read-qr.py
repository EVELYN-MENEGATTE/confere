"""Read QR and linear barcode symbols from a grayscale PNG/PGM decoded by ffmpeg (PGM P5)."""
from collections import Counter
import ctypes as c
from ctypes.util import find_library
import json
import sys

def read_qr(data, masked_path):
    magic, resolution, maxval, pixels = data.split(b'\n', 3)
    width, height = map(int, resolution.split())
    if magic != b'P5' or maxval != b'255' or len(pixels) != width * height:
        raise ValueError("PGM inválido")
    lib = c.CDLL(find_library("zbar") or "libzbar.so.0")
    def bind(name, result, *args):
        function = getattr(lib, "zbar_" + name)
        function.restype, function.argtypes = result, args
        return function
    ptr, uint, integer, size = c.c_void_p, c.c_uint, c.c_int, c.c_ulong
    scanner = bind("image_scanner_create", ptr)()
    image = bind("image_create", ptr)()
    try:
        setup = bind("image_scanner_set_config", integer, ptr, integer, integer, integer)
        setup(scanner, 0, 0, 0)
        qr_type = 64
        for symbology in (qr_type, 39, 128):  # QR, Code 39, Code 128
            setup(scanner, symbology, 0, 1)
        bind("image_set_format", None, ptr, size)(image, int.from_bytes(b'Y800', 'little'))
        bind("image_set_size", None, ptr, uint, uint)(image, width, height)
        buffer = c.create_string_buffer(pixels)
        bind("image_set_data", None, ptr, ptr, size, ptr)(image, buffer, len(pixels), None)
        bind("scan_image", integer, ptr, ptr)(scanner, image)
        symbol = bind("image_first_symbol", ptr, ptr)(image)
        qr_values, barcodes = [], []
        symbol_type = bind("symbol_get_type", integer, ptr)
        orientation = bind("symbol_get_orientation", integer, ptr)
        orientations = Counter()
        cleaned = bytearray(pixels)
        locations = bind("symbol_get_loc_size", uint, ptr)
        get_x = bind("symbol_get_loc_x", integer, ptr, uint)
        get_y = bind("symbol_get_loc_y", integer, ptr, uint)
        while symbol:
            address = bind("symbol_get_data", ptr, ptr)(symbol)
            length = bind("symbol_get_data_length", uint, ptr)(symbol)
            code = c.string_at(address, length).decode("utf-8", "replace")
            is_qr = symbol_type(symbol) == qr_type
            (qr_values if is_qr else barcodes).append(code)
            if is_qr and orientation(symbol) >= 0:
                orientations[orientation(symbol)] += 1
            points = [(get_x(symbol, i), get_y(symbol, i)) for i in range(locations(symbol))]
            if is_qr and len(points) >= 4:
                left = max(0, min(x for x, y in points) - 5)
                right = min(width, max(x for x, y in points) + 6)
                top = max(0, min(y for x, y in points) - 5)
                bottom = min(height, max(y for x, y in points) + 6)
                blank = b"\xff" * max(0, right - left)
                for row in range(top, bottom):
                    cleaned[row * width + left:row * width + right] = blank
            symbol = bind("symbol_next", ptr, ptr)(symbol)
        with open(masked_path, "wb") as masked:
            masked.write(b"\n".join((magic, resolution, maxval, cleaned)))
        most_common = orientations.most_common(2)
        direction = most_common[0][0] if most_common and (len(most_common) == 1 or most_common[0][1] > most_common[1][1]) else None
        return {"qr": qr_values, "barcodes": barcodes, "orientation": direction}
    finally:
        bind("image_destroy", None, ptr)(image)
        bind("image_scanner_destroy", None, ptr)(scanner)

with open(sys.argv[1], "rb") as source:
    print(json.dumps(read_qr(source.read(), sys.argv[2]), ensure_ascii=False))
