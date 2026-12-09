import base64
import io
import os
from typing import Optional

import fitz
import pytesseract
import requests
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from openpyxl import load_workbook
from pydantic import BaseModel
from docx import Document
from PIL import Image


MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_CELLS = 5000
MAX_CELL_CHARACTERS = 8000
INTERNAL_TOKEN = os.getenv("INTERNAL_API_TOKEN", "")
GOOGLE_APPS_SCRIPT_URL = os.getenv("GOOGLE_APPS_SCRIPT_URL", "")
GOOGLE_APPS_SCRIPT_TOKEN = os.getenv("GOOGLE_APPS_SCRIPT_TOKEN", "")

app = FastAPI(title="Trans Meet Document Translator", docs_url=None, redoc_url=None)


class TranslateRequest(BaseModel):
    data: str
    filename: str
    mimeType: str
    sourceLanguage: Optional[str] = None
    targetLanguage: str


def authorize(internal_token: Optional[str]) -> None:
    if not INTERNAL_TOKEN or internal_token != INTERNAL_TOKEN:
        raise HTTPException(status_code=401, detail="Unauthorized")


def translate_text(text: str, source_language: Optional[str], target_language: str) -> str:
    if not GOOGLE_APPS_SCRIPT_URL or not GOOGLE_APPS_SCRIPT_URL.startswith(
        "https://script.google.com/macros/s/"
    ) or not GOOGLE_APPS_SCRIPT_URL.endswith("/exec"):
        raise HTTPException(status_code=503, detail="Google Apps Script is not configured")
    if not GOOGLE_APPS_SCRIPT_TOKEN:
        raise HTTPException(status_code=503, detail="Google Apps Script token is not configured")

    response = requests.post(
        GOOGLE_APPS_SCRIPT_URL,
        json={
            "text": text,
            "sourceLanguage": source_language or "",
            "targetLanguage": target_language,
            "token": GOOGLE_APPS_SCRIPT_TOKEN,
        },
        timeout=(10, 120),
        allow_redirects=True,
    )
    if not response.ok:
        raise HTTPException(status_code=502, detail="Google Apps Script translation failed")

    payload = response.json()
    if payload.get("error"):
        raise HTTPException(status_code=502, detail=f"Translation provider error: {payload['error']}")
    translated = payload.get("translatedText")
    if not isinstance(translated, str) or not translated.strip():
        raise HTTPException(status_code=502, detail="Translation provider returned empty text")
    return translated


def translate_docx(source: bytes, source_language: Optional[str], target_language: str) -> bytes:
    document = Document(io.BytesIO(source))
    found_text = False

    def translate_paragraph(paragraph):
        nonlocal found_text
        for run in paragraph.runs:
            if run.text.strip():
                found_text = True
                run.text = translate_text(run.text, source_language, target_language)

    def translate_container(container):
        for paragraph in container.paragraphs:
            translate_paragraph(paragraph)
        for table in container.tables:
            for row in table.rows:
                for cell in row.cells:
                    translate_container(cell)

    translate_container(document)
    for section in document.sections:
        translate_container(section.header)
        translate_container(section.footer)
    if not found_text:
        raise HTTPException(status_code=400, detail="NO_TEXT")

    output = io.BytesIO()
    document.save(output)
    return output.getvalue()


def translate_xlsx(source: bytes, source_language: Optional[str], target_language: str) -> bytes:
    workbook = load_workbook(io.BytesIO(source), data_only=False)
    translated_cells = 0
    found_text = False

    for sheet in workbook.worksheets:
        for row in sheet.iter_rows():
            for cell in row:
                if not isinstance(cell.value, str) or not cell.value.strip():
                    continue
                if cell.data_type == "f" or cell.value.startswith("="):
                    continue
                found_text = True
                translated_cells += 1
                if translated_cells > MAX_CELLS:
                    raise HTTPException(status_code=413, detail="DOCUMENT_TRANSLATION_LIMIT")
                if len(cell.value) > MAX_CELL_CHARACTERS:
                    raise HTTPException(status_code=413, detail="DOCUMENT_TRANSLATION_LIMIT")
                leading = len(cell.value) - len(cell.value.lstrip())
                trailing = len(cell.value) - len(cell.value.rstrip())
                core_end = len(cell.value) - trailing if trailing else len(cell.value)
                core = cell.value[leading:core_end]
                translated = translate_text(core, source_language, target_language)
                cell.value = cell.value[:leading] + translated + (cell.value[core_end:] if trailing else "")

    if not found_text:
        raise HTTPException(status_code=400, detail="NO_TEXT")

    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def normalize_extracted_text(text: str) -> str:
    text = " ".join(text.replace("\x00", " ").split())
    if not text:
        return ""
    alphanumeric = sum(character.isalnum() for character in text)
    replacement_characters = text.count("\ufffd")
    punctuation = sum(character.isspace() or character in ".,;:!?_-()/\\[]{}" for character in text)
    if alphanumeric == 0:
        return ""
    if replacement_characters > max(1, len(text) // 20):
        return ""
    if len(text) > 20 and alphanumeric / max(1, len(text) - punctuation) < 0.25:
        return ""
    if text.count("·") >= 2:
        return ""
    return text


def ocr_page_text(page, source_language: Optional[str]) -> list[str]:
    pixmap = page.get_pixmap(matrix=fitz.Matrix(3, 3), alpha=False)
    image = Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)
    language_codes = {
        "vi": "vie",
        "ja": "jpn",
        "ko": "kor",
        "zh": "chi_sim",
        "fr": "fra",
        "de": "deu",
        "es": "spa",
        "en": "eng",
    }
    ocr_language = language_codes.get(source_language or "", "")
    if not ocr_language or source_language == "auto":
        ocr_language = "eng+vie+jpn+kor+chi_sim+fra+deu+spa"
    ocr_text = pytesseract.image_to_string(
        image,
        lang=ocr_language,
        config="--psm 6",
    ).strip()
    return [
        normalized
        for line in ocr_text.split("\n")
        if (normalized := normalize_extracted_text(line))
    ]


