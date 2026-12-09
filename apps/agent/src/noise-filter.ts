import { initRnnoise } from "@pipedog/audio-rnnoise-filter/wasm";
import { AudioFrame, FrameProcessor } from "@livekit/rtc-node";

let enginePromise: ReturnType<typeof initRnnoise> | undefined;

export async function createNoiseFilter(): Promise<RnnoiseFrameProcessor> {
  try {
    enginePromise ??= initRnnoise();
    const engine = await enginePromise;
    return new RnnoiseFrameProcessor(engine.createState());
  } catch (error) {
    enginePromise = undefined;
    throw new NoiseFilterUnavailableError({ cause: error });
  }
}

export class NoiseFilterUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super("RNNoise could not be initialized.", options);
    this.name = "NoiseFilterUnavailableError";
  }
}

export class RnnoiseFrameProcessor extends FrameProcessor<AudioFrame> {
  private enabled = true;
  private closed = false;

  constructor(
    private readonly state: ReturnType<Awaited<ReturnType<typeof initRnnoise>>["createState"]>
  ) {
    super();
  }

  isEnabled(): boolean {
    return this.enabled && !this.closed;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  process(frame: AudioFrame): AudioFrame {
    if (!this.isEnabled()) return frame;
    if (frame.sampleRate !== 48_000 || frame.channels !== 1 || frame.samplesPerChannel !== 480) {
      throw new Error("RNNoise requires mono 48 kHz audio frames matching its frame size.");
    }

    const input = Float32Array.from(frame.data);
    const samples = new Float32Array(frame.data.length);
    this.state.processFrame(input, samples);
    const output = Int16Array.from(samples, sample =>
      Math.max(-32_768, Math.min(32_767, Math.trunc(sample)))
    );
    return new AudioFrame(output, frame.sampleRate, frame.channels, frame.samplesPerChannel, frame.userdata);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.state.destroy();
  }
}
