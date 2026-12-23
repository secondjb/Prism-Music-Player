# Smart Match Setup

Smart Match adds local semantic search to **Ray Curator** using `sentence-transformers/all-MiniLM-L6-v2` (INT8, ~33 MB). Nothing is bundled in the installer or repository.

## One-Click Install

Open **Settings → Ray Curator → Smart Match → Download Model**.

Prism downloads the three files over HTTPS, verifies their SHA-256 digests, installs them to `%APPDATA%\com.prism.musicplayer\models\`, and builds your local embedding index.

| File | Size | Source | License |
| --- | --- | --- | --- |
| `all-MiniLM-L6-v2.onnx` | 21.91 MB | [Hugging Face](https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/onnx/model_quantized.onnx) | Apache-2.0 |
| `tokenizer.json` | 0.44 MB | [Hugging Face](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/main/tokenizer.json) | Apache-2.0 |
| `onnxruntime.dll` | 11.03 MB | [ONNX Runtime v1.20.1 (`win-x64`)](https://github.com/microsoft/onnxruntime/releases/download/v1.20.1/onnxruntime-win-x64-1.20.1.zip) | MIT |

## SHA-256 Digests

```text
all-MiniLM-L6-v2.onnx  afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1
tokenizer.json         be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037
onnxruntime.dll        4cb41e89b8bf30578e1dd95e9c40292d61974a4bfcd666409302c4f0c5aa8ce0
```

## Manual Install

1. Download the three files above (extract `onnxruntime.dll` from the zip).
2. Place them in `%APPDATA%\com.prism.musicplayer\models\`.
3. Verify hashes with `Get-FileHash <file> -Algorithm SHA256`.
4. Open **Settings → Ray Curator** and click **Rebuild Index**.

## Maintenance

- **After tagging new tracks:** Click **Rebuild Index** in **Settings → Ray Curator**.
- **Uninstall:** Click **Delete Model**. If Windows locks `onnxruntime.dll`, it is removed on the next restart.
