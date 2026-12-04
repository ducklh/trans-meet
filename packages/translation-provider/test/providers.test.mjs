import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  getTranslationProvider,
  GoogleCloudTranslationProvider,
  MockTranslationProvider,
  ProviderError,
  translateWithProtections
} from "../dist/index.js";

const originalEnvironment = {
  nodeEnv: process.env.NODE_ENV,
  provider: process.env.TRANSLATION_PROVIDER,
  glossary: process.env.TRANSLATION_GLOSSARY,
  googleKey: process.env.GOOGLE_TRANSLATE_API_KEY,
  geminiKey: process.env.GEMINI_API_KEY
};

function restoreEnvironment() {
  if (originalEnvironment.nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalEnvironment.nodeEnv;
  if (originalEnvironment.provider === undefined) delete process.env.TRANSLATION_PROVIDER;
  else process.env.TRANSLATION_PROVIDER = originalEnvironment.provider;
  if (originalEnvironment.glossary === undefined) delete process.env.TRANSLATION_GLOSSARY;
  else process.env.TRANSLATION_GLOSSARY = originalEnvironment.glossary;
  if (originalEnvironment.googleKey === undefined) delete process.env.GOOGLE_TRANSLATE_API_KEY;
  else process.env.GOOGLE_TRANSLATE_API_KEY = originalEnvironment.googleKey;
  if (originalEnvironment.geminiKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = originalEnvironment.geminiKey;
}

afterEach(restoreEnvironment);

test("Google adapter maps requests and auto-detected language into the shared result", async () => {
  process.env.GOOGLE_TRANSLATE_API_KEY = "test-key";
  let capturedUrl;
  let capturedBody;
  const provider = new GoogleCloudTranslationProvider(async (url, init) => {
    capturedUrl = new URL(url);
    capturedBody = JSON.parse(init.body);
    return new Response(JSON.stringify({
      data: { translations: [{ translatedText: "Xin chào", detectedSourceLanguage: "en" }] }
    }));
  });

  try {
    const result = await provider.translate({
      text: "Hello",
      sourceLanguage: "auto",
      targetLanguage: "vi"
    });

    assert.equal(capturedUrl.pathname, "/language/translate/v2");
    assert.equal(capturedUrl.searchParams.get("key"), "test-key");
    assert.deepEqual(capturedBody, { q: "Hello", target: "vi", format: "text" });
    assert.deepEqual(result, {
      translatedText: "Xin chào",
      detectedSourceLanguage: "en",
      provider: "google-cloud-translation",
      model: "v2"
    });
  } finally {
    restoreEnvironment();
  }
});

test("Google adapter reports missing credentials without making a request", async () => {
  delete process.env.GOOGLE_TRANSLATE_API_KEY;
  const provider = new GoogleCloudTranslationProvider(async () => {
    assert.fail("fetch must not run when the API key is missing");
  });

  await assert.rejects(
    provider.translate({ text: "Hello", targetLanguage: "vi" }),
    (error) => error instanceof ProviderError && error.code === "PROVIDER_NOT_CONFIGURED"
  );
  restoreEnvironment();
});

test("Google adapter normalizes provider errors without exposing response content", async () => {
  process.env.GOOGLE_TRANSLATE_API_KEY = "test-key";
  const provider = new GoogleCloudTranslationProvider(async () =>
    new Response("sensitive provider response", { status: 403 })
  );

  await assert.rejects(
    provider.translate({ text: "Hello", targetLanguage: "vi" }),
    (error) => error instanceof ProviderError &&
      error.code === "PROVIDER_UNAVAILABLE" &&
      !error.message.includes("sensitive")
  );
});

test("mock provider follows the shared contract and is selected only when explicit", async () => {
  process.env.NODE_ENV = "test";
  process.env.TRANSLATION_PROVIDER = "mock";
  const provider = getTranslationProvider();

  assert.ok(provider instanceof MockTranslationProvider);
  assert.equal((await provider.translate({ text: "Hello", targetLanguage: "vi" })).translatedText, "[MOCK vi] Hello");
  assert.equal(provider.getCapabilities().supportsAutoDetect, true);
  restoreEnvironment();
});

test("Gemini adapter reports missing credentials before making a provider request", async () => {
  delete process.env.GEMINI_API_KEY;
  const provider = getTranslationProvider();

  await assert.rejects(
    provider.translate({ text: "Hello", targetLanguage: "vi" }),
    (error) => error instanceof ProviderError && error.code === "PROVIDER_NOT_CONFIGURED"
  );
});

test("unsupported language requests are rejected before reaching providers", async () => {
  process.env.GOOGLE_TRANSLATE_API_KEY = "test-key";
  const provider = new GoogleCloudTranslationProvider(async () => {
    assert.fail("fetch must not run for invalid language input");
  });

  test("protected translation masks personal data and applies the configured glossary locally", async () => {
    const sourceText = "Email alice@example.com; phone +84 912 345 678; name: Alice Nguyen; ID number: VN12345678; phone: 1234567; address: 123 Main Street; deploy trans-meet; code ERR-12345678";
    process.env.TRANSLATION_GLOSSARY = JSON.stringify([
      { source: "trans-meet", targetLanguage: "vi", translation: "Trans Meet" },
      { source: "ERR-12345678", targetLanguage: "vi", translation: "Mã lỗi cố định" }
    ]);
    let sentText = "";
    const provider = {
      getCapabilities: () => ({}),
      translate: async ({ text }) => {
        sentText = text;
        return { translatedText: text, provider: "test", model: "fixture" };
      }
    };

    const result = await translateWithProtections(provider, {
      text: sourceText,
      targetLanguage: "vi"
    });

    assert.doesNotMatch(sentText, /alice@example\.com|912 345 678|Alice Nguyen|VN12345678|1234567|123 Main Street/);
    assert.doesNotMatch(sentText, /ERR-12345678/);
    assert.match(sentText, /\[TERM_1\]/);
    assert.match(sentText, /\[TERM_2\]/);
    assert.match(sentText, /\[MASK_3\]/);
    assert.match(sentText, /\[MASK_4\]/);
    assert.match(sentText, /\[MASK_5\]/);
    assert.match(sentText, /\[MASK_6\]/);
    assert.equal(
      result.translatedText,
      sourceText.replace("trans-meet", "Trans Meet").replace("ERR-12345678", "Mã lỗi cố định")
    );
  });

  test("protected translation fails closed if a provider drops a placeholder", async () => {
    const provider = {
      getCapabilities: () => ({}),
      translate: async () => ({ translatedText: "email", provider: "test", model: "fixture" })
    };
    await assert.rejects(
      translateWithProtections(provider, { text: "alice@example.com", targetLanguage: "vi" }),
      (error) => error instanceof ProviderError && error.code === "PROVIDER_UNAVAILABLE"
    );
  });

  await assert.rejects(
    provider.translate({ text: "Hello", targetLanguage: "unsupported" }),
    (error) => error instanceof ProviderError && error.code === "INVALID_INPUT"
  );
  restoreEnvironment();
});
