import { describe, expect, it, vi } from "vitest";
import {
  createStudioDspChain,
  dbToGain,
  encodeWav,
  renderMixWav,
  type RealtimeStudioParams,
} from "./studioDsp";

const ACTIVE_PARAMS: RealtimeStudioParams = {
  enabled: true,
  gain_db: 6,
  highpass_hz: 80,
  body_db: 2,
  mud_db: -3,
  presence_db: 1.5,
  deesser: 0.4,
  compressor_threshold_db: -18,
  compressor_ratio: 3,
  compressor_attack_ms: 15,
  compressor_release_ms: 150,
  limiter_db: -1,
};

interface MockAudioParam {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
}

function createMockParam(initial = 0): MockAudioParam {
  const param: MockAudioParam = {
    value: initial,
    setValueAtTime: vi.fn((value: number) => {
      param.value = value;
    }),
    setTargetAtTime: vi.fn((value: number) => {
      param.value = value;
    }),
  };
  return param;
}

function createMockAudioContext(currentTime = 1.25, sampleRate = 48000) {
  const gainNodes: Array<{
    kind: "gain";
    gain: MockAudioParam;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  const filters: Array<{
    kind: "biquad";
    type: BiquadFilterType;
    frequency: MockAudioParam;
    Q: MockAudioParam;
    gain: MockAudioParam;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  const compressors: Array<{
    kind: "compressor";
    threshold: MockAudioParam;
    ratio: MockAudioParam;
    attack: MockAudioParam;
    release: MockAudioParam;
    knee: MockAudioParam;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];

  const ctx = {
    currentTime,
    sampleRate,
    createGain: vi.fn(() => {
      const node = {
        kind: "gain" as const,
        gain: createMockParam(1),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gainNodes.push(node);
      return node;
    }),
    createBiquadFilter: vi.fn(() => {
      const node = {
        kind: "biquad" as const,
        type: "lowpass" as BiquadFilterType,
        frequency: createMockParam(350),
        Q: createMockParam(1),
        gain: createMockParam(0),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      filters.push(node);
      return node;
    }),
    createDynamicsCompressor: vi.fn(() => {
      const node = {
        kind: "compressor" as const,
        threshold: createMockParam(-24),
        ratio: createMockParam(12),
        attack: createMockParam(0.003),
        release: createMockParam(0.25),
        knee: createMockParam(30),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      compressors.push(node);
      return node;
    }),
  };

  return {
    ctx: ctx as unknown as BaseAudioContext,
    rawCtx: ctx,
    gainNodes,
    filters,
    compressors,
  };
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

describe("dbToGain", () => {
  it("converts decibels to linear gain accurately", () => {
    expect(dbToGain(0)).toBeCloseTo(1, 6);
    expect(dbToGain(20)).toBeCloseTo(10, 6);
    expect(dbToGain(-20)).toBeCloseTo(0.1, 6);
    expect(dbToGain(6)).toBeCloseTo(1.995262, 5);
    expect(dbToGain(-6)).toBeCloseTo(0.501187, 5);
  });
});

describe("createStudioDspChain", () => {
  it("wires the full DSP signal path and applies active parameters", () => {
    const mock = createMockAudioContext(0.5, 48000);
    const chain = createStudioDspChain(mock.ctx, ACTIVE_PARAMS);

    const [gainNode] = mock.gainNodes;
    const [highpass, bodyEq, mudEq, presenceEq, deesser] = mock.filters;
    const [compressor, limiter] = mock.compressors;

    expect(chain.input).toBe(gainNode);
    expect(chain.output).toBe(limiter);

    expect(gainNode.connect).toHaveBeenCalledWith(highpass);
    expect(highpass.connect).toHaveBeenCalledWith(bodyEq);
    expect(bodyEq.connect).toHaveBeenCalledWith(mudEq);
    expect(mudEq.connect).toHaveBeenCalledWith(presenceEq);
    expect(presenceEq.connect).toHaveBeenCalledWith(deesser);
    expect(deesser.connect).toHaveBeenCalledWith(compressor);
    expect(compressor.connect).toHaveBeenCalledWith(limiter);

    expect(highpass.type).toBe("highpass");
    expect(highpass.frequency.value).toBe(80);

    expect(bodyEq.type).toBe("peaking");
    expect(bodyEq.frequency.value).toBe(120);
    expect(bodyEq.Q.value).toBe(1);
    expect(bodyEq.gain.value).toBe(2);

    expect(mudEq.type).toBe("peaking");
    expect(mudEq.frequency.value).toBe(320);
    expect(mudEq.Q.value).toBe(1);
    expect(mudEq.gain.value).toBe(-3);

    expect(presenceEq.type).toBe("peaking");
    expect(presenceEq.frequency.value).toBe(3500);
    expect(presenceEq.Q.value).toBe(1);
    expect(presenceEq.gain.value).toBe(1.5);

    expect(deesser.type).toBe("peaking");
    expect(deesser.frequency.value).toBe(6500);
    expect(deesser.Q.value).toBe(2);
    expect(deesser.gain.value).toBeCloseTo(-4, 6);

    expect(gainNode.gain.value).toBeCloseTo(dbToGain(6), 6);

    expect(compressor.threshold.value).toBe(-18);
    expect(compressor.ratio.value).toBe(3);
    expect(compressor.attack.value).toBeCloseTo(0.015, 6);
    expect(compressor.release.value).toBeCloseTo(0.15, 6);

    expect(limiter.ratio.value).toBe(20);
    expect(limiter.attack.value).toBeCloseTo(0.001, 6);
    expect(limiter.release.value).toBeCloseTo(0.05, 6);
    expect(limiter.knee.value).toBe(0);
    expect(limiter.threshold.value).toBe(-1);
  });

  it("smoothly bypasses all stages via setTargetAtTime when disabled", () => {
    const mock = createMockAudioContext(2.0, 48000);
    const chain = createStudioDspChain(mock.ctx, ACTIVE_PARAMS);

    const [gainNode] = mock.gainNodes;
    const [highpass, bodyEq, mudEq, presenceEq, deesser] = mock.filters;
    const [compressor, limiter] = mock.compressors;

    chain.update({ ...ACTIVE_PARAMS, enabled: false });

    expect(gainNode.gain.setTargetAtTime).toHaveBeenCalledWith(1.0, 2.0, 0.015);
    expect(highpass.frequency.setTargetAtTime).toHaveBeenCalledWith(10, 2.0, 0.015);
    expect(bodyEq.gain.setTargetAtTime).toHaveBeenCalledWith(0, 2.0, 0.015);
    expect(mudEq.gain.setTargetAtTime).toHaveBeenCalledWith(0, 2.0, 0.015);
    expect(presenceEq.gain.setTargetAtTime).toHaveBeenCalledWith(0, 2.0, 0.015);
    expect(deesser.gain.setTargetAtTime).toHaveBeenCalledWith(0, 2.0, 0.015);
    expect(compressor.threshold.setTargetAtTime).toHaveBeenCalledWith(0, 2.0, 0.015);
    expect(compressor.ratio.setTargetAtTime).toHaveBeenCalledWith(1, 2.0, 0.015);
    expect(limiter.threshold.setTargetAtTime).toHaveBeenCalledWith(0, 2.0, 0.015);
  });

  it("updates live parameters smoothly and clamps compressor bounds", () => {
    const mock = createMockAudioContext(3.5, 48000);
    const chain = createStudioDspChain(mock.ctx, { ...ACTIVE_PARAMS, enabled: false });

    const [gainNode] = mock.gainNodes;
    const [, , , , deesser] = mock.filters;
    const [compressor, limiter] = mock.compressors;

    chain.update({
      ...ACTIVE_PARAMS,
      enabled: true,
      gain_db: -6,
      deesser: 0.75,
      compressor_threshold_db: -140,
      compressor_ratio: 40,
      compressor_attack_ms: 2500,
      compressor_release_ms: 2000,
      limiter_db: 5,
    });

    expect(gainNode.gain.setTargetAtTime).toHaveBeenCalledWith(
      expect.closeTo(dbToGain(-6), 6),
      3.5,
      0.015,
    );
    expect(deesser.gain.setTargetAtTime).toHaveBeenCalledWith(-7.5, 3.5, 0.015);
    expect(compressor.threshold.setTargetAtTime).toHaveBeenCalledWith(-100, 3.5, 0.015);
    expect(compressor.ratio.setTargetAtTime).toHaveBeenCalledWith(20, 3.5, 0.015);
    expect(compressor.attack.setTargetAtTime).toHaveBeenCalledWith(1, 3.5, 0.015);
    expect(compressor.release.setTargetAtTime).toHaveBeenCalledWith(1, 3.5, 0.015);
    expect(limiter.threshold.setTargetAtTime).toHaveBeenCalledWith(0, 3.5, 0.015);
  });

  it("normalizes zero de-esser gain without negative zero and disconnects all nodes", () => {
    const mock = createMockAudioContext(0, 48000);
    const chain = createStudioDspChain(mock.ctx, { ...ACTIVE_PARAMS, deesser: 0 });
    const [, , , , deesser] = mock.filters;

    expect(Object.is(deesser.gain.value, 0)).toBe(true);

    chain.disconnect();
    for (const node of [...mock.gainNodes, ...mock.filters, ...mock.compressors]) {
      expect(node.disconnect).toHaveBeenCalledTimes(1);
    }
  });
});

describe("encodeWav", () => {
  it("writes a valid 16-bit PCM RIFF/WAVE header and interleaved samples", async () => {
    const left = new Float32Array([-1.2, -0.5, 0, 0.5, 1.2]);
    const right = new Float32Array([1.0, 0.25, -0.25, -1.0, Number.NaN]);
    const buffer = {
      numberOfChannels: 2,
      sampleRate: 44100,
      length: left.length,
      getChannelData: (ch: number) => (ch === 0 ? left : right),
    } as unknown as AudioBuffer;

    const blob = encodeWav(buffer);
    expect(blob.type).toBe("audio/wav");

    const bytes = await blob.arrayBuffer();
    const view = new DataView(bytes);
    const expectedDataSize = left.length * 2 * 2;
    expect(bytes.byteLength).toBe(44 + expectedDataSize);

    expect(readAscii(view, 0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(36 + expectedDataSize);
    expect(readAscii(view, 8, 4)).toBe("WAVE");
    expect(readAscii(view, 12, 4)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(28, true)).toBe(44100 * 4);
    expect(view.getUint16(32, true)).toBe(4);
    expect(view.getUint16(34, true)).toBe(16);
    expect(readAscii(view, 36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(expectedDataSize);

    const samples = Array.from({ length: left.length * 2 }, (_, idx) =>
      view.getInt16(44 + idx * 2, true),
    );
    expect(samples).toEqual([
      -32768, 32767,
      -16384, 8192,
      0, -8192,
      16384, -32768,
      32767, 0,
    ]);
  });
});

describe("renderMixWav", () => {
  it("routes each track through its own Studio DSP chain into a master safety limiter", async () => {
    const createdOffline: Array<ReturnType<typeof createMockAudioContext> & {
      sources: Array<{ buffer: unknown; connect: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }>;
      destination: { kind: "destination" };
    }> = [];

    const makeBuffer = (length: number, sr: number) =>
      ({
        numberOfChannels: 1,
        sampleRate: sr,
        length,
        getChannelData: () => new Float32Array(length),
      }) as unknown as AudioBuffer;

    const originalFetch = globalThis.fetch;
    const win = window as unknown as {
      AudioContext?: unknown;
      OfflineAudioContext?: unknown;
    };
    const originalAudio = win.AudioContext;
    const originalOffline = win.OfflineAudioContext;

    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(8),
    })) as unknown as typeof fetch;

    win.AudioContext = class FakeAudioContext {
      state = "running";
      decodeAudioData = vi.fn(async () => makeBuffer(4, 48000));
      close = vi.fn(async () => undefined);
    };

    win.OfflineAudioContext = class FakeOfflineAudioContext {
      destination = { kind: "destination" as const };
      sources: Array<{ buffer: unknown; connect: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
      private mock: ReturnType<typeof createMockAudioContext>;
      currentTime: number;
      sampleRate: number;

      constructor(_ch: number, _len: number, sr: number) {
        this.mock = createMockAudioContext(0, sr);
        this.currentTime = 0;
        this.sampleRate = sr;
        createdOffline.push(
          Object.assign(this.mock, {
            sources: this.sources,
            destination: this.destination,
          }),
        );
      }

      createGain() {
        return this.mock.rawCtx.createGain();
      }
      createBiquadFilter() {
        return this.mock.rawCtx.createBiquadFilter();
      }
      createDynamicsCompressor() {
        return this.mock.rawCtx.createDynamicsCompressor();
      }
      createBufferSource() {
        const src = {
          buffer: null as unknown,
          connect: vi.fn(),
          start: vi.fn(),
          disconnect: vi.fn(),
        };
        this.sources.push(src);
        return src;
      }
      async startRendering() {
        return makeBuffer(4, this.sampleRate);
      }
    };

    try {
      const blob = await renderMixWav([
        {
          src: "/track-a.wav",
          params: { ...ACTIVE_PARAMS, enabled: true, gain_db: -6 },
          volumeDb: -3,
        },
        {
          src: "/track-b.wav",
          params: { ...ACTIVE_PARAMS, enabled: true, gain_db: 3 },
          volumeDb: 0,
        },
      ]);
      expect(blob.type).toBe("audio/wav");
      expect(createdOffline).toHaveLength(1);
      const offline = createdOffline[0];
      expect(offline.sources).toHaveLength(2);
      // Track A has its Studio gain node (-6 dB) plus its mixer fader (-3 dB); Track B has Studio gain (+3 dB).
      expect(offline.gainNodes).toHaveLength(3);
      expect(offline.gainNodes[0].gain.value).toBeCloseTo(dbToGain(-6), 5);
      expect(offline.gainNodes[1].gain.value).toBeCloseTo(dbToGain(-3), 5);
      expect(offline.gainNodes[2].gain.value).toBeCloseTo(dbToGain(3), 5);
      // 1 master safety limiter (-0.5 dB) + 2 tracks * 2 compressors (comp + limiter) = 5
      expect(offline.compressors).toHaveLength(5);
      expect(offline.compressors[0].threshold.value).toBe(-0.5);
      expect(offline.compressors[0].connect).toHaveBeenCalledWith(offline.destination);
    } finally {
      globalThis.fetch = originalFetch;
      win.AudioContext = originalAudio;
      win.OfflineAudioContext = originalOffline;
    }
  });
});
