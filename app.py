import json
import os
import time
import uuid
import logging
from datetime import datetime, timezone

import requests
from flask import (
    Flask,
    Response,
    jsonify,
    render_template,
    request,
    stream_with_context,
)

from file_processor import process_file
from search_provider import search

logging.basicConfig(
    level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s"
)
logger = logging.getLogger(__name__)

app = Flask(__name__)
CHATS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "chats")
DEEPSEEK_BASE = "https://api.deepseek.com/v1"

os.makedirs(CHATS_DIR, exist_ok=True)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def get_api_key():
    return os.environ.get("DEEPSEEK_API_KEY") or os.environ.get("ANTHROPIC_API_KEY")


def get_chat_path(conversation_id):
    safe_id = os.path.basename(conversation_id)
    return os.path.join(CHATS_DIR, f"{safe_id}.json")


def load_chat(conversation_id):
    path = get_chat_path(conversation_id)
    if not os.path.exists(path):
        return None
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_chat(chat):
    chat["updated_at"] = datetime.now(timezone.utc).isoformat()
    path = get_chat_path(chat["id"])
    with open(path, "w", encoding="utf-8") as f:
        json.dump(chat, f, indent=2, ensure_ascii=False)


def classify_search_intent(message, api_key):
    try:
        resp = requests.post(
            f"{DEEPSEEK_BASE}/chat/completions",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json={
                "model": "deepseek-chat",
                "messages": [
                    {
                        "role": "system",
                        "content": (
                            "Classify whether this message needs a web search. "
                            "Answer only 'yes' or 'no'."
                        ),
                    },
                    {"role": "user", "content": message},
                ],
                "max_tokens": 1,
                "temperature": 0,
            },
            timeout=15,
        )
        resp.raise_for_status()
        answer = resp.json()["choices"][0]["message"]["content"].strip().lower()
        return "yes" in answer
    except Exception as e:
        logger.error("Classification failed: %s", e)
        return False


def build_search_context(sources):
    if not sources:
        return ""
    lines = ["[Web search results]"]
    for i, s in enumerate(sources, 1):
        lines.append(
            f"{i}. {s['title']}\n"
            f"   URL: {s['url']}\n"
            f"   Snippet: {s['snippet']}"
        )
    return "\n\n".join(lines)


def stream_deepseek(messages, model, api_key):
    resp = requests.post(
        f"{DEEPSEEK_BASE}/chat/completions",
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        json={
            "model": model,
            "messages": messages,
            "stream": True,
        },
        stream=True,
        timeout=180,
    )
    resp.raise_for_status()
    for line in resp.iter_lines(decode_unicode=True):
        if not line or not line.startswith("data: "):
            continue
        data_str = line[6:]
        if data_str == "[DONE]":
            break
        try:
            chunk = json.loads(data_str)
            delta = chunk["choices"][0].get("delta", {})
            text = delta.get("reasoning_content", "") or delta.get("content", "")
            if text:
                yield text
        except (json.JSONDecodeError, KeyError, IndexError):
            continue


# ---------------------------------------------------------------------------
# Attachment cache (in-memory, 30-min TTL)
# ---------------------------------------------------------------------------

_attachment_cache = {}
_ATTACHMENT_TTL = 1800


def _cleanup_attachment_cache():
    now = time.time()
    expired = [
        k
        for k, v in _attachment_cache.items()
        if now - v["created_at"] > _ATTACHMENT_TTL
    ]
    for k in expired:
        del _attachment_cache[k]


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/chats", methods=["GET"])
def list_chats():
    chat_list = []
    if os.path.exists(CHATS_DIR):
        for fname in os.listdir(CHATS_DIR):
            if not fname.endswith(".json"):
                continue
            try:
                with open(os.path.join(CHATS_DIR, fname), "r", encoding="utf-8") as f:
                    chat = json.load(f)
                chat_list.append(
                    {
                        "id": chat["id"],
                        "title": chat.get("title", "New chat"),
                        "updated_at": chat.get("updated_at", ""),
                    }
                )
            except Exception:
                pass
    chat_list.sort(key=lambda c: c["updated_at"], reverse=True)
    return jsonify(chat_list)


@app.route("/api/chats/<conversation_id>", methods=["GET"])
def get_chat(conversation_id):
    chat = load_chat(conversation_id)
    if chat is None:
        return jsonify({"error": "Not found"}), 404
    return jsonify(chat)


@app.route("/api/chats", methods=["POST"])
def create_chat():
    now = datetime.now(timezone.utc).isoformat()
    chat = {
        "id": str(uuid.uuid4()),
        "title": "New chat",
        "created_at": now,
        "updated_at": now,
        "model": "deepseek-chat",
        "messages": [],
    }
    save_chat(chat)
    return jsonify({"id": chat["id"]}), 201


@app.route("/api/chats/<conversation_id>", methods=["DELETE"])
def delete_chat(conversation_id):
    path = get_chat_path(conversation_id)
    if os.path.exists(path):
        os.remove(path)
    return jsonify({"ok": True})


