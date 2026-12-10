const SPEECH_SAMPLE_RATE = 16_000;

export function downsampleToPcm16k(channels: readonly Float32Array[], sampleRate: number): Int16Array {
  if (channels.length === 0 || !Number.isFinite(sampleRate) || sampleRate < SPEECH_SAMPLE_RATE) {
    throw new Error("Audio must have at least one channel and a sample rate of 16 kHz or higher.");
  }
  const frameCount = channels[0].length;
  if (channels.some((channel) => channel.length !== frameCount)) {
    throw new Error("Audio channel lengths do not match.");
  }

  const ratio = sampleRate / SPEECH_SAMPLE_RATE;
  const output = new Int16Array(Math.floor(frameCount / ratio));
  for (let outputIndex = 0; outputIndex < output.length; outputIndex += 1) {
    const start = Math.floor(outputIndex * ratio);
    const end = Math.min(frameCount, Math.floor((outputIndex + 1) * ratio));
    let sum = 0;
    for (const channel of channels) {
      for (let inputIndex = start; inputIndex < Math.max(start + 1, end); inputIndex += 1) {
        sum += channel[Math.min(inputIndex, frameCount - 1)];
      }
    }
    const sample = Math.max(-1, Math.min(1, sum / ((end - start) * channels.length)));
    output[outputIndex] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return output;
}
