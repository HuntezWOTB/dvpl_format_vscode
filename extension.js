"use strict";
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const codec = require("./src/dvpl-codec.js");

const CTYPE_NAMES = { 0: "NONE", 1: "LZ4", 2: "LZ4_HC" };

// ---------------------------------------------------------------------------
// Custom document
// ---------------------------------------------------------------------------
class DvplDocument {
  constructor(uri, text, ctype) {
    this.uri = uri;
    this.text = text;
    this.ctype = ctype;
    this.dirty = false;
  }
  isText() { return this.text !== null; }
}

// ---------------------------------------------------------------------------
// Custom editor provider (webview) — default editor for *.dvpl
// ---------------------------------------------------------------------------
class DvplCustomEditorProvider {
  constructor() { this._docs = new Map(); }

  async openCustomDocument(uri) {
    const key = uri.toString();
    let doc = this._docs.get(key);
    if (doc) return doc;
    const bytes = new Uint8Array(fs.readFileSync(uri.fsPath));
    let text = null, ctype = -1;
    try {
      const r = codec.dvplUnpack(bytes);
      ctype = r.ctype;
      text = Buffer.from(r.data).toString("utf8");
      if (text.includes("\uFFFD")) throw new Error("binary content"); // bad utf-8 -> binary
    } catch (e) {
      text = null;
    }
    doc = new DvplDocument(uri, text, ctype);
    this._docs.set(key, doc);
    return doc;
  }

  async resolveCustomEditor(document, panel) {
    panel.webview.options = { enableScripts: true };
    if (!document.isText()) {
      panel.webview.html = this._binaryHtml(document.uri);
      return;
    }
    panel.webview.html = this._buildHtml(document);
    panel.webview.onDidReceiveMessage(async (msg) => {
      if (msg.type === "save") await this._save(document, panel, msg.text);
    });
  }

  async _save(document, panel, newText) {
    try {
      const preserve = vscode.workspace.getConfiguration("dvpl").get("preserveCompression", true);
      let ctype = document.ctype;
      if (!preserve || ctype < 0) ctype = 2;
      const packed = codec.dvplPack(new Uint8Array(Buffer.from(newText, "utf8")), ctype);
      const tmp = document.uri.fsPath + ".dvpltmp";
      fs.writeFileSync(tmp, Buffer.from(packed));
      fs.renameSync(tmp, document.uri.fsPath);
      document.text = newText;
      document.ctype = ctype;
      panel.webview.postMessage({ type: "saved", ctype });
    } catch (e) {
      panel.webview.postMessage({ type: "saveError" });
      vscode.window.showErrorMessage("DVPL save failed: " + (e.message || e));
    }
  }

  _buildHtml(document) {
    const name = path.basename(document.uri.fsPath);
    const ctype = CTYPE_NAMES[document.ctype] || "?";
    const escaped = escapeHtml(document.text);
    return `<!DOCTYPE html><html><head><meta charset="utf-8">
<style>
  html,body{height:100%;margin:0;font-family:var(--vscode-font-family);}
  body{display:flex;flex-direction:column;}
  .bar{display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid var(--vscode-editorGroup-border);background:var(--vscode-editorWidget-background);flex-wrap:wrap;}
  .name{font-weight:600;}
  .meta{color:var(--vscode-descriptionForeground);font-size:12px;}
  button{margin-left:auto;padding:6px 16px;border:none;border-radius:4px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);cursor:pointer;}
  button:hover{background:var(--vscode-button-hoverBackground);}
  #status{font-size:12px;color:var(--vscode-descriptionForeground);}
  textarea{flex:1;resize:none;border:none;outline:none;background:transparent;color:var(--vscode-editor-foreground);
    font-family:var(--vscode-editor-font-family, Consolas, monospace);font-size:var(--vscode-editor-font-size, 13px);line-height:1.55;padding:12px 14px;white-space:pre;}
</style></head><body>
  <div class="bar">
    <span class="name">${name}</span>
    <span class="meta">DVPL · ${ctype}</span>
    <button onclick="save()">Save (Ctrl+S)</button>
    <span id="status"></span>
  </div>
  <textarea id="ed" spellcheck="false" wrap="off">${escaped}</textarea>
<script>
  const vscode = acquireVsCodeApi();
  const ed = document.getElementById("ed");
  ed.addEventListener("keydown", e => { if ((e.ctrlKey||e.metaKey) && e.key==='s') { e.preventDefault(); save(); } });
  ed.addEventListener("input", () => { const s=vscode.getState()||{}; s.dirty=true; vscode.setState(s); });
  function save(){ vscode.postMessage({type:'save', text: ed.value}); }
  window.addEventListener('message', ev => {
    const m = ev.data;
    const st = vscode.getState()||{};
    if (m.type==='saved'){ document.getElementById('status').textContent = '✓ Saved (' + m.ctype + ')'; st.dirty=false; vscode.setState(st); }
    else if (m.type==='saveError'){ document.getElementById('status').textContent = '✗ Error'; }
  });
</script></body></html>`;
  }

  _binaryHtml(uri) {
    const name = path.basename(uri.fsPath);
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  html,body{height:100%;margin:0;display:flex;align-items:center;justify-content:center;text-align:center;font-family:var(--vscode-font-family);color:var(--vscode-foreground);}
  </style></head><body><div>
  <h3>${escapeHtml(name)}</h3>
  <p>Бинарный .dvpl — открыть как текст нельзя.<br>Используйте встроенный Hex Editor (VS Code) для таких файлов.</p>
  </div></body></html>`;
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---------------------------------------------------------------------------
// activation
// ---------------------------------------------------------------------------
function activate(context) {
  const provider = new DvplCustomEditorProvider();
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider("dvpl.editor", provider, {
      webviewOptions: { enableFindWidget: true },
    })
  );

  // Open a .dvpl as text via the custom editor (fallback command).
  context.subscriptions.push(
    vscode.commands.registerCommand("dvpl.openFile", async (uri) => {
      if (!uri) return;
      const real = uri.scheme === "file" ? uri : vscode.Uri.from({ scheme: "file", authority: uri.authority, path: uri.path, query: uri.query, fragment: uri.fragment });
      if (path.extname(real.fsPath).toLowerCase() !== ".dvpl") {
        vscode.window.showWarningMessage("Not a .dvpl file: " + real.fsPath);
        return;
      }
      try {
        await vscode.commands.executeCommand("vscode.openWith", real, "dvpl.editor");
      } catch (e) {
        vscode.window.showErrorMessage("DVPL: cannot open. " + (e.message || e));
      }
    }),

    vscode.commands.registerCommand("dvpl.pack", async () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed) return;
      const uri = ed.document.uri;
      let target = uri.fsPath;
      if (!target.toLowerCase().endsWith(".dvpl")) target += ".dvpl";
      let ctype = 2;
      if (fs.existsSync(target)) {
        try { ctype = codec.dvplUnpack(new Uint8Array(fs.readFileSync(target))).ctype; } catch (_) {}
      }
      const packed = codec.dvplPack(new Uint8Array(Buffer.from(ed.document.getText(), "utf8")), ctype);
      fs.writeFileSync(target, Buffer.from(packed));
      vscode.window.showInformationMessage("DVPL: packed -> " + target + " (" + packed.length + " bytes)");
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };