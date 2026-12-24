# Majed

A voice assistant for events. Guests press the mic and talk. A 3D face listens, thinks and answers out loud. When someone shares their contact details, Majed saves them to a searchable dashboard for the organiser.

The language model and the voice both run on your own computer. You can also point either one at any OpenAI-compatible API.

![Majed answering a guest out loud](docs/store/01-talk.png)

| | |
|---|---|
| ![Listening, thinking and speaking states](docs/store/02-states.png) | ![Majed answering in Arabic](docs/store/03-arabic.png) |
| ![Saved contacts table](docs/store/04-contacts.png) | ![Event analytics](docs/store/05-analytics.png) |
| ![Local model settings](docs/store/06-local.png) | ![Light and dark themes](docs/store/07-light-dark.png) |

## Quick start

### Windows

You need [winget](https://learn.microsoft.com/windows/package-manager/winget/). Installing `llama-cpp-python` may compile it from source, which needs the [Visual Studio C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/).

```powershell
git clone <repo-url> majed
cd majed
powershell -ExecutionPolicy Bypass -File .\setup.ps1
.\run.ps1
```

`setup.ps1` installs Python 3.12, Node, ffmpeg and llama.cpp if they are missing, then creates `.venv`, `Backend\.env` and the database. If it installed any of those tools, open a new terminal before running `run.ps1`.

To stop, close the three windows that `run.ps1` opened.

### macOS (Apple Silicon)

You need [Homebrew](https://brew.sh).

```bash
git clone <repo-url> majed
cd majed
./setup.sh
./run.sh
```

Press Ctrl+C to stop everything.

### First run

1. Wait for the models to download from Hugging Face. They add up to about 7.5 GB, and this only happens once.
2. Open <http://localhost:5173/dev> and switch **LLM API Connection** to **Local Gemma 4**. A fresh database points at a remote API with no model selected, so Majed can't answer until you do this or enter your own API details.
3. Open <http://localhost:5173>, allow the microphone, and press the mic button. Press it again to send.

## Pages

| Address | What it is for |
|---|---|
| `localhost:5173` | The assistant |
| `localhost:5173/admin` | Contacts and event statistics |
| `localhost:5173/dev` | Model, voice and system prompt settings |
| `localhost:8000/admin` | Django admin, for editing records. Create a login with `python Backend/manage.py createsuperuser` |

## Before you put it online

Majed is built to run on one trusted computer. The `/admin` and `/dev` pages, and the API behind them, **have no login**. Anyone who can reach the server can read saved contacts and API keys. Add authentication, set `DJANGO_SECRET_KEY`, and set `DJANGO_DEBUG=False` before exposing it to a network.

Majed saves the text of its replies and any contact details a guest gives. It does not save the guest's audio. The **Consent** column is not filled in by the conversation. It stays "no" until you change it in Django admin.

## Configuration

`run.ps1` and `run.sh` load `Backend/.env`. See [`Backend/.env.example`](Backend/.env.example) for the common settings. Anything saved on the `/dev` page takes priority over the matching `LLM_*` setting.

| Variable | Default | Purpose |
|---|---|---|
| `TTS_DEVICE` | `cpu` (Windows), `mps` (macOS) | Where the voice model runs. Use `cuda:0` for NVIDIA. On a Mac, use `cpu` if the audio fails. |
| `TTS_GPU_LAYERS` | `0` on Windows | Voice model layers moved to the GPU. `-1` means all. |
| `TTS_VOICE` | unset | A voice from [`voices.py`](Backend/main/core/voices.py), such as `demo_female_1`, `Najdi` or `EGY`. When unset, the voice is cloned from `Backend/assets/reference.wav`. |
| `LLAMA_MODEL` | `unsloth/gemma-4-E2B-it-qat-GGUF:UD-Q4_K_XL` | Model that llama.cpp downloads and serves. Set it in your shell before running. |

To add your own voice, see [`Backend/assets/README.md`](Backend/assets/README.md).

## How it works

```
browser (React, three.js)            :5173
   │  recorded audio over WebSocket
   ▼
Django + Channels                    :8000 ──► SQLite (replies, contacts, settings)
   │  audio + history                  │  reply text
   ▼                                   ▼
llama.cpp, Gemma 4                   Audar-TTS + NeuCodec
:8080                                (runs inside Django)
```

Gemma hears the recording directly, so there is no separate speech-to-text step. It saves contacts by calling a `save_contact_info` tool.

```
Backend/
  Backend/          Django project settings
  main/             API, models, tests
  main/core/        LLM, voice, WebSocket and analytics code
  assets/           reference voices
frontend/src/       assistant, admin and dev pages
docs/               store images, backend sync guide
```

## Development

```bash
python Backend/manage.py test main       # backend tests, inside .venv
npm --prefix frontend run build          # type-check and build
npm --prefix frontend run lint
```

## Credits

- Voice: [Audar-TTS-V1-Flash](https://huggingface.co/audarai/Audar-TTS-V1-Flash) and [NeuCodec](https://huggingface.co/neuphonic/neucodec)
- Language model: [Gemma 4 E2B, quantised by Unsloth](https://huggingface.co/unsloth/gemma-4-E2B-it-qat-GGUF), served by [llama.cpp](https://github.com/ggml-org/llama.cpp)
- Face model: `facecap.glb` from the [three.js examples](https://threejs.org/examples/#webgl_morphtargets_face)
- Reference voices: sources are listed in [`Backend/assets/voices/README.md`](Backend/assets/voices/README.md)

Models, voices and the face model keep their own licences.
