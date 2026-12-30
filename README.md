# CivicLens

CivicLens is a live camera monitor for traffic and civic activity in Golaghat district, Assam. It streams a webcam or phone camera through computer vision models, draws what it finds on the video, and describes the scene aloud in English, Hindi or Assamese.

The camera wall has six displays. Only **Dhansiri ghat** has a live source, which is the camera of the device you open the app on. The other five (Mission Road, Circle Office, Debraj Roy College, Dergaon bazaar, Bokakhat chariali) are empty slots.

## Features

- **Two scene modes.** Everyday reports people, animals and objects. Traffic adds vehicles, helmets, number plates and rickshaws.
- **Traffic alerts.** Riders without a helmet, three people on one bike, and overcrowded e-rickshaws (more than five people inside one e-rickshaw box).
- **Spoken commentary.** Uses Gemini text-to-speech when a key is set, and the browser's own voice otherwise.
- **Text reading.** Reads aloud a page, card or sign held in view.
- **Wrong marks.** Tap **Wrong** on a detection to drop it from the commentary and record the mistake.
- **Saved sessions.** Each camera run keeps its transcript, wrong marks and GPS position in the browser, and downloads as JSON.
- **Camera controls.** Front and back switching, rotation, full view, resolution and frame rate.
- **Custom workflows.** Run your own Roboflow workflow in place of the built-in one.

### Known limits

- Number plates are detected as boxes. There is no dedicated plate reader.
- Speed is not detected.
- Passengers hidden from the camera are not counted, so some overcrowded e-rickshaws are missed.

## Quick start

