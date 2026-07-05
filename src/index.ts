import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { execSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

interface OmlxConfig {
  host: string;
  port: number;
  apiKey: string;
  adminCookiePath?: string;
  omlxAppPath: string;
  pythonExePath: string;
  frameworkSitePackages: string;
  refAudio: string | undefined;
  defaultTtsModel: string;
  defaultAsrModel: string;
}

function loadConfig(): OmlxConfig {
  const settingsPath = path.join(os.homedir(), ".omlx", "settings.json");
  let apiKey = process.env.OMLX_API_KEY || "omlx";
  let host = "127.0.0.1";
  let port = 8000;

  if (fs.existsSync(settingsPath)) {
    try {
      const raw = fs.readFileSync(settingsPath, "utf-8");
      const settings = JSON.parse(raw);
      apiKey = settings.auth?.api_key || settings.api_key || apiKey;
      port = settings.server?.port || settings.port || port;
      host = settings.server?.host || settings.host || host;
    } catch (e) {
      console.error(`Failed to read ${settingsPath}: ${e}`);
    }
  }

  const appPath =
    process.env.OMLX_APP_PATH || "/Applications/oMLX.app";
  const framework = path.join(
    appPath,
    "Contents/Resources/Python/framework-mlx-base/lib/python3.11/site-packages"
  );
  const python = path.join(
    appPath,
    "Contents/Resources/Python/cpython-3.11/bin/python3"
  );

  return {
    host,
    port,
    apiKey,
    adminCookiePath: process.env.OMLX_ADMIN_COOKIE_PATH,
    omlxAppPath: appPath,
    pythonExePath: python,
    frameworkSitePackages: framework,
    refAudio: process.env.OMLX_TTS_REF_AUDIO,
    defaultTtsModel:
      process.env.OMLX_DEFAULT_TTS_MODEL ||
      "mlx-community/IndexTTS-1.5",
    defaultAsrModel:
      process.env.OMLX_DEFAULT_ASR_MODEL ||
      "mlx-community/whisper-large-v3-mlx",
  };
}

const config = loadConfig();
const baseUrl = `http://${config.host}:${config.port}`;

// ---------------------------------------------------------------------------
// Admin session helpers
// ---------------------------------------------------------------------------

let adminCookieJar: Record<string, string> | null = null;

function getAdminCookie(): string | undefined {
  if (adminCookieJar) {
    return Object.entries(adminCookieJar)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
  return undefined;
}

async function adminLogin(): Promise<void> {
  const res = await fetch(`${baseUrl}/admin/api/login`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ api_key: config.apiKey }),
  });
  if (!res.ok) {
    throw new Error(
      `Admin login failed: ${res.status} ${await res.text()}`
    );
  }
  const cookies = res.headers.getSetCookie?.() || res.headers.get("set-cookie")?.split(",") || [];
  adminCookieJar = {};
  for (const c of cookies) {
    const [nameValue] = c.split(";");
    const [name, value] = nameValue.trim().split("=");
    if (name && value) adminCookieJar[name] = value;
  }
  if (Object.keys(adminCookieJar).length === 0) {
    throw new Error("Admin login did not return session cookie");
  }
}

