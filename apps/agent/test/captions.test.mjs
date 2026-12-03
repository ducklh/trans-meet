import assert from "node:assert/strict";
import test from "node:test";
import { translateCaption } from "../dist/captions.js";

test("captions are translated once per unique recipient language", async () => {
  const targets = [];
  const provider = {
    getCapabilities: () => ({}),
    translate: async (input) => {
      targets.push(input.targetLanguage);
      return {
        translatedText: `${input.targetLanguage}:${input.text}`,
        detectedSourceLanguage: "en",
        provider: "test",
        model: "fixture"
      };
    }
  };

  const captions = await translateCaption({
    speakerId: "speaker-id",
    text: "Hello",
    targetLanguages: ["vi", "vi", "ja"]
  }, provider);

  assert.deepEqual(targets.sort(), ["ja", "vi"]);
  assert.deepEqual(captions.map(({ targetLanguage, translatedText }) => [targetLanguage, translatedText]), [
    ["vi", "vi:Hello"],
    ["ja", "ja:Hello"]
  ]);
  assert.ok(captions.every((caption) => caption.type === "caption" && caption.speakerId === "speaker-id"));
});

test("caption events are empty when no active member receives captions", async () => {
  const provider = {
    getCapabilities: () => ({}),
    translate: async () => assert.fail("translation must not run without recipients")
  };

  assert.deepEqual(await translateCaption({
    speakerId: "speaker-id",
    text: "Hello",
    targetLanguages: []
  }, provider), []);
});
