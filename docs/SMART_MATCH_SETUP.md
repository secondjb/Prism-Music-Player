# Smart Match (ONNX) Setup

Smart Match adds local semantic search to Chat DJ using `sentence-transformers/all-MiniLM-L6-v2` (INT8 quantized, ~33 MB total). Nothing is bundled in the Prism installer or repository.

## One-Click Install (Recommended)

Open **Settings → Chat → Smart Match → Download Model**.

Prism downloads the 3 files directly from official upstream sources over HTTPS, verifies each file's **SHA-256** digest before installing it into `%APPDATA%\com.prism.musicplayer\models\`, and builds your local track embedding index:

| File | Size | Source | License |
| --- | --- | --- | --- |
| `all-MiniLM-L6-v2.onnx` | 21.91 MB | [Hugging Face (`Xenova/all-MiniLM-L6-v2`)](https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/onnx/model_quantized.onnx) | Apache-2.0 |
| `tokenizer.json` | 0.44 MB | [Hugging Face (`sentence-transformers/all-MiniLM-L6-v2`)](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/main/tokenizer.json) | Apache-2.0 |
| `onnxruntime.dll` | 11.03 MB | [Microsoft ONNX Runtime v1.20.1 (`win-x64`)](https://github.com/microsoft/onnxruntime/releases/download/v1.20.1/onnxruntime-win-x64-1.20.1.zip) | MIT |

## Pinned SHA-256 Digests

```text
all-MiniLM-L6-v2.onnx  afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1
tokenizer.json         be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037
onnxruntime.dll        4cb41e89b8bf30578e1dd95e9c40292d61974a4bfcd666409302c4f0c5aa8ce0
```

## Manual / Offline Install

1. Download the three files from the links above (extract only `onnxruntime.dll` from the Microsoft zip archive).
2. Place them in `%APPDATA%\com.prism.musicplayer\models\`.
3. Confirm the SHA-256 hashes match the table above (`Get-FileHash <file> -Algorithm SHA256` in PowerShell).
4. In Prism, open **Settings → Chat** and click **Rebuild Index**.

## After Tagging More Tracks

Click **Rebuild Index** in **Settings → Chat** whenever you curate new songs so their updated English `vibe_summary` descriptions are embedded.

## Removing the Model

Click **Delete Model** in **Settings → Chat**. If Windows holds a lock on `onnxruntime.dll` while Prism is running, it is scheduled for cleanup on the next restart.