async function adminJson(method: string, endpoint: string): Promise<any> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.apiKey}`,
    "Content-Type": "application/json",
  };
  const cookie = getAdminCookie();
  if (cookie) headers["Cookie"] = cookie;
  const res = await fetch(`${baseUrl}${endpoint}`, { method, headers });
  if (!res.ok) {
    throw new Error(`Admin ${method} ${endpoint} failed: ${res.status} ${await res.text()}`);
  }
  return res.json();
}

async function ensureAdminSession(): Promise<void> {
  if (!adminCookieJar) await adminLogin();
}

async function reloadModels(): Promise<any> {
  await ensureAdminSession();
  return adminJson("POST", "/admin/api/reload");
}

async function loadModel(modelId: string): Promise<any> {
  await ensureAdminSession();
  return adminJson("POST", `/admin/api/models/${modelId}/load`);
}

async function unloadModel(modelId: string): Promise<any> {
  await ensureAdminSession();
  return adminJson("POST", `/admin/api/models/${modelId}/unload`);
}

// ---------------------------------------------------------------------------
// TTS via bundled mlx_audio
// ---------------------------------------------------------------------------

async function runTtsLocal(options: {
  text: string;
  model: string;
  refAudio: string | undefined;
  langCode?: string;
  outputDir?: string;
  filePrefix?: string;
}): Promise<{ filePath: string; filePrefix: string }> {
  const modelDir = path.join(os.homedir(), ".omlx/models", options.model);
  if (!fs.existsSync(modelDir)) {
    throw new Error(`TTS model not found at ${modelDir}`);
  }

  const refAudio = options.refAudio || config.refAudio;
  if (!refAudio) {
    throw new Error(
      "TTS requires a reference audio. Set OMLX_TTS_REF_AUDIO or pass refAudio."
    );
  }
  if (!fs.existsSync(refAudio)) {
    throw new Error(`Reference audio not found: ${refAudio}`);
  }

  const outputDir = options.outputDir || os.tmpdir();
  fs.mkdirSync(outputDir, { recursive: true });
  const filePrefix = options.filePrefix || `omlx_tts_${Date.now()}`;

  const env = {
    ...process.env,
    PYTHONPATH: `${config.omlxAppPath}/Contents/Resources:${config.frameworkSitePackages}`,
  };

  const args = [
    "-m",
    "mlx_audio.tts.generate",
    "--model",
    modelDir,
    "--text",
    options.text,
    "--ref_audio",
    refAudio,
    "--lang_code",
    options.langCode || "zh",
    "--stream",
    "--save",
    "--output_path",
    outputDir,
    "--file_prefix",
    filePrefix,
  ];

  const output = execSync(`${config.pythonExePath} ${args.map((a) => `"${a}"`).join(" ")}`, {
    env,
    encoding: "utf-8",
    cwd: outputDir,
  });

  // Find the generated file by prefix
  const generated = fs
    .readdirSync(outputDir)
    .filter((f) => f.startsWith(filePrefix) && f.endsWith(".wav"))
    .map((f) => path.join(outputDir, f));

  if (generated.length === 0) {
    throw new Error(`TTS did not produce a WAV file. Output:\n${output}`);
  }

  return { filePath: generated[0], filePrefix };
}

// ---------------------------------------------------------------------------
// ASR via oMLX server
// ---------------------------------------------------------------------------

async function runAsr(options: {
  audioPath: string;
  model: string;
  language?: string;
  wordTimestamps?: boolean;
}): Promise<any> {
  if (!fs.existsSync(options.audioPath)) {
    throw new Error(`Audio file not found: ${options.audioPath}`);
  }

  await ensureAdminSession();
  await loadModel(options.model);

  const form = new FormData();
  const buffer = fs.readFileSync(options.audioPath);
  const blob = new Blob([buffer]);
  form.append("file", blob, path.basename(options.audioPath));
  form.append("model", options.model);
  if (options.language) form.append("language", options.language);
  if (options.wordTimestamps) form.append("word_timestamps", "true");

  const res = await fetch(`${baseUrl}/v1/audio/transcriptions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: form,
  });

  if (!res.ok) {
    throw new Error(`ASR failed: ${res.status} ${await res.text()}`);
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// MCP Server
// ---------------------------------------------------------------------------

const tools: Tool[] = [
  {
    name: "omlx_asr",
    description:
      "Transcribe audio to text using an oMLX Whisper model. Requires oMLX server to be running.",
    inputSchema: {
      type: "object",
      properties: {
        audio_path: {
          type: "string",
          description: "Absolute path to the audio file (WAV, MP3, M4A, etc.)",
        },
        model: {
          type: "string",
          description: "oMLX ASR model ID, e.g. mlx-community/whisper-large-v3-mlx",
          default: config.defaultAsrModel,
        },
        language: {
          type: "string",
          description: "Language code (e.g. en, zh, fr).",
        },
        word_timestamps: {
          type: "boolean",
          description: "Return per-word timestamps.",
          default: false,
        },
      },
      required: ["audio_path"],
    },
  },
  {
    name: "omlx_tts",
    description:
      "Synthesize speech from text using an oMLX TTS model (e.g. IndexTTS-1.5). Requires oMLX app and a reference audio sample.",
    inputSchema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description: "Text to synthesize.",
        },
        model: {
          type: "string",
          description: "oMLX TTS model ID, e.g. mlx-community/IndexTTS-1.5",
          default: config.defaultTtsModel,
        },
        ref_audio: {
          type: "string",
          description:
            "Absolute path to a reference speaker audio sample (clones the voice).",
        },
        lang_code: {
          type: "string",
          description: "Language code of the text (e.g. zh, en).",
          default: "zh",
        },
        output_dir: {
          type: "string",
          description: "Directory to write the generated WAV file.",
          default: os.tmpdir(),
        },
        file_prefix: {
          type: "string",
          description: "Prefix for the generated WAV filename.",
        },
      },
      required: ["text"],
    },
  },
  {
    name: "omlx_reload_models",
    description:
      "Rediscover models from the oMLX model directory and reload the pool. Requires admin session.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "omlx_load_model",
    description: "Pre-load a specific oMLX model into memory.",
    inputSchema: {
      type: "object",
      properties: {
        model_id: {
          type: "string",
          description: "Model ID to load, e.g. mlx-community/whisper-large-v3-mlx",
        },
      },
      required: ["model_id"],
    },
  },
  {
    name: "omlx_unload_model",
    description: "Unload a specific oMLX model from memory.",
    inputSchema: {
      type: "object",
      properties: {
        model_id: {
          type: "string",
          description: "Model ID to unload.",
        },
      },
      required: ["model_id"],
    },
  },
];

const server = new Server(
  {
    name: "mcp-omlx",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools,
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case "omlx_asr": {
        const asrArgs = args as {
          audio_path: string;
          model?: string;
          language?: string;
          word_timestamps?: boolean;
        };
        const result = await runAsr({
          audioPath: asrArgs.audio_path,
          model: asrArgs.model || config.defaultAsrModel,
          language: asrArgs.language,
          wordTimestamps: asrArgs.word_timestamps || false,
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }
      case "omlx_tts": {
        const ttsArgs = args as {
          text: string;
          model?: string;
          ref_audio?: string;
          lang_code?: string;
          output_dir?: string;
          file_prefix?: string;
        };
        const { filePath } = await runTtsLocal({
          text: ttsArgs.text,
          model: ttsArgs.model || config.defaultTtsModel,
          refAudio: ttsArgs.ref_audio || config.refAudio,
          langCode: ttsArgs.lang_code || "zh",
          outputDir: ttsArgs.output_dir || os.tmpdir(),
          filePrefix: ttsArgs.file_prefix,
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ file_path: filePath }, null, 2),
            },
          ],
        };
      }
      case "omlx_reload_models": {
        const result = await reloadModels();
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }
      case "omlx_load_model": {
        const { model_id } = args as { model_id: string };
        const result = await loadModel(model_id);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }
      case "omlx_unload_model": {
        const { model_id } = args as { model_id: string };
        const result = await unloadModel(model_id);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (err) {
    return {
      content: [
        {
          type: "text",
          text: `Error: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
      isError: true,
    };
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Keep alive
  await new Promise(() => {});
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
