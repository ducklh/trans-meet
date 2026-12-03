import assert from "node:assert/strict";
import test from "node:test";
import { getRoomChatTranslationPlan, translateRoomChatMessage } from "../src/room-chat.ts";

test("room chat plan translates outgoing messages to the partner language and incoming messages to mine", () => {
  const plan = getRoomChatTranslationPlan(
    { targetLanguage: "en" },
    [{ userId: "partner-id", sourceLanguage: "en", targetLanguage: "vi" }]
  );

  assert.equal(plan.senderTargetLanguage, "en");
  assert.deepEqual(plan.recipientTargets, [
    { recipientId: "partner-id", targetLanguage: "en" }
  ]);
});

test("room chat plan falls back to the legacy target language when a member has no source language", () => {
  const plan = getRoomChatTranslationPlan(
    { targetLanguage: "vi" },
    [{ userId: "legacy-member", sourceLanguage: null, targetLanguage: "en" }]
  );

  assert.deepEqual(plan.recipientTargets, [
    { recipientId: "legacy-member", targetLanguage: "en" }
  ]);
});

test("room chat is translated once per unique recipient language", async () => {
  const targets = [];
  const provider = {
    getCapabilities: () => ({}),
    translate: async ({ text, sourceLanguage, targetLanguage }) => {
      targets.push(targetLanguage);
      assert.equal(sourceLanguage, "en");
      return {
        translatedText: `${targetLanguage}:${text}`,
        detectedSourceLanguage: "en",
        provider: "test",
        model: "fixture"
      };
    }
  };

  const events = await translateRoomChatMessage({
    messageId: "message-id",
    senderId: "sender-id",
    text: "Hello",
    sourceLanguage: "en",
    targetLanguages: ["vi", "vi", "ja"]
  }, provider);

  assert.deepEqual(targets.sort(), ["ja", "vi"]);
  assert.deepEqual(events.map(({ targetLanguage, translatedText }) => [targetLanguage, translatedText]), [
    ["vi", "vi:Hello"],
    ["ja", "ja:Hello"]
  ]);
  assert.ok(events.every((event) =>
    event.type === "chat-message" &&
    event.messageId === "message-id" &&
    event.senderId === "sender-id" &&
    event.sourceText === "Hello" &&
    event.sourceLanguage === "en"
  ));
});

test("room chat emits no events when no active member is present", async () => {
  const provider = {
    getCapabilities: () => ({}),
    translate: async () => assert.fail("translation must not run without recipients")
  };

  assert.deepEqual(await translateRoomChatMessage({
    messageId: "message-id",
    senderId: "sender-id",
    text: "Hello",
    targetLanguages: []
  }, provider), []);
});

test("room chat keeps original text when recipient target matches its source language", async () => {
  const provider = {
    getCapabilities: () => ({}),
    translate: async () => assert.fail("same-language message should not be sent to the provider")
  };

  const [event] = await translateRoomChatMessage({
    messageId: "message-id",
    senderId: "sender-id",
    text: "chào em",
    sourceLanguage: "vi",
    targetLanguages: ["vi"]
  }, provider);

  assert.equal(event.sourceLanguage, "vi");
  assert.equal(event.targetLanguage, "vi");
  assert.equal(event.sourceText, "chào em");
  assert.equal(event.translatedText, "chào em");
});
