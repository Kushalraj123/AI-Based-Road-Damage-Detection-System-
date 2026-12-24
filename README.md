<div align="center">
  <img src="frontend/public/logo.png" alt="RoadVision AI Logo" width="92" height="92" style="border-radius: 22px;" />

  <h1>RoadVision AI — AI-Based Road Damage Detection System</h1>

  <p>
    End-to-end computer vision platform for detecting, tracking, and auditing road pavement distress from high-resolution imagery and dashcam videos. Powered by a <strong>fine-tuned YOLOv8s (RDD2022 India)</strong> neural model, <strong>Lucas-Kanade optical-flow video tracking</strong>, <strong>Three.js 3D depth visualization</strong>, <strong>FastAPI + MongoDB Atlas</strong>, and a mobile-responsive <strong>React 19 + Vite</strong> interface.
  </p>

  <p>
    <a href="https://ai-based-road-damage-detection-syst-red.vercel.app/"><strong>Live Frontend (Vercel)</strong></a>
    &nbsp;•&nbsp;
    <a href="https://ai-based-road-damage-detection-system-2.onrender.com/docs"><strong>Backend API Docs (Render)</strong></a>
    &nbsp;•&nbsp;
    <a href="#-quick-start-guide"><strong>Local Setup</strong></a>
  </p>
</div>

---

## Live Deployment

| Service | Platform | URL |
|---|---|---|
| **Frontend Web App** | Vercel | https://ai-based-road-damage-detection-syst-red.vercel.app/ |
| **Backend Inference API** | Render | https://ai-based-road-damage-detection-system-2.onrender.com |
| **Interactive Swagger Docs** | Render | https://ai-based-road-damage-detection-system-2.onrender.com/docs |

---

## Key Features

### 1. Detection Studio (`DetectionStudio.jsx`)
- **Image Detection** — Upload road photos (JPG, PNG, WebP) for YOLOv8s/YOLOv12s inference at `640px` with crisp up-to-`1280px` annotated output, confidence tuning (`4%–60%` slider + presets), and interactive bounding-box hover dimension cards.
- **Optical-Flow Dashcam Video Detection** — Background video processing with dense YOLO passes paired with **Lucas-Kanade sparse optical flow (`cv2.calcOpticalFlowPyrLK`)**, EMA box smoothing, and multi-frame confirmation (`DistressTracker`) so bounding boxes stay locked onto moving potholes and cracks without drifting or overcounting.
  - Streams web-ready **H.264 MP4 (`faststart`)** up to `960px` resolution via `imageio-ffmpeg`.
  - **AI Analyzed Video / Raw Original** toggle, **Re-Analyze**, **Download MP4**, live progress/FPS/ETA overlay, and **Click-to-Seek** timestamp pills (`Jump to 0:02.6`) on every detected defect card.
- **Interactive Visualization Modes** — Switch between **AI Analyzed**, **3D Depth Mesh** (`ThreeRoadDepthViewer.jsx` powered by Three.js), **Depth Heatmap**, **Split Before/After Slider**, and **Raw Original**.
- **Verified EXIF & Optional Geolocation** — Extracts real GPS coordinates, altitude, camera make/model, and capture timestamp from uploaded image EXIF (`exifParser.js` + backend Pillow EXIF), with optional on-demand device location tagging and zero fabricated GPS coordinates.

### 2. Multi-Scope Reports & View Manifest (`ReportsGenerator.jsx`)
- **View Manifest Media Inspector** — Clicking **View Manifest** displays the complete, uncropped road photo or dashcam video alongside tabs for **AI Annotated**, **Original**, **3D Depth Map**, and **Video Photo Frame**, plus a fullscreen lightbox and media download button.
- **Complete Scan & Telemetry Panel** — Displays source filename, media classification, timestamp, neural engine used, estimated dimensions & cavity depth, mean confidence, detected distress classes, camera/sensor EXIF, and GPS coordinates.
- **Persistent Cloud Previews** — Encodes compact JPEG previews (`processed_preview_base64`, `original_preview_base64`, `thumbnail_base64`) directly into MongoDB Atlas history records so report thumbnails and View Manifest media survive ephemeral cloud container restarts.
- **Flexible Timeframe Filtering & Exports** — Filter logs by **Days**, **Weeks**, **Months**, **Yearly**, or **Overall** with dynamic numeric steppers, plus one-click **Print to PDF** (with embedded inspection imagery) and **CSV Export**.

