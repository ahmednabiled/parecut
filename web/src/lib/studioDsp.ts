export interface RealtimeStudioParams {
  enabled: boolean;
  gain_db: number;
  highpass_hz: number;
  body_db: number;
  mud_db: number;
  presence_db: number;
  deesser: number;
  compressor_threshold_db: number;
  compressor_ratio: number;
  compressor_attack_ms: number;
  compressor_release_ms: number;
  limiter_db: number;
}

export interface StudioDspChain {
  input: AudioNode;
  output: AudioNode;
  update(params: RealtimeStudioParams): void;
  disconnect(): void;
}

const SMOOTH_TIME_CONSTANT = 0.015;
const BYPASS_HIGHPASS_HZ = 10;
const BODY_FREQ_HZ = 120;
const MUD_FREQ_HZ = 320;
const PRESENCE_FREQ_HZ = 3500;
const DEESSER_FREQ_HZ = 6500;
const LIMITER_RATIO = 20;
const LIMITER_ATTACK_S = 0.001;
const LIMITER_RELEASE_S = 0.05;
const LIMITER_KNEE_DB = 0;

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function maxFilterFrequency(ctx: BaseAudioContext): number {
  const sampleRate =
    typeof ctx.sampleRate === "number" && Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0
      ? ctx.sampleRate
      : 48000;
  return sampleRate * 0.45;
}

function setParam(
  param: AudioParam,
  value: number,
  currentTime: number,
  smooth: boolean,
): void {
  const normalized = value === 0 ? 0 : value;
  if (smooth) {
    param.setTargetAtTime(normalized, currentTime, SMOOTH_TIME_CONSTANT);
    return;
  }
  param.value = normalized;
  if (typeof param.setValueAtTime === "function") {
    param.setValueAtTime(normalized, currentTime);
  }
}

function safeDisconnect(node: AudioNode): void {
  try {
    node.disconnect();
  } catch {
    // Node may already be disconnected.
  }
}

function applyParams(
  nodes: {
    gainNode: GainNode;
    highpass: BiquadFilterNode;
    bodyEq: BiquadFilterNode;
    mudEq: BiquadFilterNode;
    presenceEq: BiquadFilterNode;
    deesser: BiquadFilterNode;
    compressor: DynamicsCompressorNode;
    limiter: DynamicsCompressorNode;
  },
  ctx: BaseAudioContext,
  params: RealtimeStudioParams,
  smooth: boolean,
): void {
  const now = ctx.currentTime;
  const maxFreq = maxFilterFrequency(ctx);

  if (!params.enabled) {
    setParam(nodes.gainNode.gain, 1.0, now, smooth);
    setParam(nodes.highpass.frequency, Math.min(BYPASS_HIGHPASS_HZ, maxFreq), now, smooth);
    setParam(nodes.bodyEq.gain, 0, now, smooth);
    setParam(nodes.mudEq.gain, 0, now, smooth);
    setParam(nodes.presenceEq.gain, 0, now, smooth);
    setParam(nodes.deesser.gain, 0, now, smooth);
    setParam(nodes.compressor.threshold, 0, now, smooth);
    setParam(nodes.compressor.ratio, 1, now, smooth);
    setParam(nodes.limiter.threshold, 0, now, smooth);
    return;
  }

  const gainDb = clamp(params.gain_db, -24, 24, 0);
  const highpassHz = clamp(params.highpass_hz, 10, maxFreq, BYPASS_HIGHPASS_HZ);
  const bodyDb = clamp(params.body_db, -24, 24, 0);
  const mudDb = clamp(params.mud_db, -24, 24, 0);
  const presenceDb = clamp(params.presence_db, -24, 24, 0);
  const deesserAmount = clamp(params.deesser, 0, 1, 0);
  const compThreshold = clamp(params.compressor_threshold_db, -100, 0, 0);
  const compRatio = clamp(params.compressor_ratio, 1, 20, 1);
  const compAttackS = clamp(params.compressor_attack_ms / 1000, 0, 1, 0.003);
  const compReleaseS = clamp(params.compressor_release_ms / 1000, 0, 1, 0.25);
  const limiterDb = clamp(params.limiter_db, -100, 0, 0);

  setParam(nodes.gainNode.gain, dbToGain(gainDb), now, smooth);
  setParam(nodes.highpass.frequency, highpassHz, now, smooth);
  setParam(nodes.bodyEq.gain, bodyDb, now, smooth);
  setParam(nodes.mudEq.gain, mudDb, now, smooth);
  setParam(nodes.presenceEq.gain, presenceDb, now, smooth);
  setParam(nodes.deesser.gain, -deesserAmount * 10, now, smooth);
  setParam(nodes.compressor.threshold, compThreshold, now, smooth);
  setParam(nodes.compressor.ratio, compRatio, now, smooth);
  setParam(nodes.compressor.attack, compAttackS, now, smooth);
  setParam(nodes.compressor.release, compReleaseS, now, smooth);
  setParam(nodes.limiter.threshold, limiterDb, now, smooth);
}

