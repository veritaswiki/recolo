#!/usr/bin/env python3
"""Render Recolo.svg with Inkscape, or verify the checked-in ICNS using Python alone."""
import argparse
from pathlib import Path
import struct
import subprocess
import tempfile
import zlib

ICONS = Path(__file__).resolve().parents[1] / 'assets/icons'
PACK = ICONS / 'Recolo.icns'
# AppKit's five logical point sizes at 1x and 2x.
SIZES = {b'icp4': 16, b'ic11': 32, b'icp5': 32, b'ic12': 64, b'ic07': 128,
         b'ic13': 256, b'ic08': 256, b'ic14': 512, b'ic09': 512, b'ic10': 1024}


def block(kind, data):
    return struct.pack('>4sI', kind, len(data) + 8) + data


def render():
    images = {}
    with tempfile.TemporaryDirectory(prefix='recolo-icons-') as work:
        for size in sorted(set(SIZES.values())):
            path = Path(work) / f'{size}.png'
            subprocess.run(['inkscape', ICONS / 'Recolo.svg', '-w', str(size), '-o', path], check=True)
            images[size] = path.read_bytes()
    return block(b'icns', b''.join(block(k, images[size]) for k, size in SIZES.items()))


def verify(data):
    if struct.unpack_from('>4sI', data) != (b'icns', len(data)):
        raise ValueError('incorrect ICNS header')
    cursor = 8
    pending = dict(SIZES)
    while cursor < len(data):
        kind, length = struct.unpack_from('>4sI', data, cursor)
        size = pending.pop(kind)
        image = data[cursor + 8:cursor + length]
        if length < 41 or not image.startswith(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'):
            raise ValueError(f'invalid PNG block {kind!r}')
        if struct.unpack_from('>IIBB', image, 16) != (size, size, 8, 6):
            raise ValueError(f'incorrect dimensions or missing RGBA for {kind!r}')
        offset = 8
        while offset < len(image):
            n, name = struct.unpack_from('>I4s', image, offset)
            end = offset + 8 + n
            if zlib.crc32(image[offset+4:end]) != struct.unpack_from('>I', image, end)[0]:
                raise ValueError(f'corrupt PNG in {kind!r}')
            offset = end + 4
        if name != b'IEND' or offset != len(image):
            raise ValueError(f'incomplete PNG in {kind!r}')
        cursor += length
    if cursor != len(data) or pending:
        raise ValueError('incomplete ICNS pack')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--render', action='store_true', help='Rebuild the icon after editing its SVG')
    args = parser.parse_args()
    contents = render() if args.render else PACK.read_bytes()
    verify(contents)
    if args.render:
        PACK.write_bytes(contents)
    print('PASS Recolo.icns: 10 RGBA representations, 16–1024 px')