### 3. Rule-of-Thumb Material & Cost Estimator
- Computes illustrative per-defect and cumulative repair material quantities and INR budget estimates from detected distress type and estimated dimensions ($L \times W \times D$):
  - **Hot-Mix Bituminous Asphalt (VG-30)** & **Graded Base Gravel (WMM)** for potholes
  - **Dense Bituminous Concrete & Geotextile Grid** for alligator fatigue cracks
  - **Hot-Poured Polymer Crack Sealant & Primer** for longitudinal/transverse cracks
  - **Polymer Modified Slurry Seal** for surface distortion
- *Note: Depth, physical dimensions, condition scores, and material/cost figures are heuristic estimates derived from monocular RGB imagery and should be field-verified before procurement.*

### 4. GIS Map, Dashboard & Mobile-Responsive Design
- **GIS Road Map (`RoadMapView.jsx`)** — Interactive Leaflet.js map for viewing geotagged detections synced from Detection Studio.
- **Executive Dashboard & Deep Analytics (`DashboardView.jsx`, `AnalyticsDeepDive.jsx`)** — Live scan counters, severity distribution, distress class breakdowns, and ROI calculator powered by `/api/stats` and `/api/history`.
- **Responsive Mobile UI** — Mobile navigation drawer, stacked studio controls, viewport-bounded modals/dropdowns, and overflow-safe grids across phones, tablets, and desktops.

---

## AI Neural Models

| Model ID | Display Name | Weights Source | Detected Classes |
|---|---|---|---|
| `rdd-india-finetuned` *(Default)* | **RoadVision RDD-India (YOLOv8s Fine-Tuned)** | Local (`backend/models/rdd_india_v8s_best.pt`) | `Longitudinal Crack`, `Transverse Crack`, `Alligator Crack`, `Pothole` |
| `damage-yolo12s` | **RDD2022 YOLOv12s** | Hugging Face (`rezzzq/yolo12s-road-damage-rdd2022`) | `Longitudinal Crack`, `Transverse Crack`, `Alligator Crack`, `Pothole`, `Repair Patch` |
| `damage-yolov8` | **Road Damage YOLOv8** | Hugging Face (`ozair23/yolov8-road-damage-detector`) | `Alligator Crack`, `Transverse Crack`, `Longitudinal Crack`, `Surface Distortion`, `Pothole` |
| `pothole-yolov8` | **Pothole Specialist YOLOv8** | Hugging Face (`vinothvikas1987/pothole-detection-yolov8`) | `Longitudinal Crack`, `Transverse Crack`, `Alligator Crack`, `Pothole`, `Surface Distress` |

> The default `rdd-india-finetuned` weights are bundled in `backend/models/rdd_india_v8s_best.pt`. Comparison models download automatically from Hugging Face Hub on first selection.

---

## Project Architecture

```text
Road11/
├── backend/
│   ├── main.py                      # FastAPI app, YOLO inference, optical-flow video pipeline & API routes
│   ├── db.py                        # MongoDB Atlas persistence with resilient local history.json fallback
│   ├── requirements.txt             # Python dependencies
│   ├── .env.example                 # Environment variables template
│   └── models/
│       └── rdd_india_v8s_best.pt    # Fine-tuned YOLOv8s (RDD2022 India) weights
│
├── frontend/
│   ├── index.html                   # App shell & RoadVision AI favicon
│   ├── package.json                 # React 19, Vite 8, Three.js, Leaflet, Lucide
│   ├── vite.config.js
│   ├── public/
│   │   ├── logo.png                 # 512x512 RoadVision AI brand mark
│   │   ├── favicon.png              # 64x64 browser tab icon
│   │   └── images/                  # Preset sample road imagery
│   └── src/
│       ├── App.jsx                  # Root router, theme state & notification toast sync
│       ├── config.js                # Dynamic backend URL & apiFetch wrapper
│       ├── index.css                # Theme tokens & mobile/tablet responsive breakpoints
│       ├── utils/
│       │   └── exifParser.js        # Client-side EXIF GPS & camera metadata parser
│       └── components/
│           ├── RoadVisionLogo.jsx   # Reusable brand emblem component
│           ├── Navbar.jsx           # Sticky navigation bar & mobile drawer
│           ├── HeroSection.jsx      # Landing hero & KPI overview
│           ├── ThreeRoadHero.jsx    # Three.js 3D animated road hero canvas
│           ├── ThreeRoadDepthViewer.jsx # Interactive Three.js 3D cavity topography viewer
│           ├── DetectionStudio.jsx  # Image & optical-flow video detection workspace
│           ├── ReportsGenerator.jsx # Multi-scope reports, View Manifest media viewer & PDF/CSV export
│           ├── DashboardView.jsx    # Real-time KPI metrics & scan activity feed
│           ├── RoadMapView.jsx      # Leaflet.js GIS incident map
│           ├── AnalyticsDeepDive.jsx# Distress analytics & cost estimator
│           ├── TechPipeline.jsx     # Neural pipeline walkthrough
│           ├── FeatureGrid.jsx      # Platform capabilities showcase
│           ├── AboutArchitecture.jsx# System architecture overview
│           └── Footer.jsx           # Footer & quick links
│
├── render.yaml                      # Render backend deployment config
├── vercel.json                      # Vercel frontend deployment config
└── README.md
```