You need Node.js (24 matches production; Vite 5 needs 18, or 20 and later), a [Roboflow API key](https://app.roboflow.com/settings/api), and a camera.

```bash
git clone https://github.com/ea-shan/civiclens-security.git
cd civiclens-security
npm ci
cp .env.example .env
```

Set `ROBOFLOW_API_KEY` in `.env`, then start the app:

```bash
npm run dev
```

Open <http://localhost:3000> and allow camera access. Location access is optional and adds coordinates to sessions.

Browsers only allow camera access on `localhost` or over HTTPS, so opening `http://<your-ip>:3000` on a phone will not work.

## Using the app

1. Press **Start Camera**. The first frames take a few seconds while the models load.
2. Select the **Dhansiri ghat** tile to open the large view, which has the detections, commentary, transcript and saved sessions.
3. Set **Scene** to **Traffic** if the camera faces a road. The default is Everyday.
4. Choose the commentary language.
5. Press **Stop** to end the session.

Scene commentary is spoken and added to the transcript only while the large view is open and the voice is on.

## Environment variables

The server reads these from `.env` locally, or from the host's environment in production.

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `ROBOFLOW_API_KEY` | Yes | none | Runs the vision models |
| `ROBOFLOW_SERVER_URL` | No | Roboflow's hosted server | Uses a different inference server |
| `GEMINI_API_KEY` | No | none | Turns on the Gemini voice. [Get a key](https://aistudio.google.com/apikey) |
| `GEMINI_TTS_MODEL` | No | `gemini-3.8-flash-tts` | First speech model to try |
| `GEMINI_VOICE` | No | `Kore` | Gemini voice name |
| `PORT` | No | `3000` | Server port |
| `NODE_ENV` | No | unset | `production` serves the built files in `public/`. `npm start` sets it for you |

If a Gemini model is out of quota or unavailable, the server tries `gemini-3.8-flash-lite-tts` and then `gemini-2.5-flash-preview-tts`. If all of them fail, English and Hindi fall back to the browser voice. Assamese stays silent unless the device has an Assamese voice.

## Production build

```bash
npm run build
npm start
```

`npm run build` writes the front end to `public/`, and `npm start` serves it. `npm start` uses Unix syntax to set `NODE_ENV`, so on Windows run it from WSL or Git Bash with `NODE_ENV=production node server.js`.

## Deploy to Wasmer

The [`Anybuild`](Anybuild) file holds the Wasmer build settings: Node 24, npm 11, `npm run build`, then `NODE_ENV=production node server.js`.

1. In the Wasmer dashboard, open your app and go to **Settings → Git**. [Connect the GitHub repository](https://docs.wasmer.io/edge/git/wasmer-for-github) and choose the deployment branch.
2. Go to **Settings → Secrets** and add `ROBOFLOW_API_KEY`, plus `GEMINI_API_KEY` if you want the Gemini voice.
3. Push to the deployment branch. Each push creates a deployment.
4. Open `/api/health` on the deployed site and check that `apiKeyConfigured` is `true`.

Secrets take effect on the [next deployment](https://wasmer.io/posts/securing-the-edge-introducing-secrets-in-wasmer-edge), so redeploy after changing one.

Leave the install command in the Wasmer dashboard empty. A custom one replaces the install step in `Anybuild`, and the build then cannot find `package.json`.

## How it works

```
                 setup requests                API keys added
┌───────────┐  ──────────────────►  ┌────────────────┐  ──────►  Roboflow
│  Browser  │                       │ Express server │
└───────────┘  ◄──────────────────  └────────────────┘  ──────►  Gemini TTS
      ▲
      │          live video and detections over WebRTC
      └───────────────────────────────────────────────────────►  Roboflow
```

The server sets up the connection so that the API keys never reach the browser. After that, video travels between the browser and Roboflow over WebRTC.

| Path | Contents |
| --- | --- |
| `server.js` | API routes, Gemini speech, static files |
| `src/index.html` | Page markup and styles |
| `src/app.js` | Camera, Roboflow workflow, voice playback, UI |
| `src/briefing.js` | Turns detections into cards and sentences in three languages |
| `src/sessions.js` | Saves sessions in the browser |

### API

| Endpoint | Purpose |
| --- | --- |
| `POST /api/init-webrtc` | Starts a Roboflow stream |
| `GET /api/turn-config` | Returns TURN servers for restrictive networks |
| `POST /api/voice` | Turns up to 600 characters into speech. `lang` is `en`, `hi` or `as` |
| `GET /api/health` | Shows whether the server is up and which keys are set |

### Checks

There is no test suite. Two modules have built-in checks:

```bash
node src/briefing.js
node src/sessions.js
```

They print `briefing ok` and `sessions ok`.

## Privacy and security

- Camera video is sent to Roboflow for processing. Commentary text, including any text read from the camera, is sent to Google when the Gemini voice is on.
- Sessions stay in the browser's local storage, which keeps the latest 20. Downloaded session files can contain GPS coordinates.
- The API routes have no login and accept requests from any website, so anyone who can reach the server can use your Roboflow and Gemini quota. Add access control before sharing a public URL widely.
- The voice limit of 30 requests a minute is shared by all visitors.

## Models and credits

The built-in workflow uses `rfdetr-nano` for general objects and OCR for text, plus these Roboflow Universe models, licensed CC BY 4.0:

| Detects | Model | Validation mAP |
| --- | --- | --- |
| Helmets and number plates | [Helmet and no-helmet rider detection](https://universe.roboflow.com/gw-khadatkar-and-sv-wasule/helmet-and-no-helmet-rider-detection) | 97.3% |
| Three riders on a bike | [Triple riding](https://universe.roboflow.com/suseendrakumars-workspace/triple-riding-model) | 94.9% |
| E-rickshaws | [E-rickshaw detection](https://universe.roboflow.com/vit-hih6y/e-rickshaw-detection-yfgdc) | 97.5% |
| Auto rickshaws | [Auto rickshaw](https://universe.roboflow.com/autorickshaw-detection/auto-rickshaw-9fpsm) | 85.1% |

The scores are for the model versions pinned in `src/app.js`. The helmet model has a newer version (6) on Roboflow with a different score.

CivicLens started from Roboflow's inferencejs WebRTC sample app and uses the [`@roboflow/inference-sdk`](https://www.npmjs.com/package/@roboflow/inference-sdk) package.
