marked.setOptions({ breaks: true, gfm: true });

const LANG_EXT = {
  python: "py", javascript: "js", typescript: "ts", jsx: "jsx", tsx: "tsx",
  html: "html", css: "css", scss: "scss", less: "less",
  json: "json", yaml: "yml", toml: "toml", xml: "xml", markdown: "md",
  bash: "sh", shell: "sh", sh: "sh", zsh: "sh", powershell: "ps1",
  java: "java", kotlin: "kt", scala: "scala",
  c: "c", cpp: "cpp", csharp: "cs", go: "go", rust: "rs",
  ruby: "rb", php: "php", perl: "pl", lua: "lua", r: "r",
  sql: "sql", graphql: "graphql",
  dockerfile: "", makefile: "",
  swift: "swift", dart: "dart", elixir: "ex",
  plaintext: "txt", text: "txt", diff: "diff",
};

function langToExt(lang) {
  if (!lang) return "txt";
  const key = lang.toLowerCase().trim();
  return LANG_EXT[key] || key;
}

// ---- State ----

let currentChat = null;
let isLoading = false;
let forceSearch = false;
let pendingAttachments = [];

// ---- DOM ----

const chatListEl = document.getElementById("chat-list");
const newChatBtn = document.getElementById("new-chat-btn");
const messagesEl = document.getElementById("messages");
const messagesContainer = document.getElementById("messages-container");
const chatTitle = document.getElementById("chat-title");
const modelSelect = document.getElementById("model-select");
const userInput = document.getElementById("user-input");
const sendBtn = document.getElementById("send-btn");
const forceSearchBtn = document.getElementById("force-search-btn");
const attachBtn = document.getElementById("attach-btn");
const fileInput = document.getElementById("file-input");
const attachmentTray = document.getElementById("attachment-tray");
const uploadError = document.getElementById("upload-error");

// ---- Confirm dialog ----

