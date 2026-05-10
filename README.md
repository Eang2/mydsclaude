# mydsclaude

A local chat interface that looks like Claude.ai, powered by the DeepSeek API.

## Setup

### 1. Install Python 3.12

Download from https://www.python.org/downloads/ if you don't have it.

### 2. Set your API key

```powershell
# In PowerShell:
[Environment]::SetEnvironmentVariable("DEEPSEEK_API_KEY", "sk-your-key-here", "User")
```

Close and reopen your terminal after setting the variable.

### 3. Install dependencies

```powershell
cd C:\Users\User\Desktop\mydsclaude
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
```

### 4. Run it

Double-click `mydsclaude.bat`, or from PowerShell:

```powershell
.\mydsclaude.bat
```

The browser opens to http://localhost:5000.

## Making it a global command

To type `mydsclaude` from any PowerShell window:

### Option A — Add the project folder to PATH

1. Press **Win**, type "environment variables", and open **Edit environment variables**
2. Under **User variables**, select `Path` → **Edit** → **New**
3. Paste: `C:\Users\User\Desktop\mydsclaude`
4. Click **OK** and restart your terminal

Now you can type `mydsclaude.bat` (or just `mydsclaude`) from anywhere.

### Option B — Add a PowerShell profile function

Add this to your PowerShell profile (`notepad $PROFILE`):

```powershell
function mydsclaude { & "C:\Users\User\Desktop\mydsclaude\mydsclaude.bat" }
```

Reload your profile with `. $PROFILE` and then just type `mydsclaude`.

## How it works

- **Backend**: Flask server handling chat CRUD and streaming responses via Server-Sent Events
- **Frontend**: Plain HTML + CSS + vanilla JavaScript, no build step
- **Storage**: One JSON file per conversation in the `chats/` folder
- **Streaming**: Responses appear token-by-token as DeepSeek generates them
- **Markdown**: Formatted with marked.js, code highlighted with highlight.js

## Models

- `deepseek-chat` — Fast general-purpose chat (default)
- `deepseek-reasoner` — Reasoning model for complex tasks
