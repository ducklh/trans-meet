import assert from "node:assert/strict";
import test from "node:test";
import { AudioFrame } from "@livekit/rtc-node";
import { createNoiseFilter } from "./noise-filter.js";

test("RNNoise processes a 10 ms mono frame and keeps frame metadata", async () => {
  const processor = await createNoiseFilter();
  const input = new AudioFrame(new Int16Array(480), 48_000, 1, 480, { source: "mic" });

  const output = processor.process(input);

  assert.notStrictEqual(output, input);
  assert.equal(output.sampleRate, 48_000);
  assert.equal(output.channels, 1);
  assert.equal(output.samplesPerChannel, 480);
  assert.deepEqual(output.userdata, { source: "mic" });
  processor.close();
});

test("disabled RNNoise passes audio through unchanged", async () => {
  const processor = await createNoiseFilter();
  const input = new AudioFrame(new Int16Array(480), 48_000, 1, 480);

  processor.setEnabled(false);
  assert.strictEqual(processor.process(input), input);
  processor.close();
  assert.strictEqual(processor.process(input), input);
});

test("RNNoise rejects frames outside its required format", async () => {
  const processor = await createNoiseFilter();
  const input = new AudioFrame(new Int16Array(160), 16_000, 1, 160);

  assert.throws(() => processor.process(input), /mono 48 kHz/);
  processor.close();
});