def translate_pdf(source: bytes, source_language: Optional[str], target_language: str) -> bytes:
    document = fitz.open(stream=source, filetype="pdf")
    if document.page_count > 200:
        raise HTTPException(status_code=413, detail="PDF page limit exceeded")

    output_document = Document()
    found_text = False

    for page in document:
        page_text = []
        blocks = page.get_text("dict", sort=True).get("blocks", [])
        for block in blocks:
            if block.get("type") != 0:
                continue
            lines = block.get("lines", [])
            spans = [span for line in lines for span in line.get("spans", []) if span.get("text", "").strip()]
            if not spans:
                continue
            original = " ".join(span["text"].strip() for span in spans).strip()
            original = normalize_extracted_text(original)
            if not original:
                continue
            if len(original) > 8000:
                raise HTTPException(status_code=413, detail="DOCUMENT_TRANSLATION_LIMIT")
            translated = translate_text(original, source_language, target_language)
            found_text = True
            page_text.append(translated)

        if not page_text:
            plain_text = page.get_text("text", sort=True).strip()
            if plain_text:
                for paragraph in plain_text.split("\n\n"):
                    original = paragraph.strip()
                    original = normalize_extracted_text(original)
                    if not original:
                        continue
                    if len(original) > 8000:
                        raise HTTPException(status_code=413, detail="DOCUMENT_TRANSLATION_LIMIT")
                    translated = translate_text(original, source_language, target_language)
                    found_text = True
                    page_text.append(translated)

        if not page_text:
            block_text = []
            for block in page.get_text("blocks", sort=True):
                if len(block) >= 5:
                    text = block[4].strip() if isinstance(block[4], str) else ""
                    text = normalize_extracted_text(text)
                    if text:
                        block_text.append(text)
            for original in block_text:
                if len(original) > 8000:
                    raise HTTPException(status_code=413, detail="DOCUMENT_TRANSLATION_LIMIT")
                translated = translate_text(original, source_language, target_language)
                found_text = True
                page_text.append(translated)

        if not page_text:
            for original in ocr_page_text(page, source_language):
                if len(original) > 8000:
                    raise HTTPException(status_code=413, detail="DOCUMENT_TRANSLATION_LIMIT")
                translated = translate_text(original, source_language, target_language)
                found_text = True
                page_text.append(translated)

        if page_text:
            if len(output_document.paragraphs) > 0:
                output_document.add_page_break()
            for text in page_text:
                output_document.add_paragraph(text)

    document.close()
    if not found_text:
        raise HTTPException(status_code=400, detail="NO_TEXT")
    output = io.BytesIO()
    output_document.save(output)
    return output.getvalue()


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/translate")
def translate(
    body: TranslateRequest,
    x_internal_token: Optional[str] = Header(default=None, alias="X-Internal-Token"),
):
    authorize(x_internal_token)
    try:
        source = base64.b64decode(body.data, validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 document")
    if not source or len(source) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="Document size is invalid")

    if body.mimeType == "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
        if not body.filename.lower().endswith(".docx"):
            raise HTTPException(status_code=400, detail="Invalid DOCX filename")
        output = translate_docx(source, body.sourceLanguage, body.targetLanguage)
        filename = f"translated-{body.filename}"
        output_mime = body.mimeType
    elif body.mimeType == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
        if not body.filename.lower().endswith(".xlsx"):
            raise HTTPException(status_code=400, detail="Invalid XLSX filename")
        output = translate_xlsx(source, body.sourceLanguage, body.targetLanguage)
        filename = f"translated-{body.filename}"
        output_mime = body.mimeType
    elif body.mimeType == "application/pdf":
        if not body.filename.lower().endswith(".pdf"):
            raise HTTPException(status_code=400, detail="Invalid PDF filename")
        output = translate_pdf(source, body.sourceLanguage, body.targetLanguage)
        filename = f"translated-{body.filename[:-4]}.docx"
        output_mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    else:
        raise HTTPException(status_code=400, detail="Unsupported document")

    return JSONResponse({
        "data": base64.b64encode(output).decode("ascii"),
        "filename": filename,
        "mimeType": output_mime,
    })