export function createStudioDspChain(
  ctx: BaseAudioContext,
  params: RealtimeStudioParams,
): StudioDspChain {
  const maxFreq = maxFilterFrequency(ctx);

  const gainNode = ctx.createGain();

  const highpass = ctx.createBiquadFilter();
  highpass.type = "highpass";
  highpass.Q.value = Math.SQRT1_2;

  const bodyEq = ctx.createBiquadFilter();
  bodyEq.type = "peaking";
  bodyEq.frequency.value = Math.min(BODY_FREQ_HZ, maxFreq);
  bodyEq.Q.value = 1;

  const mudEq = ctx.createBiquadFilter();
  mudEq.type = "peaking";
  mudEq.frequency.value = Math.min(MUD_FREQ_HZ, maxFreq);
  mudEq.Q.value = 1;

  const presenceEq = ctx.createBiquadFilter();
  presenceEq.type = "peaking";
  presenceEq.frequency.value = Math.min(PRESENCE_FREQ_HZ, maxFreq);
  presenceEq.Q.value = 1;

  const deesser = ctx.createBiquadFilter();
  deesser.type = "peaking";
  deesser.frequency.value = Math.min(DEESSER_FREQ_HZ, maxFreq);
  deesser.Q.value = 2;

  const compressor = ctx.createDynamicsCompressor();

  const limiter = ctx.createDynamicsCompressor();
  limiter.ratio.value = LIMITER_RATIO;
  limiter.attack.value = LIMITER_ATTACK_S;
  limiter.release.value = LIMITER_RELEASE_S;
  limiter.knee.value = LIMITER_KNEE_DB;

  const nodes = {
    gainNode,
    highpass,
    bodyEq,
    mudEq,
    presenceEq,
    deesser,
    compressor,
    limiter,
  };

  gainNode.connect(highpass);
  highpass.connect(bodyEq);
  bodyEq.connect(mudEq);
  mudEq.connect(presenceEq);
  presenceEq.connect(deesser);
  deesser.connect(compressor);
  compressor.connect(limiter);

  applyParams(nodes, ctx, params, false);

  return {
    input: gainNode,
    output: limiter,
    update(nextParams: RealtimeStudioParams) {
      applyParams(nodes, ctx, nextParams, true);
    },
    disconnect() {
      safeDisconnect(gainNode);
      safeDisconnect(highpass);
      safeDisconnect(bodyEq);
      safeDisconnect(mudEq);
      safeDisconnect(presenceEq);
      safeDisconnect(deesser);
      safeDisconnect(compressor);
      safeDisconnect(limiter);
    },
  };
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

const IS_LITTLE_ENDIAN =
  new Uint16Array(new Uint8Array([1, 0]).buffer)[0] === 1;

export function encodeWav(buffer: AudioBuffer): Blob {
  const numChannels = Math.max(1, buffer.numberOfChannels);
  const sampleRate = Math.max(1, Math.round(buffer.sampleRate));
  const numFrames = Math.max(0, buffer.length);
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numFrames * blockAlign;

  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bytesPerSample * 8, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    channels.push(buffer.getChannelData(channel));
  }

  // Fast Int16Array path on little-endian hosts avoids per-sample DataView overhead.
  if (IS_LITTLE_ENDIAN && channels.length === numChannels) {
    const pcmOut = new Int16Array(arrayBuffer, 44, numFrames * numChannels);
    let outIdx = 0;
    if (numChannels === 1) {
      const ch0 = channels[0];
      for (let frame = 0; frame < numFrames; frame += 1) {
        const raw = ch0[frame];
        const sample = raw === raw ? (raw < -1 ? -1 : raw > 1 ? 1 : raw) : 0;
        pcmOut[frame] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      }
    } else if (numChannels === 2) {
      const ch0 = channels[0];
      const ch1 = channels[1];
      for (let frame = 0; frame < numFrames; frame += 1) {
        const r0 = ch0[frame];
        const s0 = r0 === r0 ? (r0 < -1 ? -1 : r0 > 1 ? 1 : r0) : 0;
        pcmOut[outIdx++] = s0 < 0 ? Math.round(s0 * 0x8000) : Math.round(s0 * 0x7fff);
        const r1 = ch1[frame];
        const s1 = r1 === r1 ? (r1 < -1 ? -1 : r1 > 1 ? 1 : r1) : 0;
        pcmOut[outIdx++] = s1 < 0 ? Math.round(s1 * 0x8000) : Math.round(s1 * 0x7fff);
      }
    } else {
      for (let frame = 0; frame < numFrames; frame += 1) {
        for (let channel = 0; channel < numChannels; channel += 1) {
          const raw = channels[channel][frame] ?? 0;
          const sample = raw === raw ? (raw < -1 ? -1 : raw > 1 ? 1 : raw) : 0;
          pcmOut[outIdx++] =
            sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
        }
      }
    }
    return new Blob([arrayBuffer], { type: "audio/wav" });
  }

  let offset = 44;
  for (let frame = 0; frame < numFrames; frame += 1) {
    for (let channel = 0; channel < channels.length; channel += 1) {
      const raw = channels[channel][frame] ?? 0;
      const sample = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
      const pcm = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
      view.setInt16(offset, Math.max(-0x8000, Math.min(0x7fff, pcm)), true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: "audio/wav" });
}

type AudioContextCtor = typeof AudioContext;
type OfflineAudioContextCtor = typeof OfflineAudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
  const win = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function getOfflineAudioContextCtor(): OfflineAudioContextCtor | null {
  const win = window as unknown as {
    OfflineAudioContext?: OfflineAudioContextCtor;
    webkitOfflineAudioContext?: OfflineAudioContextCtor;
  };
  return win.OfflineAudioContext ?? win.webkitOfflineAudioContext ?? null;
}

export async function renderStudioWav(
  audioUrl: string,
  params: RealtimeStudioParams,
): Promise<Blob> {
  return renderMixWav([{ src: audioUrl, params }]);
}

export interface MixTrackInput {
  src: string;
  params: RealtimeStudioParams;
}

async function fetchAndDecodeAudio(
  audioUrl: string,
  decodeCtx: BaseAudioContext,
): Promise<AudioBuffer> {
  const response = await fetch(audioUrl, { credentials: "same-origin" });
  if (!response.ok) {
    throw new Error(`Failed to fetch audio (${response.status})`);
  }
  const encodedBytes = await response.arrayBuffer();
  return decodeCtx.decodeAudioData(encodedBytes);
}

export async function renderMixWav(tracks: MixTrackInput[]): Promise<Blob> {
  if (tracks.length === 0) {
    throw new Error("No audio tracks selected to export.");
  }

  const OfflineCtor = getOfflineAudioContextCtor();
  if (!OfflineCtor) {
    throw new Error("Web Audio OfflineAudioContext is not supported in this browser.");
  }

  const AudioCtor = getAudioContextCtor();
  const decodeCtx = AudioCtor ? new AudioCtor() : new OfflineCtor(1, 1, 44100);
  let decodedTracks: Array<{ params: RealtimeStudioParams; buffer: AudioBuffer }>;
  try {
    decodedTracks = await Promise.all(
      tracks.map(async (track) => ({
        params: track.params,
        buffer: await fetchAndDecodeAudio(track.src, decodeCtx),
      })),
    );
  } finally {
    if ("close" in decodeCtx && decodeCtx.state !== "closed") {
      await decodeCtx.close().catch(() => undefined);
    }
  }

  const nonEmpty = decodedTracks.filter(
    ({ buffer }) => buffer.length > 0 && buffer.numberOfChannels > 0,
  );
  if (nonEmpty.length === 0) {
    return encodeWav(decodedTracks[0].buffer);
  }

  const sampleRate = Math.max(...nonEmpty.map(({ buffer }) => buffer.sampleRate));
  const numChannels = Math.max(
    ...nonEmpty.map(({ buffer }) => buffer.numberOfChannels),
  );
  const maxDuration = Math.max(
    ...nonEmpty.map(({ buffer }) => buffer.length / buffer.sampleRate),
  );
  const totalFrames = Math.max(1, Math.ceil(maxDuration * sampleRate));

  const offlineCtx = new OfflineCtor(numChannels, totalFrames, sampleRate);
  const sources: AudioBufferSourceNode[] = [];
  const chains: StudioDspChain[] = [];
  let masterLimiter: DynamicsCompressorNode | null = null;
  let destination: AudioNode = offlineCtx.destination;

  if (nonEmpty.length > 1) {
    // Protect against digital clipping when summing multiple unmuted tracks.
    masterLimiter = offlineCtx.createDynamicsCompressor();
    masterLimiter.threshold.value = -0.5;
    masterLimiter.ratio.value = LIMITER_RATIO;
    masterLimiter.attack.value = LIMITER_ATTACK_S;
    masterLimiter.release.value = LIMITER_RELEASE_S;
    masterLimiter.knee.value = LIMITER_KNEE_DB;
    masterLimiter.connect(offlineCtx.destination);
    destination = masterLimiter;
  }

  try {
    for (const { buffer, params } of nonEmpty) {
      const source = offlineCtx.createBufferSource();
      source.buffer = buffer;
      const chain = createStudioDspChain(offlineCtx, params);
      source.connect(chain.input);
      chain.output.connect(destination);
      source.start(0);
      sources.push(source);
      chains.push(chain);
    }
    const rendered = await offlineCtx.startRendering();
    return encodeWav(rendered);
  } finally {
    for (const chain of chains) chain.disconnect();
    for (const source of sources) safeDisconnect(source);
    if (masterLimiter) safeDisconnect(masterLimiter);
  }
}
