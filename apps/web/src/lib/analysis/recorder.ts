/**
 * Lossless in-browser capture of a loopback input (BlackHole 16ch) as 32-bit float WAV.
 *
 * MediaRecorder would re-encode to Opus and alter true peak and spectrum, so raw
 * Float32 blocks are collected through an AudioWorklet instead. Browser voice
 * processing (echo cancellation, noise suppression, AGC) is disabled explicitly.
 */

const WORKLET = `
class AbyCapture extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input.length) this.port.postMessage(input.map((channel) => channel.slice(0)));
    return true;
  }
}
registerProcessor('aby-capture', AbyCapture);
`;

export interface InputDevice {
  deviceId: string;
  label: string;
}

export const LOOPBACK_PATTERN = /blackhole\s*16ch/i;

export async function listInputDevices(): Promise<InputDevice[]> {
  // Labels are only exposed after a permission grant; ask once with a throwaway stream.
  const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
  probe.getTracks().forEach((track) => track.stop());
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((device) => device.kind === 'audioinput')
    .map((device) => ({ deviceId: device.deviceId, label: device.label || 'Audio input' }));
}

export class LoopbackRecorder {
  #context: AudioContext | null = null;
  #stream: MediaStream | null = null;
  #node: AudioWorkletNode | null = null;
  #chunks: Float32Array[][] = [];
  #frames = 0;
  peak = 0;

  get sampleRate(): number {
    return this.#context?.sampleRate ?? 48_000;
  }

  get seconds(): number {
    return this.#frames / this.sampleRate;
  }

  async start(deviceId: string): Promise<void> {
    this.#stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: { exact: deviceId },
        channelCount: { ideal: 2 },
        sampleRate: { ideal: 48_000 },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      }
    });
    const settings = this.#stream.getAudioTracks()[0]?.getSettings();
    this.#context = new AudioContext({ sampleRate: settings?.sampleRate ?? 48_000, latencyHint: 'playback' });
    const moduleUrl = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    try {
      await this.#context.audioWorklet.addModule(moduleUrl);
    } finally {
      URL.revokeObjectURL(moduleUrl);
    }
    const source = this.#context.createMediaStreamSource(this.#stream);
    // 'discrete' keeps channels 1–2 of the 16-channel device instead of downmixing all of them.
    this.#node = new AudioWorkletNode(this.#context, 'aby-capture', {
      numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'discrete'
    });
    this.#node.port.onmessage = (event: MessageEvent<Float32Array[]>) => {
      const block = event.data;
      this.#chunks.push(block);
      this.#frames += block[0]?.length ?? 0;
      let peak = 0;
      for (const channel of block) for (let i = 0; i < channel.length; i += 1) peak = Math.max(peak, Math.abs(channel[i]!));
      this.peak = Math.max(peak, this.peak * 0.92);
    };
    source.connect(this.#node);
  }

  async stop(): Promise<Blob> {
    this.#node?.disconnect();
    this.#stream?.getTracks().forEach((track) => track.stop());
    const sampleRate = this.sampleRate;
    await this.#context?.close();
    const wav = encodeWavFloat32(this.#chunks, this.#frames, sampleRate);
    this.#chunks = [];
    this.#frames = 0;
    return wav;
  }
}

/**
 * Interleaved 32-bit float WAV (format 3). Float keeps samples above 0 dBFS that a
 * decoded lossy stream often contains, so sample and true peak are not clipped by the
 * container. Mono blocks are duplicated so the file is always stereo.
 */
export function encodeWavFloat32(chunks: Float32Array[][], frames: number, sampleRate: number): Blob {
  const channels = 2;
  const bytesPerSample = 4;
  const dataBytes = frames * channels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i += 1) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 3, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, 32, true);
  text(36, 'data');
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (const block of chunks) {
    const left = block[0]!;
    const right = block[1] ?? left;
    for (let i = 0; i < left.length; i += 1) {
      view.setFloat32(offset, left[i]!, true);
      view.setFloat32(offset + 4, right[i]!, true);
      offset += 8;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
