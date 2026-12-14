// Browser-only audio decoding/measurement. Beat selection and arrangement live
// on the hosted server in worker.mjs, independent of the outlet laptop.
const RATE = 22050;
const FFT_SIZE = 2048;
const HOP = 256;
const SPECTRUM_STRIDE = 4;
const BIN_HZ = RATE / FFT_SIZE;

const PITCHED_CUES = {
  piano: { lowHz: 105, highHz: 1900, harmonics: .45, brightness: .15, stableFrames: 2 },
  celesta: { lowHz: 315, highHz: 2600, harmonics: .1, brightness: .8, stableFrames: 2 },
  violin: { lowHz: 190, highHz: 2000, harmonics: .95, brightness: 0, stableFrames: 3 },
  melody: { lowHz: 165, highHz: 2400, harmonics: .55, brightness: .1, stableFrames: 2 },
};

function nearbyMagnitude(magnitudes, bin) {
  const index = Math.round(bin);
  return Math.max(magnitudes[index - 1] ?? 0, magnitudes[index] ?? 0, magnitudes[index + 1] ?? 0);
}

function instrumentColor(name, center, harmonics, bright) {
  if (name === "celesta") return Math.min(1, 3 * bright / (center + harmonics));
  if (name === "violin") return Math.min(1, Math.max(0, (harmonics / center - .3) / .7));
  return Math.min(1, harmonics / (.45 * center)) / (1 + 3 * bright / center);
}

function estimateInstrumentEvidence(trackers) {
  return Object.fromEntries(trackers.filter(({ observation }) => observation).map(({ name, events, observation }) => {
    const { levels, colors } = observation;
    let support = 0, weight = 0, observed = 0;
    let loudest = 0;
    for (const value of events) loudest = Math.max(loudest, value);
    for (let i = 0; i + 16 < events.length; i += 1) {
      if (!events[i] || events[i] < .06 * loudest) continue;
      let again = false;
      for (let frame = i + 1; frame <= i + 16; frame += 1) again ||= events[frame] > 0;
      if (again) continue;
      const attack = Math.max(levels[i + 3], levels[i + 5], levels[i + 7]);
      if (!attack) continue;
      const tail = (levels[i + 12] + levels[i + 14] + levels[i + 16]) / 3;
      const held = tail / attack;
      const articulation = name === "violin"
        ? Math.min(1, Math.max(0, (held - .55) / .4))
        : Math.min(1, Math.max(0, (.92 - held) / .42));
      const strength = Math.sqrt(events[i] / loudest);
      support += colors[i + 5] * articulation * strength;
      weight += strength;
      observed += 1;
    }
    const score = observed >= 3 ? support / weight : 0;
    return [name, Math.round(1000 * score) / 1000];
  }));
}

function measurePitchedFrame(magnitudes, trackers, frame) {
  let strongest = 0;
  for (let bin = 8; bin <= 2600 / BIN_HZ; bin += 1) strongest = Math.max(strongest, magnitudes[bin]);
  for (const tracker of trackers) {
    tracker.score = 0;
    tracker.pitch = null;
    tracker.color = 0;
  }
  for (let bin = Math.ceil(105 / BIN_HZ); bin <= 2600 / BIN_HZ; bin += 1) {
    const center = magnitudes[bin], left = magnitudes[bin - 1], right = magnitudes[bin + 1];
    if (center < Math.max(1e-6, .022 * strongest) || center <= left || center < right) continue;
    const offset = .5 * (left - right) / (left - 2 * center + right);
    const fractionalBin = bin + offset;
    const frequency = fractionalBin * BIN_HZ;
    const pitch = 69 + 12 * Math.log2(frequency / 440);
    const harmonics = nearbyMagnitude(magnitudes, 2 * fractionalBin) + .5 * nearbyMagnitude(magnitudes, 3 * fractionalBin);
    const bright = nearbyMagnitude(magnitudes, 2.75 * fractionalBin) + .4 * nearbyMagnitude(magnitudes, 4.1 * fractionalBin);
    const subharmonic = Math.max(nearbyMagnitude(magnitudes, fractionalBin / 2), nearbyMagnitude(magnitudes, fractionalBin / 3));
    const fundamentalWeight = center / (center + 1.5 * subharmonic);
    for (const tracker of trackers) {
      const cue = tracker.cue;
      if (frequency < cue.lowHz || frequency > cue.highHz) continue;
      const score = (center + cue.harmonics * Math.min(harmonics, 2 * center) + cue.brightness * Math.min(bright, center)) * fundamentalWeight;
      if (score > tracker.score) {
        tracker.pitch = pitch;
        tracker.score = score;
        if (tracker.observation) tracker.color = instrumentColor(tracker.name, center, harmonics, bright);
      }
    }
  }

  for (const tracker of trackers) {
    if (tracker.pitch === null || tracker.score < .035 * strongest) {
      tracker.pending = null;
      if (++tracker.quietFrames >= 4) tracker.note = null;
      continue;
    }
    if (tracker.observation) {
      tracker.observation.levels[frame] = tracker.score;
      tracker.observation.colors[frame] = tracker.color;
    }
    tracker.quietFrames = 0;
    if (tracker.note === null || Math.abs(tracker.note - tracker.pitch) > .7) {
      if (!tracker.pending || Math.abs(tracker.pending.pitch - tracker.pitch) > .55) {
        tracker.pending = { pitch: tracker.pitch, frame, count: 1 };
      } else if (++tracker.pending.count >= tracker.cue.stableFrames) {
        tracker.note = tracker.pending.pitch;
        tracker.lastEvent = tracker.pending.frame;
        tracker.events[tracker.lastEvent] = tracker.score;
        tracker.level = tracker.score;
        tracker.pending = null;
      }
    } else {
      tracker.pending = null;
      // A repeated note can have the same pitch and a fresh, steep attack.
      if (frame - tracker.lastEvent >= 8 && tracker.score > 1.8 * tracker.level) {
        tracker.events[frame] = tracker.score;
        tracker.lastEvent = frame;
        tracker.level = tracker.score;
      }
      tracker.level += .18 * (tracker.score - tracker.level);
    }
  }
}

