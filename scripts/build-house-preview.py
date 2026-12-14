"""Align calibration photos and build additive, browser-ready light layers.

Usage: python scripts/build-house-preview.py /path/to/xmas-lights
Requires numpy, Pillow and opencv-python-headless (offline build tools only).
Originals stay untouched; exported images contain no camera/GPS metadata.
"""
import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps


def read(path, width):
    image = ImageOps.exif_transpose(Image.open(path)).convert('RGB')
    image.thumbnail((width, width))
    return np.asarray(image).copy()


def align(image, base):
    # Local contrast preserves dark architectural details across phone exposures.
    clahe = cv2.createCLAHE(2.0, (8, 8))
    gray = lambda a: clahe.apply(cv2.cvtColor(a, cv2.COLOR_RGB2GRAY))
    sift = cv2.SIFT_create(nfeatures=8000, contrastThreshold=0.015)
    ka, da = sift.detectAndCompute(gray(image), None)
    kb, db = sift.detectAndCompute(gray(base), None)
    pairs = cv2.BFMatcher().knnMatch(da, db, k=2)
    good = [a for a, b in pairs if a.distance < 0.7 * b.distance]
    if len(good) < 12:
        raise ValueError('Too few shared details to align a photo; retake from the same position.')
    src = np.float32([ka[m.queryIdx].pt for m in good])
    dst = np.float32([kb[m.trainIdx].pt for m in good])
    matrix, inliers = cv2.estimateAffinePartial2D(src, dst, method=cv2.RANSAC, ransacReprojThreshold=3)
    if matrix is None or inliers.sum() < 12:
        raise ValueError('Photo alignment failed.')
    print(f'  {int(inliers.sum())}/{len(good)} matching details')
    h, w = base.shape[:2]
    aligned = cv2.warpAffine(image, matrix, (w, h))
    valid = cv2.warpAffine(np.ones(image.shape[:2], np.uint8), matrix, (w, h))
    return aligned.astype(np.float32), valid


def light_layer(image, base, valid):
    # Match ambient exposure per color. The median ignores the added lights,
    # which occupy a small fraction of the scene. Subtract the common background.
    source = cv2.GaussianBlur(image, (0, 0), 2)
    target = cv2.GaussianBlur(base, (0, 0), 2)
    gain = []
    for c in range(3):
        mask = (target[:, :, c] > 12) & (source[:, :, c] > 12) & (valid > 0)
        gain.append(float(np.median(target[:, :, c][mask] / source[:, :, c][mask])))
    corrected = image * np.clip(gain, 0.2, 3)
    difference = np.maximum(0, corrected - base - 4)
    # Soft noise gate removes tiny JPEG/exposure residuals without hard cutouts.
    strength = cv2.GaussianBlur(difference.max(axis=2), (0, 0), 1)
    difference *= np.clip((strength - 6) / 14, 0, 1)[:, :, None]
    difference[valid == 0] = 0
    return np.clip(difference, 0, 255).astype(np.uint8)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('photos', type=Path)
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parents[1] / 'public/house-preview')
    parser.add_argument('--width', type=int, default=1440)
    parser.add_argument('--regions', type=Path, default=Path(__file__).with_name('house-preview-regions.json'))
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    # The all-on capture supplies one consistent geometry and exposure. Individual
    # captures identify ownership of its light, rather than adding eight camera
    # exposures (which would multiply glow, moonlight and registration errors).
    reference = read(args.photos / 'all-channels.JPG', args.width)
    off, valid = align(read(args.photos / 'no-channels.JPG', args.width), reference)
    base = np.minimum(off, reference.astype(np.float32))
    evidence = []
    for channel in range(1, 9):
        print(f'Channel {channel}')
        aligned, channel_valid = align(read(args.photos / f'channel-{channel}.JPG', args.width), reference)
        valid &= channel_valid
        layer = light_layer(aligned, off, channel_valid)
        strength = cv2.GaussianBlur(layer.astype(np.float32).max(axis=2), (0, 0), 5)
        evidence.append(strength ** 2)
    weights = np.stack(evidence)
    # Similar wrapped trees and spill on snow can confuse automatic ownership.
    # These photographed channel regions anchor the calibration to the actual
    # installation. Soft edges retain the natural glow around each region.
    regions = json.loads(args.regions.read_text())['channels']
    h, w = reference.shape[:2]
    coverage = np.zeros((h, w), np.float32)
    for c, boxes in enumerate(regions):
        region = np.zeros((h, w), np.float32)
        for x1, y1, x2, y2 in boxes:
            region[int(y1*h):int(y2*h), int(x1*w):int(x2*w)] = 1
        region = cv2.GaussianBlur(region, (0, 0), w * 0.012)
        coverage = np.maximum(coverage, region)
        weights[c] = np.maximum(weights[c], 400) * region ** 3
    total = weights.sum(axis=0)
    weights /= np.maximum(total, 0.001)
    # Extremely dim residuals have no reliable owner; leave them as ambient.
    budget = np.maximum(reference.astype(np.float32) - base, 0)
    budget *= coverage[:, :, None]
    budget[total < 1] = 0
    layers = [budget * weights[c, :, :, None] for c in range(8)]
    # Find the largest common rectangular crop: no moving black photo borders.
    heights = np.zeros(valid.shape[1], dtype=int)
    best = (0, (0, 0, valid.shape[1], valid.shape[0]))
    for y, row in enumerate(valid):
        heights = np.where(row, heights + 1, 0)
        stack = []
        for x in range(len(heights) + 1):
            height = heights[x] if x < len(heights) else 0
            start = x
            while stack and stack[-1][1] > height:
                left, h = stack.pop()
                area = int(h * (x - left))
                if area > best[0]:
                    best = (area, (left, y - h + 1, x, y + 1))
                start = left
            if not stack or stack[-1][1] < height:
                stack.append((start, height))
    x1, y1, x2, y2 = best[1]
    crop = lambda image: np.clip(image[y1:y2, x1:x2], 0, 255).astype(np.uint8)
    base = crop(base)
    layers = [crop(layer) for layer in layers]
    Image.fromarray(base).save(args.output / 'background.webp', quality=90)
    for channel, layer in enumerate(layers, 1):
        Image.fromarray(layer).save(args.output / f'channel-{channel}.webp', lossless=True)
    Image.fromarray(crop(reference)).save(args.output / 'reference.webp', quality=90)
    manifest = {'version': 1, 'width': base.shape[1], 'height': base.shape[0],
                'background': 'background.webp', 'channels': [f'channel-{c}.webp' for c in range(1, 9)]}
    (args.output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    composite = np.clip(base.astype(np.float32) + np.sum(layers, axis=0), 0, 255).astype(np.uint8)
    Image.fromarray(composite).save(args.output / 'composite.webp', quality=88)


if __name__ == '__main__':
    main()