---

## Tech Stack

- **Backend:** FastAPI, Uvicorn/Gunicorn, Ultralytics YOLO (`YOLOv8s` / `YOLOv12s`), PyTorch, OpenCV (headless + Lucas-Kanade optical flow), Pillow, `imageio-ffmpeg` (H.264 transcoding), PyMongo (MongoDB Atlas + local JSON fallback), Hugging Face Hub.
- **Frontend:** React 19, Vite 8, Three.js (WebGL 3D road & depth mesh), Leaflet.js (GIS mapping), Lucide React, Web Audio API.
- **Hosting:** Vercel (frontend), Render (backend), MongoDB Atlas (persistent history & notifications).

---

## Quick Start Guide

### Prerequisites
- **Python 3.10+**
- **Node.js 18+** & **npm**
- *(Optional)* NVIDIA CUDA GPU for faster inference (automatically detected; falls back to multi-threaded CPU)

### 1. Clone the Repository
```bash
git clone https://github.com/Kushalraj123/AI-Based-Road-Damage-Detection-System-.git
cd AI-Based-Road-Damage-Detection-System-
```

### 2. Backend Setup
```bash
cd backend
python -m venv venv

# Windows (PowerShell):
.\venv\Scripts\Activate.ps1
# Linux / macOS:
# source venv/bin/activate

pip install -r requirements.txt
```

*(Optional)* Configure environment variables by copying `backend/.env.example` to `backend/.env`:
```env
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster>/roadvision
CORS_ORIGINS=*
TORCH_NUM_THREADS=4
```
*(If `MONGODB_URI` is not set, the backend automatically uses local `history.json` storage.)*

Start the API server:
```bash
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```
> Backend runs at **http://127.0.0.1:8000** (Swagger UI at `http://127.0.0.1:8000/docs`).

### 3. Frontend Setup
```bash
# In a new terminal:
cd frontend
npm install
npm run dev
```
*(Optional)* To point the frontend at a custom backend URL, set `VITE_BACKEND_URL` in `frontend/.env`:
```env
VITE_BACKEND_URL=http://127.0.0.1:8000
```
> Frontend launches at **http://localhost:5173**.

---

## API Endpoints

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/status` | Backend health check, CUDA GPU status, and Ultralytics availability |
| `GET` | `/api/models` | Registered detection models (`rdd-india-finetuned` + comparison models) |
| `POST` | `/api/detect` | Run image inference, EXIF extraction, depth heatmap, and save persistent preview |
| `POST` | `/api/detect-video` | Enqueue dashcam video for optical-flow tracked background processing |
| `GET` | `/api/video-status/{task_id}` | Poll frame progress, FPS, ETA, live defects, processed MP4 URL, thumbnail & detections |
| `POST` | `/api/detect-frame` | Real-time single-frame base64 inference |
| `GET` | `/api/history` | Timestamped detection history annotated with media availability & persisted previews |
| `POST` | `/api/history/clear` | Clear stored detection history |
| `GET` | `/api/stats` | Aggregated scan counts, severity breakdown, class distribution, and heuristic PCI |
| `GET` / `POST` | `/api/notifications` / `/api/notifications/submit` | Municipal dispatch notification feed (demo) |
| `GET` | `/api/db/status` | MongoDB Atlas / local fallback storage status |

---

## License & Credits

- **Author:** [Kushalraj](https://github.com/Kushalraj123)
- **License:** MIT License