function createSpectrum(frames) {
  const edges = [...new Set(Array.from({ length: 65 }, (_, i) =>
    Math.round(43 * (10000 / 43) ** (i / 64) / BIN_HZ),
  ))];
  const bandByBin = new Int16Array(FFT_SIZE / 2 + 1).fill(-1);
  const power = new Float64Array(edges.length - 1);
  const samples = Array.from({ length: power.length }, (_, i) => {
    bandByBin.fill(i, edges[i], edges[i + 1]);
    return new Float32Array(Math.ceil(frames / SPECTRUM_STRIDE));
  });
  return { edges, bandByBin, power, samples };
}

function fitFrequencyBands(spectrum, count, compact) {
  const { edges, samples } = spectrum;
  const weights = samples.map((band) => {
    let level = 0, changes = 0, previous = 0;
    for (const power of band) {
      const amplitude = Math.sqrt(power);
      level += amplitude;
      changes += Math.abs(amplitude - previous);
      previous = amplitude;
    }
    return Math.sqrt(level * changes);
  });
  const floor = Math.max(1e-8, Math.max(...weights) * .02);
  const active = weights.map((weight, index) => ({ weight, index })).filter(({ weight }) => weight >= floor);
  if (!active.length) return [];
  const sortedWeights = active.map(({ weight }) => weight).sort((a, b) => a - b);
  const cap = 3 * sortedWeights[Math.floor(sortedWeights.length / 2)];
  for (const band of active) band.weight = Math.min(cap, band.weight);
  let remainingWeight = active.reduce((sum, band) => sum + band.weight, 0);
  let first = active[0].index, cursor = 0;
  const ranges = [];
  for (let remaining = Math.min(count, active.length); remaining > 0; remaining -= 1) {
    const target = remainingWeight / remaining;
    let weight = active[cursor].weight;
    while (cursor < active.length - remaining && (remaining === 1 || weight < target)) {
      cursor += 1;
      weight += active[cursor].weight;
    }
    const end = active[cursor].index + 1;
    const level = new Float64Array(samples[0].length);
    // Combine power across neighboring cells before measuring the band's envelope.
    for (let band = first; band < end; band += 1) {
      for (let i = 0; i < level.length; i += 1) level[i] += samples[band][i];
    }
    const hits = new Float64Array(level.length);
    for (let i = 0; i < level.length; i += 1) {
      level[i] = Math.sqrt(level[i]);
      if (i > 0) hits[i] = Math.max(0, level[i] - level[i - 1]);
    }
    ranges.push({
      lowHz: Math.round(edges[first] * BIN_HZ), highHz: Math.round(edges[end] * BIN_HZ),
      level: compact(level, 1e4), hits: compact(hits, 1e4),
    });
    first = end;
    cursor += 1;
    remainingWeight -= weight;
  }
  return ranges;
}

