import base64
import io
import unittest
from unittest.mock import patch

from docx import Document
from openpyxl import Workbook

import app.main as main


class DocumentTranslatorTest(unittest.TestCase):
    def setUp(self):
        main.INTERNAL_TOKEN = "test-token"

    def test_authorize_rejects_missing_token(self):
        with self.assertRaises(Exception):
            main.authorize(None)

    def test_translate_docx_preserves_document_structure(self):
        source = Document()
        source.add_heading("Tieu de", level=1)
        source.add_paragraph("Noi dung")

        buffer = io.BytesIO()
        source.save(buffer)

        with patch.object(main, "translate_text", side_effect=lambda text, *_: f"[{text}]"):
            translated = main.translate_docx(buffer.getvalue(), "vi", "en")

        result = Document(io.BytesIO(translated))
        self.assertEqual(result.paragraphs[0].text, "[Tieu de]")
        self.assertEqual(result.paragraphs[1].text, "[Noi dung]")

    def test_translate_xlsx_preserves_sheet_name_and_structure(self):
        source = Workbook()
        sheet = source.active
        sheet.title = "Bang"
        sheet["A1"] = "Xin chao"
        sheet["B1"] = "Hello"
        sheet["C1"] = "=SUM(A1:B1)"
        sheet.column_dimensions["A"].width = 30

        buffer = io.BytesIO()
        source.save(buffer)

        with patch.object(main, "translate_text", side_effect=lambda text, *_: f"[{text}]"):
            translated = main.translate_xlsx(buffer.getvalue(), "vi", "en")

        result = __import__("openpyxl").load_workbook(io.BytesIO(translated))
        self.assertEqual(result.sheetnames, ["Bang"])
        self.assertEqual(result["Bang"]["A1"].value, "[Xin chao]")
        self.assertEqual(result["Bang"]["C1"].value, "=SUM(A1:B1)")
        self.assertEqual(result["Bang"].column_dimensions["A"].width, 30)

    def test_translate_xlsx_rejects_sheet_without_text(self):
        source = Workbook()
        sheet = source.active
        sheet.title = "Cong thuc"
        sheet["A1"] = "=SUM(1,2)"

        buffer = io.BytesIO()
        source.save(buffer)

        with self.assertRaises(main.HTTPException) as caught:
            main.translate_xlsx(buffer.getvalue(), "vi", "en")
        self.assertEqual(caught.exception.status_code, 400)


if __name__ == "__main__":
    unittest.main()