@app.route("/api/upload", methods=["POST"])
def upload_files():
    if "files" not in request.files:
        return jsonify({"error": "No files provided"}), 400

    files = request.files.getlist("files")
    if not files:
        return jsonify({"error": "No files provided"}), 400

    max_size = 10 * 1024 * 1024  # 10 MB
    _cleanup_attachment_cache()

    # Check sizes first — reject oversized files with 413
    for f in files:
        f.seek(0, os.SEEK_END)
        size = f.tell()
        if size > max_size:
            return jsonify({"error": f"File '{f.filename}' exceeds 10 MB limit"}), 413

    results = []
    for f in files:
        if not f.filename:
            continue

        f.seek(0)
        file_bytes = f.read()

        processed = process_file(f.filename, file_bytes)
        attachment_id = str(uuid.uuid4())

        if processed["type"] in ("text", "image"):
            _attachment_cache[attachment_id] = {
                "text": processed["extracted_text"],
                "created_at": time.time(),
                "name": processed["name"],
                "type": processed["type"],
                "size_bytes": processed["size_bytes"],
            }

        results.append(
            {
                "name": processed["name"],
                "type": processed["type"],
                "size_bytes": processed["size_bytes"],
                "extracted_text_length": len(processed["extracted_text"]),
                "preview_data_url": processed["preview_data_url"],
                "attachment_id": attachment_id,
                "error": processed["error"],
            }
        )

    return jsonify({"files": results})


@app.route("/api/chat/stream", methods=["POST"])
def chat_stream():
    body = request.get_json(force=True)
    conversation_id = body.get("conversation_id")
    message = (body.get("message") or "").strip()
    model = body.get("model", "deepseek-chat")
    force_search = body.get("force_search", False)
    attachment_ids = body.get("attachment_ids") or []

    if not conversation_id or not message:
        return jsonify({"error": "Missing conversation_id or message"}), 400

    # Build attachment context
    attachment_context = ""
    attachment_metadata = []
    if attachment_ids:
        _cleanup_attachment_cache()
        for aid in attachment_ids:
            cached = _attachment_cache.get(aid)
            if cached and cached.get("text"):
                attachment_context += (
                    f"[Attached file: {cached['name']}]\n"
                    f"{cached['text']}\n"
                    f"[End of file]\n\n"
                )
            if cached:
                attachment_metadata.append(
                    {
                        "name": cached["name"],
                        "type": cached["type"],
                        "size_bytes": cached["size_bytes"],
                    }
                )

    effective_message = attachment_context + message if attachment_context else message

    api_key = get_api_key()
    if not api_key:
        def no_key():
            yield f"data: {json.dumps({'type': 'search_status', 'used': False, 'sources': []})}\n\n"
            yield f"data: {json.dumps({'type': 'token', 'content': 'Error: No API key set. Set DEEPSEEK_API_KEY or ANTHROPIC_API_KEY environment variable.'})}\n\n"
            yield f"data: {json.dumps({'type': 'done'})}\n\n"
        return Response(
            stream_with_context(no_key()),
            mimetype="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    chat = load_chat(conversation_id)
    if chat is None:
        return jsonify({"error": "Conversation not found"}), 404

    # Title from first user message
    if not chat.get("messages"):
        chat["title"] = message[:80] + ("..." if len(message) > 80 else "")

    chat["model"] = model

    # Search intent
    used_search = False
    sources = []
    if force_search:
        used_search = True
        sources = search(effective_message, max_results=5)
    else:
        if classify_search_intent(effective_message, api_key):
            used_search = True
            sources = search(effective_message, max_results=5)

    # Build API messages
    api_messages = []
    if used_search and sources:
        ctx = build_search_context(sources)
        api_messages.append(
            {
                "role": "system",
                "content": (
                    "You are a helpful assistant. Use the web search results "
                    "below to answer accurately. Cite sources when appropriate.\n\n"
                    + ctx
                ),
            }
        )

    for msg in chat["messages"]:
        api_messages.append({"role": msg["role"], "content": msg["content"]})
    api_messages.append({"role": "user", "content": effective_message})

    # Record user message
    user_msg = {
        "role": "user",
        "content": message,
        "used_search": used_search,
        "sources": sources,
    }
    if attachment_metadata:
        user_msg["attachments"] = attachment_metadata
    chat["messages"].append(user_msg)

    def generate():
        yield f"data: {json.dumps({'type': 'search_status', 'used': used_search, 'sources': sources})}\n\n"

        full_response = ""
        try:
            for token in stream_deepseek(api_messages, model, api_key):
                full_response += token
                yield f"data: {json.dumps({'type': 'token', 'content': token})}\n\n"
        except Exception as e:
            logger.error("Stream error: %s", e)
            yield f"data: {json.dumps({'type': 'token', 'content': f'\n\n[Error: {e}]'})}\n\n"

        # Save assistant message and persist
        chat["messages"].append(
            {
                "role": "assistant",
                "content": full_response,
                "used_search": used_search,
                "sources": sources,
            }
        )
        save_chat(chat)
        yield f"data: {json.dumps({'type': 'done'})}\n\n"

    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


if __name__ == "__main__":
    app.run(debug=True, host="127.0.0.1", port=5000)
