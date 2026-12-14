export const PERFORMANCE_KEYS = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI'];

export class PerformanceTake {
  constructor(durationMs, { mirror = true } = {}) {
    this.durationMs = durationMs;
    this.mirror = mirror;
    this.channelCount = mirror ? 4 : 8;
    this.maxPulses = mirror ? 4000 : 8000;
    this.channels = Array.from({ length: this.channelCount }, () => []);
    this.held = Array(this.channelCount).fill(null);
    this.sources = Array.from({ length: this.channelCount }, () => new Set());
    this.pulses = 0;
  }
  time(value) { return Math.max(0, Math.min(this.durationMs, Math.round(value))); }
  press(channel, timeMs, source = 'keyboard') {
    if (!Number.isInteger(channel) || channel < 0 || channel >= this.channelCount) return false;
    const wasHeld = this.sources[channel].size > 0;
    if (!wasHeld && this.pulses + this.held.filter(t => t !== null).length >= this.maxPulses) return false;
    this.sources[channel].add(source);
    if (wasHeld) return false;
    this.held[channel] = this.time(timeMs);
    return true;
  }
  release(channel, timeMs, source = 'keyboard') {
    if (!this.sources[channel]?.delete(source) || this.sources[channel].size) return false;
    const startMs = this.held[channel], endMs = this.time(timeMs);
    this.held[channel] = null;
    if (startMs !== null && endMs > startMs) {
      this.channels[channel].push({ startMs, durationMs: endMs - startMs });
      this.pulses += 1;
    }
    return true;
  }
  releaseAll(timeMs) {
    for (let i = 0; i < this.channelCount; i += 1) for (const source of [...this.sources[i]]) this.release(i, timeMs, source);
  }
  get active() { return this.held.map(time => time !== null); }
  get outputStates() {
    const active = this.active;
    return this.mirror ? [...active, ...[...active].reverse()] : active;
  }
  snapshot(timeMs, analysis) {
    const channels = this.channels.map((pulses, i) => {
      const copy = pulses.map(p => ({ ...p }));
      const end = this.time(timeMs);
      if (this.held[i] !== null && end > this.held[i]) copy.push({ startMs: this.held[i], durationMs: end - this.held[i] });
      return copy;
    });
    return { version: 1, channels: this.mirror ? [...channels, ...[...channels].reverse().map(pulses => pulses.map(p => ({ ...p })))] : channels,
      ...(analysis ? { analysis: { ...analysis, mirrorChannels: this.mirror } } : {}) };
  }
}

// Serialize house requests and coalesce to the latest held state. The recording
// itself never waits for the network. ACK-based dwell also protects live taps.
export class PerformanceMonitor {
  constructor(send, onError, { now = () => performance.now(), schedule = setTimeout, cancel = clearTimeout } = {}) {
    Object.assign(this, { send, onError, now, schedule, cancel });
    this.desired = Array(8).fill(false);
    this.applied = Array(8).fill(false);
    this.lastEdge = Array(8).fill(-Infinity);
    this.busy = false;
    this.closing = false;
    this.closed = false;
    this.timer = null;
    this.force = false;
    this.done = new Promise(resolve => { this.resolveDone = resolve; });
  }
  set(channels) {
    if (this.closing || this.closed) return;
    this.desired = [...channels];
    void this.flush();
  }
  refresh() { if (!this.closing && !this.closed) { this.force = true; void this.flush(); } }
  close() {
    this.closing = true;
    this.desired.fill(false);
    void this.flush();
    return this.done;
  }
  async flush() {
    if (this.busy || this.closed) return;
    if (this.timer !== null) { this.cancel(this.timer); this.timer = null; }
    const now = this.now();
    const target = this.applied.map((on, i) => now - this.lastEdge[i] >= 250 ? this.desired[i] : on);
    const changed = target.some((on, i) => on !== this.applied[i]);
    if (!changed && !this.force) {
      const remaining = this.applied.flatMap((on, i) => on !== this.desired[i] ? [Math.max(1, 250 - (now - this.lastEdge[i]))] : []);
      if (remaining.length) this.timer = this.schedule(() => { this.timer = null; void this.flush(); }, Math.min(...remaining));
      else if (this.closing) { this.closed = true; this.resolveDone(); }
      return;
    }
    this.force = false;
    this.busy = true;
    try {
      await this.send(target);
      const acknowledged = this.now();
      target.forEach((on, i) => { if (on !== this.applied[i]) this.lastEdge[i] = acknowledged; });
      this.applied = target;
    } catch (error) {
      this.closed = true;
      // The laptop's lease also releases held lights if the connection drops.
      try { await this.send(Array(8).fill(false)); } catch { /* lease expires */ }
      this.onError(error);
      this.resolveDone();
    } finally {
      this.busy = false;
      if (!this.closed) void this.flush();
    }
  }
}

// Replace only the performed interval, splitting old holds at either boundary.
// In particular, independently edited channels outside the interval stay intact.
export function replacePerformanceRange(original, take, fromMs, toMs) {
  if (toMs <= fromMs) return structuredClone(original);
  const channels = original.channels.map((pulses, index) => {
    const outside = pulses.flatMap(pulse => {
      const end = pulse.startMs + pulse.durationMs;
      if (end <= fromMs || pulse.startMs >= toMs) return [{ ...pulse }];
      const parts = [];
      if (pulse.startMs < fromMs) parts.push({ startMs: pulse.startMs, durationMs: fromMs - pulse.startMs });
      if (end > toMs) parts.push({ startMs: toMs, durationMs: end - toMs });
      return parts;
    });
    const recorded = (take.channels[index] || []).flatMap(pulse => {
      const startMs = Math.max(fromMs, pulse.startMs), end = Math.min(toMs, pulse.startMs + pulse.durationMs);
      return end > startMs ? [{ startMs, durationMs: end - startMs }] : [];
    });
    return [...outside, ...recorded].sort((a,b)=>a.startMs-b.startMs);
  });
  const mirrorChannels = channels.every((pulses, index) => {
    const paired = channels[7 - index];
    return pulses.length === paired.length && pulses.every((pulse, i) =>
      pulse.startMs === paired[i].startMs && pulse.durationMs === paired[i].durationMs);
  });
  return { ...original, channels,
    ...(original.analysis ? { analysis: { ...original.analysis, mirrorChannels } } : {}) };

}
