// Photo layers are prepared once by scripts/build-house-preview.py.
// Compositing stays on this computer; the player supplies the same eight states
// it uses for its bulb preview, including timing offsets and recorded takes.
export class HousePreview {
  constructor(root) {
    this.root = root;
    this.canvas = root.querySelector('canvas');
    this.status = root.querySelector('[data-house-status]');
    this.follow = root.querySelector('[data-house-follow]');
    this.buttons = [...root.querySelectorAll('[data-house-channel]')];
    this.channels = Array(8).fill(false);
    this.inspection = null;
    this.key = '';
    this.follow.addEventListener('click', () => { this.followSong(); this.draw(); });
    this.buttons.forEach((button, index) => button.addEventListener('click', () => {
      if (this.playing) return;
      this.inspection ||= [...this.channels];
      this.inspection[index] = !this.inspection[index];
      this.draw();
    }));
    root.querySelector('[data-house-all]').addEventListener('click', () => {
      if (this.playing) return;
      this.inspection = Array(8).fill(true);
      this.draw();
    });
    root.querySelector('[data-house-off]').addEventListener('click', () => {
      if (this.playing) return;
      this.inspection = Array(8).fill(false);
      this.draw();
    });
    root.querySelector('[data-house-retry]').addEventListener('click', () => this.load());
    this.load();
  }

  async load() {
    if (this.loading) return;
    this.loading = true;
    this.ready = false;
    this.status.textContent = 'Loading your house photos…';
    const retry = this.root.querySelector('[data-house-retry]');
    retry.hidden = true;
    try {
      const response = await fetch('/house-preview/manifest.json');
      if (!response.ok) throw new Error('Missing photo calibration');
      const manifest = await response.json();
      if (manifest.channels?.length !== 8) throw new Error('Expected eight channel photos');
      const loadImage = (file) => new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = `/house-preview/${file}`;
      });
      this.images = await Promise.all([manifest.background, ...manifest.channels].map(loadImage));
      this.canvas.width = manifest.width;
      this.canvas.height = manifest.height;
      this.ready = true;
      this.key = '';
      this.draw();
    } catch {
      this.status.textContent = 'House photos could not load. Retry, or use Test in browser.';
      retry.hidden = false;
    } finally {
      this.loading = false;
    }
  }

  followSong() {
    this.inspection = null;
    this.key = '';
  }

  update(channels, playing) {
    if (playing && this.inspection) this.followSong();
    this.channels = channels;
    this.playing = playing;
    this.draw();
  }

  draw() {
    if (!this.ready) return;
    const channels = this.inspection || this.channels;
    const key = `${channels.map(Number).join('')}:${Boolean(this.inspection)}:${this.playing}`;
    if (key === this.key) return;
    this.key = key;
    const ctx = this.canvas.getContext('2d');
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(this.images[0], 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    channels.forEach((on, index) => { if (on) ctx.drawImage(this.images[index + 1], 0, 0); });
    ctx.globalCompositeOperation = 'source-over';
    this.buttons.forEach((button, index) => {
      button.setAttribute('aria-pressed', String(channels[index]));
      button.disabled = Boolean(this.playing);
    });
    this.root.querySelector('[data-house-all]').disabled = Boolean(this.playing);
    this.root.querySelector('[data-house-off]').disabled = Boolean(this.playing);
    this.follow.hidden = !this.inspection;
    this.status.textContent = this.inspection ? 'Inspecting channels · Play resumes the song pattern.'
      : this.playing ? 'Following the song · Audio and lights play on this computer.'
      : 'Following the song · Play, seek, or inspect individual channels below.';
    const on = channels.flatMap((value, index) => value ? [index + 1] : []);
    this.canvas.setAttribute('aria-label', on.length ? `House preview. Channels ${on.join(', ')} on.` : 'House preview. All channels off.');
  }
}