function fft(real, imag) {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [real[i], real[j]] = [real[j], real[i]];
  }
  for (let length = 2; length <= n; length *= 2) {
    const angle = -2 * Math.PI / length;
    const wr = Math.cos(angle), wi = Math.sin(angle);
    for (let start = 0; start < n; start += length) {
      let ur = 1, ui = 0;
      for (let j = 0; j < length / 2; j += 1) {
        const a = start + j, b = a + length / 2;
        const vr = real[b] * ur - imag[b] * ui;
        const vi = real[b] * ui + imag[b] * ur;
        real[b] = real[a] - vr; imag[b] = imag[a] - vi;
        real[a] += vr; imag[a] += vi;
        [ur, ui] = [ur * wr - ui * wi, ur * wi + ui * wr];
      }
    }
  }
}

export function analyzeAudio(decoded, {
  soundGroups = false, frequencyBandCount = 0, measureLead = false, pitchedSources = [], estimateInstruments = false,
} = {}) {
  if (!(decoded.duration > 0 && decoded.duration <= 1200)) {
    throw new Error("Song must be between 0 and 20 minutes.");
  }
  const input = new Float32Array(decoded.length);
  for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
    const data = decoded.getChannelData(channel);
    for (let i = 0; i < input.length; i += 1) input[i] += data[i] / decoded.numberOfChannels;
  }
  // Average source samples into analysis bins; no audio is sent to generation.
  const mono = new Float32Array(Math.ceil(input.length * RATE / decoded.sampleRate));
  const ratio = decoded.sampleRate / RATE;
  for (let i = 0; i < mono.length; i += 1) {
    const from = i * ratio, to = Math.min(input.length, (i + 1) * ratio);
    let sum = 0;
    for (let j = Math.floor(from); j < Math.ceil(to); j += 1) {
      sum += input[j] * (Math.min(to, j + 1) - Math.max(from, j));
    }
    mono[i] = sum / Math.max(to - from, 1e-9);
  }
  const frames = Math.floor(mono.length / HOP) + 1;
  const spectrum = frequencyBandCount ? createSpectrum(frames) : null;
  const trackers = pitchedSources.map((name) => ({
    name, cue: PITCHED_CUES[name], events: new Float64Array(frames),
    pitch: null, note: null, pending: null, quietFrames: 0, lastEvent: 0, level: 0, score: 0, color: 0,
    observation: estimateInstruments && name !== "melody" ? {
      levels: new Float32Array(frames), colors: new Float32Array(frames),
    } : null,
  }));
  const energy = new Float64Array(frames), bass = new Float64Array(frames);
  const treble = new Float64Array(frames), onset = new Float64Array(frames);
  const vocal = new Float64Array(frames);
  const bassBody = soundGroups ? new Float64Array(frames) : null;
  const midBody = soundGroups || measureLead ? new Float64Array(frames) : null;
  const snareHit = soundGroups ? new Float64Array(frames) : null;
  const pluckHit = soundGroups ? new Float64Array(frames) : null;
  const warmBody = soundGroups ? new Float64Array(frames) : null;
  const highBody = soundGroups ? new Float64Array(frames) : null;
  const real = new Float64Array(FFT_SIZE), imag = new Float64Array(FFT_SIZE);
  const previous = new Float64Array(FFT_SIZE / 2 + 1);
  const logCurrent = new Float64Array(previous.length);
  const logLag1 = new Float64Array(previous.length), logLag2 = new Float64Array(previous.length);
  const window = Float64Array.from({ length: FFT_SIZE }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / FFT_SIZE));
  for (let frame = 0; frame < frames; frame += 1) {
    const start = frame * HOP - FFT_SIZE / 2;
    for (let i = 0; i < FFT_SIZE; i += 1) real[i] = (mono[start + i] || 0) * window[i];
    imag.fill(0);
    fft(real, imag);
    spectrum?.power.fill(0);
    let power = 0, low = 0, high = 0, mid = 0, attack = 0;
    let lowEnergy = 0, midEnergy = 0, highEnergy = 0;
    let snareLow = 0, snareCrack = 0, pluck = 0, warm = 0, upper = 0;
    for (let bin = 0; bin < previous.length; bin += 1) {
      const magnitude = Math.hypot(real[bin], imag[bin]);
      const frequency = bin * RATE / FFT_SIZE;
      const flux = frame ? Math.max(0, magnitude - previous[bin]) : 0;
      if (spectrum && spectrum.bandByBin[bin] >= 0) spectrum.power[spectrum.bandByBin[bin]] += magnitude * magnitude;
      if (frequency >= 40 && frequency <= 250) { low += flux; lowEnergy += magnitude; }
      if (frequency >= 300 && frequency <= 2800) { mid += flux; midEnergy += magnitude; }
      if (frequency >= 2000 && frequency <= 10000) { high += flux; highEnergy += magnitude; }
      if (soundGroups) {
        if (frequency >= 150 && frequency < 300) snareLow += flux;
        if (frequency >= 1100 && frequency < 4500) snareCrack += flux;
        if (frequency >= 600 && frequency < 1800) pluck += flux;
        if (frequency >= 250 && frequency < 600) warm += magnitude;
        if (frequency >= 2400 && frequency < 4500) upper += magnitude;
      }
      logCurrent[bin] = Math.log1p(100 * magnitude);
      previous[bin] = magnitude;
      power += magnitude * magnitude * (bin === 0 || bin === FFT_SIZE / 2 ? 1 : 2);
    }
    if (trackers.length) measurePitchedFrame(previous, trackers, frame);
    if (spectrum) {
      const sample = Math.floor(frame / SPECTRUM_STRIDE);
      for (let band = 0; band < spectrum.samples.length; band += 1) {
        spectrum.samples[band][sample] = Math.max(spectrum.samples[band][sample], spectrum.power[band]);
      }
    }
    // Compare against the loudest neighbouring bin two frames back so vibrato
    // and slow pitch drift inside a held note do not read as new attacks.
    if (frame) {
      const reference = frame >= 2 ? logLag2 : logLag1;
      for (let bin = 0; bin < logCurrent.length; bin += 1) {
        let ceiling = 0;
        for (let k = Math.max(0, bin - 2); k <= Math.min(logCurrent.length - 1, bin + 2); k += 1) ceiling = Math.max(ceiling, reference[k]);
        attack += Math.max(0, logCurrent[bin] - ceiling);
      }
    }
    logLag2.set(logLag1); logLag1.set(logCurrent);
    energy[frame] = Math.sqrt(power) / FFT_SIZE;
    bass[frame] = low; treble[frame] = high;
    // Voice lives in the mid band. Weight it by how much of the frame's
    // loudness is actually mid, so kicks, snares and hats do not count as lyrics.
    const share = midEnergy / (lowEnergy + midEnergy + highEnergy + 1e-12);
    vocal[frame] = mid * share * share;
    if (midBody) midBody[frame] = midEnergy * share * share;
    if (soundGroups) {
      const total = lowEnergy + midEnergy + highEnergy + 1e-12;
      bassBody[frame] = lowEnergy * (lowEnergy / total);
      snareHit[frame] = Math.sqrt(snareLow * snareCrack);
      pluckHit[frame] = pluck * share;
      warmBody[frame] = warm * (warm / total);
      highBody[frame] = upper * (upper / total);
    }
    // Match onset_strength's centered-window compensation.
    if (frame + 4 < frames) onset[frame + 4] = attack / previous.length;
  }
  const compact = (values, precision = 1e6) => {
    let max = 1e-12;
    for (const value of values) max = Math.max(max, value);
    return Array.from(values, (value) => Math.round(value / max * precision) / precision);
  };
  const count = Math.max(32, Math.min(1800, input.length));
  const peaks = Array(count).fill(0);
  let maxPeak = .0001;
  for (let i = 0; i < input.length; i += 1) {
    const bin = Math.min(count - 1, Math.floor(i / input.length * count));
    const value = Math.abs(input[i]);
    peaks[bin] = Math.max(peaks[bin], value); maxPeak = Math.max(maxPeak, value);
  }
  return {
    version: 1, durationMs: Math.round(decoded.duration * 1000), hopMs: HOP / RATE * 1000,
    energy: compact(energy), bass: compact(bass), treble: compact(treble), vocal: compact(vocal), onset: compact(onset),
    ...(soundGroups ? {
      bassBody: compact(bassBody, 1e4), midBody: compact(midBody, 1e4),
      snareHit: compact(snareHit, 1e4), pluckHit: compact(pluckHit, 1e4),
      warmBody: compact(warmBody, 1e4), highBody: compact(highBody, 1e4),
    } : {}),
    ...(spectrum ? { frequencyBands: fitFrequencyBands(spectrum, frequencyBandCount, compact) } : {}),
    ...(measureLead ? { leadPresence: compact(midBody, 1e4) } : {}),
    ...Object.fromEntries(trackers.map(({ name, events }) => [`${name}Notes`, compact(events, 1e3)])),
    ...(estimateInstruments ? { instrumentEvidence: estimateInstrumentEvidence(trackers) } : {}),
    peaks: peaks.map((p) => Math.round(p / maxPeak * 1000) / 1000),
  };
}