function confirmDelete(title, cb) {
  let overlay = document.getElementById("confirm-overlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "confirm-overlay";
    overlay.innerHTML = `
      <div id="confirm-dialog">
        <p></p>
        <div class="confirm-buttons">
          <button class="cancel">Cancel</button>
          <button class="danger">Delete</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
  }
  overlay.querySelector("p").textContent =
    'Delete "' + title + '"? This cannot be undone.';
  overlay.classList.add("visible");
  function cleanup() {
    overlay.classList.remove("visible");
    overlay.querySelector(".cancel").removeEventListener("click", onCancel);
    overlay.querySelector(".danger").removeEventListener("click", onDelete);
  }
  function onCancel() { cleanup(); }
  function onDelete() { cleanup(); cb(); }
  overlay.querySelector(".cancel").addEventListener("click", onCancel);
  overlay.querySelector(".danger").addEventListener("click", onDelete);
}

// ---- Helpers ----

function escapeHtml(text) {
  const map = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(text).replace(/[&<>"']/g, function (c) { return map[c]; });
}

function scrollToBottom() {
  messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

async function api(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    let msg = "HTTP " + res.status;
    try { const b = await res.json(); msg = b.error || msg; } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
}

// ---- Attachment helpers ----

function formatSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function renderAttachmentTray() {
  attachmentTray.innerHTML = "";

  if (pendingAttachments.length === 0) {
    attachmentTray.style.display = "none";
    return;
  }

  attachmentTray.style.display = "flex";

  pendingAttachments.forEach(function (att, idx) {
    var chip = document.createElement("div");
    chip.className = "attach-chip";
    if (att.type === "unsupported" || (att.error && att.error !== "truncated")) {
      chip.classList.add("attach-chip-error");
    }

    var iconHtml = "";
    if (att.type === "image" && att.preview_data_url) {
      iconHtml =
        '<img src="' +
        att.preview_data_url +
        '" class="attach-thumb" alt="">';
    } else if (att.type === "unsupported" || (att.error && att.error !== "truncated")) {
      iconHtml = '<span class="attach-icon-error">&#10005;</span>';
    } else {
      iconHtml = '<span class="attach-icon">&#128196;</span>';
    }

    chip.innerHTML =
      iconHtml +
      '<span class="attach-name" title="' +
      escapeHtml(att.name) +
      '">' +
      escapeHtml(att.name) +
      "</span>" +
      '<span class="attach-size">' +
      formatSize(att.size_bytes) +
      "</span>" +
      '<button class="attach-remove" data-idx="' +
      idx +
      '" title="Remove">&times;</button>';

    attachmentTray.appendChild(chip);
  });

  attachmentTray.querySelectorAll(".attach-remove").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var idx = parseInt(this.getAttribute("data-idx"));
      pendingAttachments.splice(idx, 1);
      renderAttachmentTray();
    });
  });
}

var _uploadErrorTimer = null;

function showUploadError(msg) {
  uploadError.textContent = msg;
  uploadError.style.display = "block";
  if (_uploadErrorTimer) clearTimeout(_uploadErrorTimer);
  _uploadErrorTimer = setTimeout(function () {
    uploadError.style.display = "none";
  }, 5000);
}

// ---- Markdown + code blocks ----

function renderMarkdown(text) {
  var raw = marked.parse(text, { async: false });
  var wrapper = document.createElement("div");
  wrapper.innerHTML = raw;

  wrapper.querySelectorAll("pre").forEach(function (pre) {
    if (pre.closest(".code-block-wrapper")) return;

    var code = pre.querySelector("code");
    var langClass = code ? code.className : "";
    var lang = langClass.replace(/^language-/, "") || "text";
    var codeText = code ? code.textContent : pre.textContent;
    var langExt = langToExt(lang);

    var block = document.createElement("div");
    block.className = "code-block-wrapper";

    var header = document.createElement("div");
    header.className = "code-block-header";
    header.innerHTML =
      '<span class="code-lang">' + escapeHtml(lang) + "</span>" +
      '<div class="code-buttons">' +
        '<button class="code-btn copy-btn">' +
          '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>' +
          " Copy" +
        "</button>" +
        '<button class="code-btn download-btn">' +
          '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>' +
          " Download" +
        "</button>" +
      "</div>";

    // Copy
    header.querySelector(".copy-btn").addEventListener("click", function () {
      var btn = this;
      navigator.clipboard.writeText(codeText).then(function () {
        btn.classList.add("copied");
        btn.innerHTML =
          '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="20 6 9 17 4 12"/></svg>' +
          " Copied!";
        setTimeout(function () {
          btn.classList.remove("copied");
          btn.innerHTML =
            '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>' +
            " Copy";
        }, 2000);
      });
    });

    // Download
    header.querySelector(".download-btn").addEventListener("click", function () {
      var blob = new Blob([codeText], { type: "text/plain" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "code." + langExt;
      a.click();
      URL.revokeObjectURL(url);
    });

    // Rebuild pre with highlighted code
    var newPre = document.createElement("pre");
    var newCode = document.createElement("code");
    newCode.className = langClass;
    newCode.textContent = codeText;

    if (typeof hljs !== "undefined" && lang !== "text") {
      try {
        var result = hljs.highlight(codeText, {
          language: lang,
          ignoreIllegals: true,
        });
        newCode.innerHTML = result.value;
      } catch (_) {}
    }

    newPre.appendChild(newCode);
    block.appendChild(header);
    block.appendChild(newPre);
    pre.replaceWith(block);
  });

  return wrapper.innerHTML;
}

// ---- Message rendering ----

function appendMessage(role, content, attachments) {
  var div = document.createElement("div");
  div.className = "message message-" + role;
  var html =
    '<div class="message-role">' + (role === "assistant" ? "Assistant" : "You") + "</div>" +
    '<div class="message-content">' + renderMarkdown(content) + "</div>";

  if (attachments && attachments.length > 0) {
    html += '<div class="attach-badges">';
    attachments.forEach(function (att) {
      html +=
        '<span class="attach-badge">' +
        '<span class="attach-badge-icon">&#128206;</span>' +
        escapeHtml(att.name) +
        "</span>";
    });
    html += "</div>";
  }

  div.innerHTML = html;
  messagesEl.appendChild(div);
  scrollToBottom();
}

function renderSearchBadge(sources) {
  var container = document.createElement("div");

  var badge = document.createElement("div");
  badge.className = "search-badge";
  badge.textContent = "🔍 Searched the web";
  badge.title = "Click to show sources";

  var srcDiv = document.createElement("div");
  srcDiv.className = "search-sources";

  var ul = document.createElement("ul");
  sources.forEach(function (s) {
    var li = document.createElement("li");
    li.innerHTML =
      '<a href="' + escapeHtml(s.url) + '" target="_blank" rel="noopener">' +
        escapeHtml(s.title) +
      "</a>" +
      '<div class="source-snippet">' + escapeHtml(s.snippet || "") + "</div>";
    ul.appendChild(li);
  });
  srcDiv.appendChild(ul);

  badge.addEventListener("click", function () {
    srcDiv.classList.toggle("open");
  });

  container.appendChild(badge);
  container.appendChild(srcDiv);
  return container;
}

// ---- Chat list ----

async function loadChatList() {
  var chats = await api("/api/chats");
  renderChatList(chats);
}

function renderChatList(chats) {
  chatListEl.innerHTML = "";
  if (chats.length === 0) {
    chatListEl.innerHTML =
      '<div style="padding:16px;text-align:center;color:var(--text-muted);font-size:13px;">No conversations yet</div>';
    return;
  }
  chats.forEach(function (c) {
    var div = document.createElement("div");
    div.className =
      "chat-item" + (currentChat && currentChat.id === c.id ? " active" : "");
    div.innerHTML =
      '<span class="chat-item-title">' + escapeHtml(c.title) + "</span>" +
      '<button class="chat-item-delete" title="Delete chat">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>' +
      "</button>";
    div.querySelector(".chat-item-title").addEventListener("click", function () {
      loadChat(c.id);
    });
    div.querySelector(".chat-item-delete").addEventListener("click", function (e) {
      e.stopPropagation();
      confirmDelete(c.title, function () {
        api("/api/chats/" + c.id, { method: "DELETE" }).then(function () {
          if (currentChat && currentChat.id === c.id) {
            currentChat = null;
            showEmptyState();
          }
          loadChatList();
        });
      });
    });
    chatListEl.appendChild(div);
  });
}

// ---- Chat loading ----

async function loadChat(id) {
  var chat = await api("/api/chats/" + id);
  currentChat = chat;
  chatTitle.textContent = chat.title || "New chat";
  modelSelect.value = chat.model || "deepseek-chat";
  messagesEl.innerHTML = "";
  if (!chat.messages || chat.messages.length === 0) {
    messagesEl.innerHTML =
      '<div class="empty-state">' +
        '<h2>' + escapeHtml(chat.title) + '</h2>' +
        "<p>Send a message to start.</p>" +
      "</div>";
  } else {
    chat.messages.forEach(function (msg) {
      appendMessage(msg.role, msg.content, msg.attachments);
    });
  }
  scrollToBottom();
  loadChatList();
}

function showEmptyState() {
  chatTitle.textContent = "mydsclaude";
  messagesEl.innerHTML =
    '<div class="empty-state">' +
      "<h2>mydsclaude</h2>" +
      "<p>Select a conversation or start a new one.</p>" +
    "</div>";
}

// ---- Send message ----

async function sendMessage() {
  var text = userInput.value.trim();
  if (!text || isLoading) return;

  isLoading = true;
  sendBtn.disabled = true;
  userInput.value = "";
  userInput.style.height = "auto";

  // Create chat if none selected
  if (!currentChat) {
    var created = await api("/api/chats", { method: "POST" });
    currentChat = { id: created.id, messages: [] };
    chatTitle.textContent = "New chat";
    messagesEl.innerHTML = "";
    loadChatList();
  }

  // Remove empty state
  var empty = messagesEl.querySelector(".empty-state");
  if (empty) empty.remove();

  // Add user message to UI
  var userHtml =
    '<div class="message-role">You</div>' +
    '<div class="message-content">' + escapeHtml(text) + "</div>";

  if (pendingAttachments.length > 0) {
    userHtml += '<div class="attach-badges">';
    pendingAttachments.forEach(function (att) {
      userHtml +=
        '<span class="attach-badge">' +
        '<span class="attach-badge-icon">&#128206;</span>' +
        escapeHtml(att.name) +
        "</span>";
    });
    userHtml += "</div>";
  }

  var userDiv = document.createElement("div");
  userDiv.className = "message message-user";
  userDiv.innerHTML = userHtml;
  messagesEl.appendChild(userDiv);
  scrollToBottom();

  // Capture attachment ids for this message
  var sentAttachmentIds = pendingAttachments.map(function (a) {
    return a.attachment_id;
  });

  // Create streaming placeholder
  var streamDiv = document.createElement("div");
  streamDiv.className = "message message-assistant";
  streamDiv.innerHTML =
    '<div class="message-role">Assistant</div>' +
    '<div class="message-content" data-raw="">' +
      '<span class="loading-dots"><span></span><span></span><span></span></span>' +
    "</div>";
  messagesEl.appendChild(streamDiv);
  scrollToBottom();

  var gotFirstToken = false;
  var fullText = "";
  var contentEl = streamDiv.querySelector(".message-content");

  try {
    var resp = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversation_id: currentChat.id,
        message: text,
        model: modelSelect.value,
        force_search: forceSearch,
        attachment_ids: sentAttachmentIds,
      }),
    });

    if (!resp.ok) {
      var errData = await resp.json().catch(function () { return {}; });
      throw new Error(errData.error || "HTTP " + resp.status);
    }

    var reader = resp.body.getReader();
    var decoder = new TextDecoder();
    var buffer = "";

    while (true) {
      var step = await reader.read();
      if (step.done) break;
      buffer += decoder.decode(step.value, { stream: true });
      var lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (!line.startsWith("data: ")) continue;
        try {
          var data = JSON.parse(line.slice(6));

          if (data.type === "search_status") {
            if (data.used && data.sources && data.sources.length > 0) {
              var badgeContainer = renderSearchBadge(data.sources);
              streamDiv.insertBefore(badgeContainer, contentEl);
            }
          } else if (data.type === "token") {
            if (!gotFirstToken) {
              var dots = streamDiv.querySelector(".loading-dots");
              if (dots) dots.remove();
              gotFirstToken = true;
            }
            fullText += data.content;
            contentEl.setAttribute("data-raw", fullText);
            contentEl.innerHTML = renderMarkdown(fullText);
            scrollToBottom();
          } else if (data.type === "done") {
            // Final render
            if (fullText) {
              contentEl.innerHTML = renderMarkdown(fullText);
            }
          }
        } catch (_) {
          // skip malformed lines
        }
      }
    }
  } catch (err) {
    var dots = streamDiv.querySelector(".loading-dots");
    if (dots) dots.remove();
    contentEl.innerHTML =
      '<span style="color:var(--danger);">Error: ' +
      escapeHtml(err.message) +
      "</span>";
  }

  // Refresh from server to get saved state
  if (currentChat) {
    try {
      var updated = await api("/api/chats/" + currentChat.id);
      currentChat = updated;
      chatTitle.textContent = currentChat.title || "New chat";
    } catch (_) {}
  }

  loadChatList();
  pendingAttachments = [];
  renderAttachmentTray();
  isLoading = false;
  sendBtn.disabled = false;
  forceSearch = false;
  forceSearchBtn.classList.remove("active");
  userInput.focus();
}

// ---- Event listeners ----

newChatBtn.addEventListener("click", function () {
  currentChat = null;
  showEmptyState();
  loadChatList();
  userInput.focus();
});

sendBtn.addEventListener("click", sendMessage);

userInput.addEventListener("keydown", function (e) {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

userInput.addEventListener("input", function () {
  userInput.style.height = "auto";
  userInput.style.height = Math.min(userInput.scrollHeight, 200) + "px";
});

forceSearchBtn.addEventListener("click", function () {
  forceSearch = !forceSearch;
  forceSearchBtn.classList.toggle("active", forceSearch);
});

modelSelect.addEventListener("change", function () {
  if (currentChat) {
    currentChat.model = modelSelect.value;
  }
});

attachBtn.addEventListener("click", function () {
  fileInput.click();
});

fileInput.addEventListener("change", async function () {
  var files = fileInput.files;
  if (!files || files.length === 0) return;

  var formData = new FormData();
  for (var i = 0; i < files.length; i++) {
    formData.append("files", files[i]);
  }

  try {
    var resp = await fetch("/api/upload", {
      method: "POST",
      body: formData,
    });

    if (!resp.ok) {
      var errData = await resp.json().catch(function () { return {}; });
      throw new Error(errData.error || "Upload failed (HTTP " + resp.status + ")");
    }

    var data = await resp.json();

    data.files.forEach(function (f) {
      pendingAttachments.push({
        attachment_id: f.attachment_id,
        name: f.name,
        type: f.type,
        size_bytes: f.size_bytes,
        preview_data_url: f.preview_data_url,
        error: f.error,
      });
    });

    renderAttachmentTray();
  } catch (err) {
    showUploadError(err.message);
  } finally {
    fileInput.value = "";
  }
});

// ---- Init ----

loadChatList().then(function () {
  showEmptyState();
});
