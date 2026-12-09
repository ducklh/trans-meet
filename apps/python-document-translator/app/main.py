import base64
import io
import os
from typing import Optional

import fitz
import requests
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from openpyxl import load_workbook
from pydantic import BaseModel
from docx import Document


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

    def translate_paragraph(paragraph):
        for run in paragraph.runs:
            if run.text.strip():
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

    output = io.BytesIO()
    document.save(output)
    return output.getvalue()


def translate_xlsx(source: bytes, source_language: Optional[str], target_language: str) -> bytes:
    workbook = load_workbook(io.BytesIO(source), data_only=False)
    translated_cells = 0

    for sheet in workbook.worksheets:
        for row in sheet.iter_rows():
            for cell in row:
                if not isinstance(cell.value, str) or not cell.value.strip():
                    continue
                translated_cells += 1
                if translated_cells > MAX_CELLS:
                    raise HTTPException(status_code=413, detail="DOCUMENT_TRANSLATION_LIMIT")
                if len(cell.value) > MAX_CELL_CHARACTERS:
                    raise HTTPException(status_code=413, detail="DOCUMENT_TRANSLATION_LIMIT")
                leading = len(cell.value) - len(cell.value.lstrip())
                trailing = len(cell.value) - len(cell.value.rstrip())
                core = cell.value[leading: len(cell.value) - trailing if trailing else None]
                translated = translate_text(core, source_language, target_language)
                cell.value = cell.value[:leading] + translated + cell.value[len(cell.value) - trailing:] if trailing else cell.value[:leading] + translated

    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def translate_pdf(source: bytes, source_language: Optional[str], target_language: str) -> bytes:
    document = fitz.open(stream=source, filetype="pdf")
    if document.page_count > 200:
        raise HTTPException(status_code=413, detail="PDF page limit exceeded")

    for page in document:
        blocks = page.get_text("dict", sort=True).get("blocks", [])
        replacements = []
        for block in blocks:
            if block.get("type") != 0:
                continue
            lines = block.get("lines", [])
            spans = [span for line in lines for span in line.get("spans", []) if span.get("text", "").strip()]
            if not spans:
                continue
            original = " ".join(span["text"].strip() for span in spans).strip()
            if not original:
                continue
            if len(original) > 8000:
                raise HTTPException(status_code=413, detail="DOCUMENT_TRANSLATION_LIMIT")
            rect = fitz.Rect(
                min(span["bbox"][0] for span in spans),
                min(span["bbox"][1] for span in spans),
                max(span["bbox"][2] for span in spans),
                max(span["bbox"][3] for span in spans),
            )
            translated = translate_text(original, source_language, target_language)
            replacements.append((rect, translated))

        for rect, translated in replacements:
            page.add_redact_annot(rect, fill=(1, 1, 1))
        page.apply_redactions()

        for rect, translated in replacements:
            font_size = max(6.0, min(11.0, rect.height * 0.75))
            page.insert_textbox(
                rect,
                translated,
                fontname="helv",
                fontsize=font_size,
                color=(0, 0, 0),
                align=0,
                overlay=True,
            )

    output = io.BytesIO()
    document.save(output, garbage=4, deflate=True)
    document.close()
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
        filename = f"translated-{body.filename}"
        output_mime = body.mimeType
    else:
        raise HTTPException(status_code=400, detail="Unsupported document")

    return JSONResponse({
        "data": base64.b64encode(output).decode("ascii"),
        "filename": filename,
        "mimeType": output_mime,
    })
