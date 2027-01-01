# CivicLens

CivicLens by **AgentiQ Technologies** is a live control room for traffic and civic safety in Golaghat district, Assam. It runs a phone, webcam or fixed camera through computer vision models, scores the scene, raises alerts, and lets operators hand incidents to police, ambulance, fire and other services.

## Features

- **Helmetless riders, zoomed in.** Each motorcycle is cut out of the full-size picture, enlarged and checked again for bare heads. Every alert is tied to one tracked motorcycle.
- **Number plates, checked by people.** Each vehicle is enlarged to find its plate, which is read over several frames. A plate shows as a machine reading only when at least 5 clear frames agree. Otherwise it says unreadable. An operator confirms or corrects it from the enlarged picture.
- **Live detection with scores.** RF-DETR and five specialist models find road users, helmets, number plates, e-rickshaws, auto rickshaws and triple riding. Each object is tracked, and its class is settled by vote across frames.
- **Traffic density and risk.** Both run from 0 to 100, and the dashboard shows what makes up the risk score.
- **Alerts backed by evidence.** An alert needs a steady detection over several frames. It opens an incident with a picture, score and location.
- **Dispatch.** Operators acknowledge, dispatch, resolve or dismiss. An alert that nobody acknowledges in time escalates. [Nothing is sent to an agency by default](#alerts-and-dispatch).
- **AI scene check.** On request, Gemini looks at one still for accidents, fire, flooding and similar hazards. An operator decides whether to open an incident.
- **Map.** Sites, live cameras and open incidents on Google Maps with live traffic, or OpenStreetMap without a key.
- **Camera wall.** Any signed-in device can put a site live, and every other screen sees it.
- **Announcements** in English, Hindi and Assamese, in the same voice as the chat agent's live conversation. They describe the scene and name only violations confirmed over several frames. Without Gemini, the browser's voice reads a plainer version.
- **Accounts.** Viewers watch, operators run cameras and incidents, admins also edit sites.
- **Privacy view.** Blurs people and vehicles in the picture.

### Known limits

- Accuracy has not been measured on Golaghat roads. Test each site, then adjust the thresholds in `server/workflow.js` and the rules in `src/scene.js`.
- The density and risk weights are planning values chosen for CivicLens. They are not an official traffic measure.
- Speed is not detected. Passengers hidden from the camera are not counted.
- A machine plate reading is unverified. Do not use one as proof on its own. Only plates a person has checked are sent with a dispatch, and plates are never spoken or given to the chat agent.
- Zooming in cannot add detail the camera did not capture. Plates narrower than about 70 pixels are rarely readable, so use 1080p and aim a camera where vehicles slow down.
- Dhansiri ghat, Mission Road, Dergaon bazaar and Bokakhat chariali have approximate map pins. An admin can set the real spot on the Map page.

## Quick start

You need Node.js 22.12 or later (production uses 24), a [Roboflow API key](https://app.roboflow.com/settings/api) and a camera.

```bash
git clone https://github.com/ea-shan/civiclens-security.git
cd civiclens-security
npm ci
cp .env.example .env    # then set ROBOFLOW_API_KEY
npm run dev
```

Open <http://localhost:3000>. In development with no accounts set, everyone has admin access. Browsers only allow the camera on `localhost` or over HTTPS.

## Accounts

Production requires sign-in. Accounts live in PostgreSQL when `DB_HOST` is set. `CIVICLENS_USERS` is only needed to seed the first admin, or when there is no database. **Until an account exists, nobody can sign in to a production server.**

```bash
npm run add-user -- asha admin
```

It asks for a password and prints an entry. Put it in `CIVICLENS_USERS`, with commas between people. Keep the quotes in a `.env` file, and leave them out in a hosting dashboard. Also set `SESSION_SECRET` to a long random value, for example from `openssl rand -hex 32`. Changing someone's password ends their sessions.

## Third-party cameras

CivicLens can run inference on a Hikvision or other RTSP camera, not only this device's webcam. The Hik-Connect or Hikvision phone app cannot be used as the video source. The camera itself must expose RTSP.

1. Put the camera on the same network as the inference server, or give it a public address Roboflow can reach. A private `192.168...` address works only when `ROBOFLOW_SERVER_URL` points at a local inference server on that network.
2. In the camera web page, enable RTSP. Default port is `554`.
3. Create a dedicated camera user. Do not reuse the admin password if you can avoid it.
4. Find the camera IP in the camera web page, SADP, or the Hikvision app device information.
5. Build the address. Hikvision channel 1 main stream is `rtsp://USER:PASSWORD@CAMERA_IP:554/Streaming/Channels/101`. The lighter sub-stream is `.../102`. On an NVR, channel 3 sub-stream is `.../302`.
6. Sign in to CivicLens as admin. Open **Settings → Third-party cameras**, pick the site, paste the address, and save.
7. Open **Operations**, choose that site, set **Settings → Camera → Source** to **Fixed camera at the site**, then start the camera. Detections, scores and alerts run on that feed.

The browser never receives the camera password. **Settings → Raw inference data** and the live detections panel show what the models found.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `ROBOFLOW_API_KEY` | none | Runs the vision models. Cameras cannot start without it |
| `ROBOFLOW_PLAN` | `webrtc-gpu-small` | Roboflow GPU size for streams |
| `ROBOFLOW_SERVER_URL` | Roboflow's hosted server | Uses another inference server |
| `CIVICLENS_USERS` | none | Seed accounts. Optional in production once PostgreSQL has users |
| `SESSION_SECRET` | random at each start | Signs session cookies. Required in production, or a restart signs everyone out |
| `GOOGLE_MAPS_API_KEY` | none | Google Maps with live traffic |
| `GOOGLE_MAPS_MAP_ID` | Google's demo ID | Your own map style |
| `GEMINI_API_KEY` | none | Scene check and Gemini voice |
| `GEMINI_VISION_MODEL`, `GEMINI_TTS_MODEL`, `GEMINI_VOICE` | `gemini-3.8-flash`, `gemini-3.8-flash-tts`, `Fola` | Gemini models and announcement voice. `Fola` is the voice of the chat agent's live conversation |
| `DATA_DIR` | `./data` | Evidence pictures, and JSON storage when PostgreSQL is not set |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USERNAME`, `DB_PASSWORD` | none | PostgreSQL for sites, incidents, sessions, inferences, chat and API usage |
| `RETENTION_DAYS` | `30` | Closed incidents are deleted after this |
| `CAMERA_RTSP_<SITE>` | none | Optional default RTSP camera. Admins can also save one in Settings |
| `DISPATCH_MODE` | log only | `live` allows messages to agencies |
| `DISPATCH_WEBHOOK_<AGENCY>` | none | HTTPS address that receives incidents |
| `DISPATCH_PHONE_<AGENCY>` | 112 and 108 | Number on the call button |
| `DISPATCH_SECRET` | none | Signs messages (`x-civiclens-signature`, HMAC-SHA256) |
| `TRUST_PROXY` | `1` in production | Number of proxies in front of the server |
| `PORT` | `3000` | Server port |

Site IDs are `DHANSIRI`, `MISSION_ROAD`, `CIRCLE_OFFICE`, `DEBRAJ_ROY`, `DERGAON` and `BOKAKHAT`. Agencies are `POLICE`, `AMBULANCE`, `FIRE`, `TRAFFIC`, `MUNICIPAL` and `FOREST`.

The Google Maps key is visible in the browser, as every Maps key is. Turn on billing and the Maps JavaScript API, then [restrict the key](https://developers.google.com/maps/api-security-best-practices) to your site's address and to that API.

## Alerts and dispatch

A detection never contacts anyone. An operator has to press **Dispatch** and confirm.

- **Log only (default).** The dispatch is written to the incident and marked "Logged, not sent". The call button shows the agency's number.
- **Live.** With `DISPATCH_MODE=live` and a webhook for that agency, CivicLens posts the incident as JSON. A failed message leaves the incident open.

Agree the process with each agency before turning on live dispatch. CivicLens does not replace calling 112.

| Severity | Escalates if not acknowledged in |
| --- | --- |
| Critical | 1 minute |
| High | 3 minutes |
| Medium | 15 minutes |
| Low | 1 hour |

## Production

```bash
npm run build
npm start
```

`npm start` uses Unix syntax, so on Windows run it from WSL or Git Bash.

Run **one** server process. Live camera state is in memory. With `DB_HOST` set, sites, incidents, sessions, inferences, chat and API usage go to PostgreSQL. Without it, those records stay in JSON files in `DATA_DIR`. Evidence pictures stay in `DATA_DIR`. **Settings → System** shows whether storage is durable.

### Deploy to Wasmer

The [`Anybuild`](Anybuild) file holds the build settings.

1. In the Wasmer dashboard, open your app and go to **Settings → Git**. [Connect the GitHub repository](https://docs.wasmer.io/edge/git/wasmer-for-github) and choose the deployment branch.
2. Go to **Settings → Secrets** and add `ROBOFLOW_API_KEY`, `SESSION_SECRET`, and the `DB_*` values. Add `CIVICLENS_USERS` only to seed the first admin, and paste it without quotes.
3. Attach [persistent storage](https://docs.wasmer.io/edge/guides/volumes/) and point `DATA_DIR` at it. Without it, a deployment can erase incidents.
4. Push to the deployment branch, then check that `/api/health` shows `apiKeyConfigured` and `loginConfigured` as `true`.

Secrets take effect on the [next deployment](https://wasmer.io/posts/securing-the-edge-introducing-secrets-in-wasmer-edge). Leave the install command in the dashboard empty. A custom one replaces the install step in `Anybuild`, and the build then cannot find `package.json`.

## How it works

The browser sends its connection offer to the server. The server builds the Roboflow workflow, adds the API key and starts the session. Video then travels directly between the browser and Roboflow over WebRTC, and detections come back with it. The browser scores them and reports incidents to the server, which shares them with every open screen.

| Path | Contents |
| --- | --- |
| `server/app.js` | API routes, security headers, live updates |
| `server/workflow.js` | The Roboflow workflow and its thresholds |
| `server/incidents.js`, `server/dispatch.js` | Incident steps, escalation, dispatch |
| `server/auth.js`, `server/config.js`, `server/store.js` | Accounts, settings, storage |
| `server/sites.js`, `server/agencies.js` | Default sites, agencies and incident types |
| `src/scene.js` | Scores and alert rules |
| `src/app.js`, `src/incidents.js`, `src/lib/` | The control room |
| `src/briefing.js` | Detection names and wording in three languages |
| `src/narration.js`, `server/narrate.js` | What the announcements say, and when |

### Tests

```bash
npm test
```

## Privacy and security

- Camera video goes to Roboflow. Scene check stills and announcement text go to Google when a Gemini key is set. While the voice is on, so does one still each time the scene is described, at most every 20 seconds.
- Evidence pictures show people and number plates. They are stored in `DATA_DIR`, need sign-in to view, and are deleted with their incident. The privacy view blurs new pictures, but Roboflow still receives the original video.
- All routes except health and sign-in need an account. Requests are limited per person.
- Tell the public that cameras are in use, and check your duties under India's data protection law before recording in public.

## Models and credits

The built-in workflow uses RF-DETR for general objects (Nano, Small or Medium, set by the accuracy choice) and OCR for text, plus these Roboflow Universe models, licensed CC BY 4.0:

| Detects | Model | Validation mAP |
| --- | --- | --- |
| Helmets | [rider-plate-headcls1](https://universe.roboflow.com/helmet2-h7w9x/rider-plate-headcls1) | 94.6% |
| Number plates | [Indian License Plate Detection](https://universe.roboflow.com/license-plate-detection-khhkb/indian-license-plate-detection-6tmbr) | 96.0% |
| Three riders on a bike | [Triple riding](https://universe.roboflow.com/suseendrakumars-workspace/triple-riding-model) | 94.9% |
| E-rickshaws | [E-rickshaw detection](https://universe.roboflow.com/vit-hih6y/e-rickshaw-detection-yfgdc) | 97.5% |
| Auto rickshaws | [Auto rickshaw](https://universe.roboflow.com/autorickshaw-detection/auto-rickshaw-9fpsm) | 85.1% |

The scores are for the model versions pinned in `server/workflow.js`. They are the authors' own validation scores, not measurements on Golaghat roads. Plates are read by the FastPlateOCR step in Roboflow Workflows.

CivicLens started from Roboflow's inferencejs WebRTC sample app and uses the [`@roboflow/inference-sdk`](https://www.npmjs.com/package/@roboflow/inference-sdk) package.
