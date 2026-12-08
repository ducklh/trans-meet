function doPost(e) {
  const respond = (body) => ContentService
    .createTextOutput(JSON.stringify(body))
    .setMimeType(ContentService.MimeType.JSON);
  const request = JSON.parse(e.postData.contents);
  const expectedToken = PropertiesService.getScriptProperties()
    .getProperty("TRANSLATION_API_TOKEN");

  if (!expectedToken || request.token !== expectedToken) {
    return respond({ error: "unauthorized" });
  }
  if (typeof request.text !== "string" ||
      !request.text.trim() ||
      request.text.length > 20000 ||
      !["en", "vi", "ja", "ko", "zh", "fr", "de", "es"].includes(request.targetLanguage) ||
      (request.sourceLanguage &&
       request.sourceLanguage !== "auto" &&
       !["en", "vi", "ja", "ko", "zh", "fr", "de", "es"].includes(request.sourceLanguage))) {
    return respond({ error: "invalid_request" });
  }

  const sourceLanguage = typeof request.sourceLanguage === "string"
    ? request.sourceLanguage
    : "";
  const translatedText = splitText(request.text, 4500)
    .map((chunk) => LanguageApp.translate(
      chunk,
      sourceLanguage === "auto" ? "" : sourceLanguage,
      request.targetLanguage
    ))
    .join("");

  return respond({ translatedText: translatedText });
}

function splitText(text, maxLength) {
  const chunks = [];
  let remaining = text;
  while (remaining.length > maxLength) {
    let splitAt = remaining.lastIndexOf("\n", maxLength);
    if (splitAt < maxLength / 2) {
      splitAt = remaining.lastIndexOf(" ", maxLength);
    }
    if (splitAt < maxLength / 2) {
      splitAt = maxLength;
      const previous = remaining.charCodeAt(splitAt - 1);
      const next = remaining.charCodeAt(splitAt);
      if (previous >= 0xD800 && previous <= 0xDBFF &&
          next >= 0xDC00 && next <= 0xDFFF) {
        splitAt--;
      }
    }
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt);
  }
  chunks.push(remaining);
  return chunks;
}
