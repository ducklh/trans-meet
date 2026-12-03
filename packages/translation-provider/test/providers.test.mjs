import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import {
  getTranslationProvider,
  GoogleCloudTranslationProvider,
  MockTranslationProvider,
  ProviderError
} from "../dist/index.js";

const originalEnvironment = {
  nodeEnv: process.env.NODE_ENV,
  provider: process.env.TRANSLATION_PROVIDER,
  googleKey: process.env.GOOGLE_TRANSLATE_API_KEY,
  geminiKey: process.env.GEMINI_API_KEY
};

function restoreEnvironment() {
  if (originalEnvironment.nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalEnvironment.nodeEnv;
  if (originalEnvironment.provider === undefined) delete process.env.TRANSLATION_PROVIDER;
  else process.env.TRANSLATION_PROVIDER = originalEnvironment.provider;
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

  await assert.rejects(
    provider.translate({ text: "Hello", targetLanguage: "unsupported" }),
    (error) => error instanceof ProviderError && error.code === "INVALID_INPUT"
  );
  restoreEnvironment();
});
