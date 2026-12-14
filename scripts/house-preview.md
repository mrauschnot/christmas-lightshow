The third Design playback option, **Preview the house**, plays audio locally and
composites eight calibrated photo layers. It uses the bulb preview's channel
states and timing offsets, including negative channel warm-up, seeking, lane
edits and live recording. No photo-preview action sends light-control requests;
switching away from an active House lights session still stops that session.

While paused, use the numbered buttons, All on or All off to inspect combinations.
Follow song, seeking, or starting playback returns to the song's pattern.
The output choice is remembered in this browser.

Photo calibration is an approximation of light and glow, not a physical light
simulation. The source photos have different exposures and viewpoints. The all-on
capture supplies consistent geometry and brightness, the off capture supplies the
background, and individual captures supply ownership evidence. The region file
disambiguates similar wrapped trees and shared light spill. A common crop removes
registration borders. Only processed, metadata-free WebP files ship to the browser.
Original photos are left untouched.

To rebuild after replacing photos:

```sh
python3 -m venv /tmp/lightshow-photo-tools
/tmp/lightshow-photo-tools/bin/pip install numpy pillow opencv-python-headless
/tmp/lightshow-photo-tools/bin/python scripts/build-house-preview.py /path/to/xmas-lights
```

Expected filenames: `no-channels.JPG`, `all-channels.JPG`, `channel-1.JPG` through
`channel-8.JPG`. Update `house-preview-regions.json` when the scene or framing
changes. Coordinates are normalized to the original all-on photo before cropping.
The generated assets go to `public/house-preview/`; runtime needs no Python or
image-processing libraries. `reference.webp` and `composite.webp` are calibration
comparison images; playback lazily loads only the background and eight layers.

Checks: `node --test tests/*.test.mjs`.
