# v2 hook: image understanding will replace the image branch with a call to a
# vision provider. Keep the function signature stable.

import base64
import io
import logging

logger = logging.getLogger(__name__)

MAX_CHARS = 100000

TEXT_EXTS = {
    "txt", "md", "py", "js", "ts", "html", "css", "json", "csv",
    "log", "yml", "yaml", "xml", "ini", "sh", "bat", "sql",
}

IMAGE_MIMES = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "gif": "image/gif",
    "webp": "image/webp",
    "bmp": "image/bmp",
}


def process_file(filename: str, file_bytes: bytes) -> dict:
    result = {
        "type": "unsupported",
        "name": filename,
        "size_bytes": len(file_bytes),
        "extracted_text": "",
        "preview_data_url": "",
        "error": "",
    }

    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""

    # ---- plain text -------------------------------------------------
    if ext in TEXT_EXTS:
        try:
            try:
                text = file_bytes.decode("utf-8")
            except UnicodeDecodeError:
                text = file_bytes.decode("latin-1")
        except Exception as e:
            result["error"] = str(e)
            return result

        result["type"] = "text"
        if len(text) > MAX_CHARS:
            text = text[:MAX_CHARS] + "\n\n[truncated — file was longer]"
            result["error"] = "truncated"
        result["extracted_text"] = text
        return result

    # ---- PDF --------------------------------------------------------
    if ext == "pdf":
        try:
            from pypdf import PdfReader

            reader = PdfReader(io.BytesIO(file_bytes))
            parts = []
            for page in reader.pages:
                t = page.extract_text()
                if t:
                    parts.append(t)
            text = "\n".join(parts)
        except Exception as e:
            result["error"] = str(e)
            return result

        result["type"] = "text"
        if len(text) > MAX_CHARS:
            text = text[:MAX_CHARS] + "\n\n[truncated — file was longer]"
            result["error"] = "truncated"
        result["extracted_text"] = text
        return result

    # ---- DOCX -------------------------------------------------------
    if ext == "docx":
        try:
            from docx import Document

            doc = Document(io.BytesIO(file_bytes))
            parts = [p.text for p in doc.paragraphs]
            text = "\n".join(parts)
        except Exception as e:
            result["error"] = str(e)
            return result

        result["type"] = "text"
        if len(text) > MAX_CHARS:
            text = text[:MAX_CHARS] + "\n\n[truncated — file was longer]"
            result["error"] = "truncated"
        result["extracted_text"] = text
        return result

    # ---- XLSX -------------------------------------------------------
    if ext == "xlsx":
        try:
            from openpyxl import load_workbook

            wb = load_workbook(io.BytesIO(file_bytes), read_only=True)
            parts = []
            for name in wb.sheetnames:
                ws = wb[name]
                parts.append(f"[Sheet: {name}]")
                for row in ws.iter_rows(values_only=True):
                    parts.append(
                        "\t".join(
                            str(c) if c is not None else "" for c in row
                        )
                    )
            wb.close()
            text = "\n".join(parts)
        except Exception as e:
            result["error"] = str(e)
            return result

        result["type"] = "text"
        if len(text) > MAX_CHARS:
            text = text[:MAX_CHARS] + "\n\n[truncated — file was longer]"
            result["error"] = "truncated"
        result["extracted_text"] = text
        return result

    # ---- images -----------------------------------------------------
    if ext in IMAGE_MIMES:
        try:
            b64 = base64.b64encode(file_bytes).decode("ascii")
            mime = IMAGE_MIMES[ext]
            result["type"] = "image"
            result["preview_data_url"] = f"data:{mime};base64,{b64}"
            return result
        except Exception as e:
            result["error"] = str(e)
            return result

    # ---- unsupported ------------------------------------------------
    result["error"] = "File type not supported"
    return result
