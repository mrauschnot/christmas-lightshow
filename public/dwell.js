// Extend short flashes and fill short gaps. ON edges stay where they were designed.
export function applyDwell(pulses, dwellMs = 0, durationMs = Infinity) {
  const dwell = Math.max(0, Math.round(Number(dwellMs)) || 0);
  const source = Array.isArray(pulses) ? pulses : [];
  if (dwell < 1) return source.map((pulse) => ({ startMs: pulse.startMs, durationMs: pulse.durationMs }));
  const limit = Number.isFinite(durationMs) ? durationMs : Infinity;
  const merged = [];
  for (const pulse of [...source].sort((a, b) => a.startMs - b.startMs)) {
    const startMs = pulse.startMs;
    const endMs = Math.min(limit, startMs + Math.max(pulse.durationMs, dwell));
    if (endMs <= startMs) continue;
    const previous = merged.at(-1);
    if (previous && startMs < previous.startMs + previous.durationMs + dwell) {
      previous.durationMs = Math.max(previous.startMs + previous.durationMs, endMs) - previous.startMs;
    } else {
      merged.push({ startMs, durationMs: endMs - startMs });
    }
  }
  return merged;
}
