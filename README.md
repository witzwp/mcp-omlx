# oMLX MCP Server

An MCP (Model Context Protocol) server that exposes oMLX local TTS/ASR capabilities as standard tools.

## Tools

| Tool | Description |
|------|-------------|
| `omlx_tts` | Synthesize speech from text using an oMLX TTS model (e.g. `IndexTTS-1.5`). |
| `omlx_asr` | Transcribe audio to text using an oMLX Whisper model. |
| `omlx_load_model` | Pre-load a model into oMLX memory. |
| `omlx_unload_model` | Unload a model from oMLX memory. |
| `omlx_reload_models` | Rediscover models from the oMLX model directory. |

## Requirements

- macOS with Apple Silicon
- [oMLX](https://getomlx.com/) app installed at `/Applications/oMLX.app`
- oMLX server running on `127.0.0.1:8000` (or configured port)
- Node.js 18+

## Configuration

The server reads from `~/.omlx/settings.json` for the API key and port. You can override via environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `OMLX_API_KEY` | from `~/.omlx/settings.json` | API key for the server |
| `OMLX_HOST` | `127.0.0.1` | oMLX server host |
| `OMLX_PORT` | `8000` | oMLX server port |
| `OMLX_APP_PATH` | `/Applications/oMLX.app` | Path to the oMLX app bundle |
| `OMLX_TTS_REF_AUDIO` | — | Path to a default reference speaker audio for TTS |
| `OMLX_DEFAULT_TTS_MODEL` | `mlx-community/IndexTTS-1.5` | Default TTS model ID |
| `OMLX_DEFAULT_ASR_MODEL` | `mlx-community/whisper-large-v3-mlx` | Default ASR model ID |

## Install

```bash
npm install -g @witzwp/mcp-omlx
```

Or run from source:

```bash
git clone https://github.com/witzwp/mcp-omlx.git
cd mcp-omlx
npm install
npm run build
node dist/index.js
```

## Usage with Claude / Hermes / any MCP client

Add the server to your MCP client config:

```json
{
  "mcpServers": {
    "omlx": {
      "command": "npx",
      "args": ["-y", "@witzwp/mcp-omlx"],
      "env": {
        "OMLX_TTS_REF_AUDIO": "/path/to/your/reference.wav"
      }
    }
  }
}
```

Or use the absolute path if installed locally:

```json
{
  "mcpServers": {
    "omlx": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-omlx/dist/index.js"]
    }
  }
}
```

## Example tool calls

### ASR

```json
{
  "audio_path": "/Users/wizhang/Downloads/sample.wav",
  "model": "mlx-community/whisper-large-v3-mlx",
  "language": "en",
  "word_timestamps": false
}
```

### TTS

```json
{
  "text": "你好，这是一个本地语音合成测试。",
  "model": "mlx-community/IndexTTS-1.5",
  "ref_audio": "/Users/wizhang/reference.wav",
  "lang_code": "zh",
  "output_dir": "/Users/wizhang/Desktop",
  "file_prefix": "tts_test"
}
```

Returns:

```json
{
  "file_path": "/Users/wizhang/Desktop/tts_test_xxx.wav"
}
```

## License

MIT
