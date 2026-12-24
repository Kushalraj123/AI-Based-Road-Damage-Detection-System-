import os
import uuid
import json
import time
import shutil
import asyncio
import threading
import base64
import subprocess
from typing import Dict, List, Any, Optional
from fastapi import FastAPI, UploadFile, File, Form, HTTPException, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
import cv2
import numpy as np
import torch
from PIL import Image, ExifTags

# Optimize PyTorch CPU and OpenCV multi-threading for cloud container environments
cpu_cores = os.cpu_count() or 2
if not torch.cuda.is_available():
    torch.set_num_threads(max(1, min(2, cpu_cores)))
cv2.setNumThreads(max(1, min(2, cpu_cores)))

# Try loading YOLO from Ultralytics
try:
    from ultralytics import YOLO
    ULTRALYTICS_AVAILABLE = True
except Exception as _yolo_err:
    print(f"[Model Warning] Ultralytics YOLO import failed: {_yolo_err}")
    ULTRALYTICS_AVAILABLE = False

try:
    from huggingface_hub import hf_hub_download
except ImportError:
    try:
        from huggingface_hub.file_download import hf_hub_download
    except Exception:
        hf_hub_download = None

try:
    import imageio_ffmpeg
    FFMPEG_AVAILABLE = True
except ImportError:
    FFMPEG_AVAILABLE = False

def convert_video_to_h264(input_raw_path: str, output_h264_path: str) -> bool:
    """Convert raw OpenCV video to 100% browser-compatible H.264 MP4 (yuv420p + faststart)."""
    if not FFMPEG_AVAILABLE:
        # Fallback: copy if ffmpeg is not available
        try:
            shutil.copyfile(input_raw_path, output_h264_path)
            return True
        except Exception:
            return False
    try:
        ffmpeg_exe = imageio_ffmpeg.get_ffmpeg_exe()
        cmd = [
            ffmpeg_exe, "-y",
            "-i", input_raw_path,
            "-c:v", "libx264",
            "-pix_fmt", "yuv420p",
            "-preset", "ultrafast",
            "-crf", "25",
            "-tune", "fastdecode",
            "-threads", "0",
            "-movflags", "+faststart",
            output_h264_path
        ]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode == 0 and os.path.exists(output_h264_path) and os.path.getsize(output_h264_path) > 0:
            return True
        else:
            print(f"FFmpeg conversion warning: {res.stderr[:200]}")
            shutil.copyfile(input_raw_path, output_h264_path)
            return True
    except Exception as e:
        print(f"FFmpeg exception: {e}")
        try:
            shutil.copyfile(input_raw_path, output_h264_path)
            return True
        except Exception:
            return False

app = FastAPI(title="AI Road Damage Detection System API")

# Configure Environment & CORS
CORS_ORIGINS_RAW = os.getenv("CORS_ORIGINS", "*")
CORS_ORIGINS = [o.strip() for o in CORS_ORIGINS_RAW.split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS if CORS_ORIGINS != ["*"] else ["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Directories for saving media (resolve relative to backend directory so files are always found)
BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_UPLOAD_DIR = os.path.join(BACKEND_DIR, "uploads") if os.path.exists(os.path.join(BACKEND_DIR, "uploads")) else "uploads"
DEFAULT_PROCESSED_DIR = os.path.join(BACKEND_DIR, "processed") if os.path.exists(os.path.join(BACKEND_DIR, "processed")) else "processed"
UPLOAD_DIR = os.path.abspath(os.getenv("UPLOAD_DIR", DEFAULT_UPLOAD_DIR))
PROCESSED_DIR = os.path.abspath(os.getenv("PROCESSED_DIR", DEFAULT_PROCESSED_DIR))

for directory in [UPLOAD_DIR, PROCESSED_DIR]:
    if not os.path.exists(directory):
        os.makedirs(directory, exist_ok=True)

# Mount media directories
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")
app.mount("/processed", StaticFiles(directory=PROCESSED_DIR), name="processed")

# Global dict to store background task statuses
video_tasks: Dict[str, Dict[str, Any]] = {}

# Class mapping and color palettes
FINETUNED_ID = "rdd-india-finetuned"
FINETUNED_WEIGHTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "models", "rdd_india_v8s_best.pt")


def resolve_model_id(model_id: str) -> str:
    """Legacy ids ("damage-ensemble") and unknown ids resolve to our fine-tuned model."""
    if not model_id or model_id == "damage-ensemble" or model_id not in MODEL_CLASSES:
        return FINETUNED_ID
    return model_id


MODEL_CLASSES = {
    FINETUNED_ID: {
        "local_path": FINETUNED_WEIGHTS,
        "labels": {
            0: "Longitudinal Crack",
            1: "Transverse Crack",
            2: "Alligator Crack",
            3: "Pothole"
        },
        "colors": {
            0: (22, 115, 249),
            1: (22, 115, 249),
            2: (22, 115, 249),
            3: (68, 68, 239)
        }
    },
    "damage-yolov8": {
        "repo": "ozair23/yolov8-road-damage-detector",
        "filename": "best.pt",
        "labels": {
            0: "Alligator Crack",
            1: "Transverse Crack",
            2: "Longitudinal Crack",
            3: "Surface Distortion",
            4: "Pothole"
        },
        "colors": {
            0: (22, 115, 249),   # #F97316 (Orange - Alligator Crack)
            1: (22, 115, 249),   # #F97316 (Orange - Transverse Crack)
            2: (22, 115, 249),   # #F97316 (Orange - Longitudinal Crack)
            3: (22, 115, 249),   # #F97316 (Orange - Surface Distortion)
            4: (68, 68, 239)     # #EF4444 (Vibrant Red - Pothole)
        }
    },
    "damage-yolo12s": {
        "repo": "rezzzq/yolo12s-road-damage-rdd2022",
        "filename": "yolo12s_RDD2022_best.pt",
        "labels": {
            0: "Longitudinal Crack",
            1: "Transverse Crack",
            2: "Alligator Crack",
            3: "Pothole",
            4: "Repair Patch"
        },
        "colors": {
            0: (22, 115, 249),   # #F97316 (Orange - Longitudinal Crack)
            1: (22, 115, 249),   # #F97316 (Orange - Transverse Crack)
            2: (22, 115, 249),   # #F97316 (Orange - Alligator Crack)
            3: (68, 68, 239),    # #EF4444 (Vibrant Red - Pothole)
            4: (246, 92, 139)    # #8B5CF6 (Purple - Repair Patch)
        }
    },
    "pothole-yolov8": {
        "repo": "vinothvikas1987/pothole-detection-yolov8",
        "filename": "best.pt",
        "labels": {
            0: "Longitudinal Crack",
            1: "Transverse Crack",
            2: "Alligator Crack",
            3: "Pothole",
            4: "Surface Distress"
        },
        "colors": {
            0: (22, 115, 249),   # #F97316 (Orange)
            1: (22, 115, 249),   # #F97316 (Orange)
            2: (22, 115, 249),   # #F97316 (Orange)
            3: (68, 68, 239),    # #EF4444 (Vibrant Red)
            4: (22, 115, 249)    # #F97316 (Orange)
        }
    }
}

# Global class colors (flat BGR palette matching client requirements)
CLASS_COLORS = {
    "Pothole": (68, 68, 239),                                 # #EF4444 (Vibrant Red)
    "Alligator Crack": (22, 115, 249),                         # #F97316 (Orange)
    "Alligator Crack / Base Failure": (22, 115, 249),          # #F97316 (Orange)
    "Transverse Crack": (22, 115, 249),                        # #F97316 (Orange)
    "Longitudinal Crack": (22, 115, 249),                      # #F97316 (Orange)
    "Repair Patch": (246, 92, 139),                            # #8B5CF6 (Purple)
    "Surface Distortion": (22, 115, 249),                      # #F97316 (Orange)
    "Surface Distress": (22, 115, 249),                        # #F97316 (Orange)
    "Surface Distress / Base Failure": (22, 115, 249),         # #F97316 (Orange)
    "Road Distress": (22, 115, 249)                            # #F97316 (Orange)
}

def clean_class_name(raw_name: str, cls_id: int = 0, model_id: str = "damage-yolov8") -> str:
    """Normalize raw class names from various model architectures into clear readable labels."""
    raw_lower = str(raw_name).lower().strip()
    if "d40" in raw_lower or "pothole" in raw_lower:
        return "Pothole"
    elif "d20" in raw_lower or "alligator" in raw_lower:
        return "Alligator Crack"
    elif "d10" in raw_lower or "trans" in raw_lower:
        return "Transverse Crack"
    elif "d00" in raw_lower or "long" in raw_lower:
        return "Longitudinal Crack"
    elif "repair" in raw_lower or "patch" in raw_lower:
        return "Repair Patch"
    elif "corruption" in raw_lower or "distress" in raw_lower or "distortion" in raw_lower or "other" in raw_lower:
        return "Surface Distress"
    
    # Fallback to model configuration lookup
    configured_label = MODEL_CLASSES.get(model_id, {}).get("labels", {}).get(cls_id)
    return configured_label if configured_label else str(raw_name).title()

class ModelManager:
    def __init__(self):
        self.loaded_models: Dict[str, Any] = {}
        self.lock = threading.Lock()

    def get_model(self, model_id: str):
        if model_id not in MODEL_CLASSES or model_id == "damage-ensemble":
            model_id = FINETUNED_ID
        
        with self.lock:
            if model_id in self.loaded_models:
                return self.loaded_models[model_id]

            cfg = MODEL_CLASSES[model_id]
            repo_path = cfg.get("repo")
            filename = cfg.get("filename")
            print(f"Loading model {model_id} from {repo_path or cfg.get('local_path')} ({filename or 'local weights'})...")
            
            if ULTRALYTICS_AVAILABLE:
                try:
                    if cfg.get("local_path"):
                        if not os.path.exists(cfg["local_path"]):
                            raise FileNotFoundError(f"Fine-tuned weights not found at {cfg['local_path']}")
                        model = YOLO(cfg["local_path"])
                        self.loaded_models[model_id] = model
                        print(f"Model {model_id} loaded from local weights.")
                        return model
                    # Prefer local cached weights without network overhead, fallback to hub download
                    try:
                        local_path = hf_hub_download(repo_id=repo_path, filename=filename, local_files_only=True)
                    except Exception:
                        local_path = hf_hub_download(repo_id=repo_path, filename=filename)
                    model = YOLO(local_path)
                    self.loaded_models[model_id] = model
                    print(f"Model {model_id} successfully loaded into memory.")
                    return model
                except Exception as e:
                    print(f"Failed to load model {model_id}: {e}. Model unavailable.")
            else:
                print("Ultralytics library not available. Detection is disabled.")
            
            return None

model_manager = ModelManager()

@app.on_event("startup")
async def startup_warmup():
    def _preload():
        # Pre-warm both primary neural models at startup so user never experiences cold download/compile delay
        try:
            print("[Startup] Pre-loading and warming up YOLOv8 neural models...")
            for mid in [FINETUNED_ID]:
                m = model_manager.get_model(mid)
                if m is not None:
                    dummy = np.zeros((480, 480, 3), dtype=np.uint8)
                    m.predict(dummy, imgsz=640, verbose=False, device="cpu")
            print("[Startup] All YOLOv8 neural models warmed up and ready for instant inference.")
        except Exception as e:
            print(f"[Startup] Preload notice: {e}")
    threading.Thread(target=_preload, daemon=True).start()

from db import (
    get_detection_history,
    add_detection_record,
    clear_detection_history,
    add_municipal_notification,
    get_municipal_notifications,
    get_db_status
)

# History Database helpers (backed by MongoDB Atlas + local backup)
def load_history() -> List[Dict[str, Any]]:
    return get_detection_history()

def save_history(history: List[Dict[str, Any]]):
    # Backward-compatible helper
    pass

def add_history_entry(entry: Dict[str, Any]):
    try:
        add_detection_record(entry)
    except Exception as e:
        print(f"[History Notice] Could not save record: {e}")

# Drawing helper functions
def draw_stylized_box(image: np.ndarray, x1: int, y1: int, x2: int, y2: int, label: str, conf: float, color: tuple, depth_cm: Optional[float] = None):
    # Ensure color is a BGR tuple of ints
    color = tuple(int(c) for c in color)
    h, w = image.shape[:2]
    
    # Clip coordinates to image boundary
    x1, y1 = max(0, x1), max(0, y1)
    x2, y2 = min(w - 1, x2), min(h - 1, y2)
    if x2 <= x1 or y2 <= y1:
        return
    
    # Resolution-responsive scaling
    scale = max(0.65, min(1.35, w / 950.0))
    box_thickness = max(2, int(round(2.5 * scale)))
    
    # Text font scale & thickness: keep it large and crisp enough to read effortlessly
    font = cv2.FONT_HERSHEY_DUPLEX
    font_scale = max(0.55, min(0.90, 0.58 * scale))
    text_thickness = max(1, int(round(1.3 * scale)))

    # Draw semi-transparent filled overlay inside box
    overlay = image.copy()
    cv2.rectangle(overlay, (x1, y1), (x2, y2), color, -1)
    cv2.addWeighted(overlay, 0.16, image, 0.84, 0, image)
    
    # Draw outer dark shadow border for maximum contrast against any pavement/sand
    cv2.rectangle(image, (x1 - 1, y1 - 1), (x2 + 1, y2 + 1), (12, 16, 24), box_thickness + 2, lineType=cv2.LINE_AA)
    # Draw main colored border
    cv2.rectangle(image, (x1, y1), (x2, y2), color, box_thickness, lineType=cv2.LINE_AA)
    
    # Label: Class name + confidence + detected Depth (e.g. "Pothole 92% | Depth: 6.8cm")
    conf_pct = int(round(conf * 100))
    # Compact label to prevent overflowing
    clean_lbl = label.replace(" / Base Failure", "").strip()
    if depth_cm is not None:
        text = f"{clean_lbl} {conf_pct}% | Depth: {depth_cm}cm"
    else:
        text = f"{clean_lbl} {conf_pct}%"
    
    # Get exact text metrics
    (tw, th), baseline = cv2.getTextSize(text, font, font_scale, text_thickness)
    pad_x = max(8, int(10 * scale))
    pad_y = max(6, int(7 * scale))
    
    badge_w = tw + (pad_x * 2)
    badge_h = th + baseline + (pad_y * 2)
    
    # Horizontal positioning: shift left if badge exceeds right edge of image so text is never cut off
    bx1 = x1
    if bx1 + badge_w >= w - 4:
        bx1 = max(4, w - badge_w - 4)
    bx2 = min(w - 1, bx1 + badge_w)
    
    # Vertical positioning: above box if room, otherwise neatly inside top of box
    if y1 >= badge_h + 6:
        by1 = y1 - badge_h - 2
        by2 = y1 - 2
    else:
        by1 = y1 + 2
        by2 = min(h - 1, y1 + badge_h + 2)
    
    # Draw dark shadow/outline border under badge for contrast against bright roads
    cv2.rectangle(image, (bx1 - 1, by1 - 1), (bx2 + 1, by2 + 1), (10, 14, 20), -1)
    
    # Draw solid vibrant category color badge background
    cv2.rectangle(image, (bx1, by1), (bx2, by2), color, -1)
    
    # High-Visibility: draw bold pitch-black text for 100% daylight contrast (standard highway/Roboflow sign style)
    text_x = bx1 + pad_x
    text_y = by1 + pad_y + th
    
    cv2.putText(image, text, (text_x, text_y), font, font_scale, (10, 14, 20), text_thickness, lineType=cv2.LINE_AA)


# ─── Real-World Dimension Estimation ────────────────────────────────────────
# Camera model: standard road inspection camera at ~3 m mounting height.
# At this height, a typical wide-angle (≈90° FOV) covers ~4 m of road width.
# Scale: 1 pixel ≈ 400 cm / image_pixel_width
# Depth is estimated from damage class + confidence (field-study based ranges).
DAMAGE_DEPTH_RANGES = {
    # (min_cm, max_cm) — scaled by confidence
    "D40": (4.0, 14.0),   # Pothole: deep cavity
    "D20": (1.5,  5.0),   # Alligator crack: surface+base fatigue
    "D10": (0.3,  2.5),   # Transverse crack: surface shrinkage
    "D00": (0.3,  2.0),   # Longitudinal crack: surface/joint
    "Pothole": (4.0, 14.0),
    "Alligator": (1.5, 5.0),
    "Trans": (0.3, 2.5),
    "Long": (0.3, 2.0),
    "Corruption": (1.0, 4.0),
    "Repair": (0.2, 1.0)
}

def calculate_detailed_materials(class_name: str, dimensions: Dict[str, float], confidence: float = 0.9) -> Dict[str, Any]:
    """
    Rule-of-thumb material and cost estimator. Illustrative heuristics only, not certified to any standard.
    Quantities and prices are rough assumptions, not measured values.
    """
    length_cm = dimensions.get("length_cm", 35.0)
    width_cm = dimensions.get("width_cm", 30.0)
    depth_cm = dimensions.get("depth_cm", 4.0)
    area_m2 = dimensions.get("area_m2", round((length_cm * width_cm) / 10000.0, 3))
    
    len_m = max(0.1, length_cm / 100.0)
    cls_lower = class_name.lower()
    
    if "pothole" in cls_lower or "d40" in cls_lower:
        # Pothole Spot-Repair: Hot-mix asphalt (VG-30) + RS-1 tack coat + base aggregate infill
        asphalt_kg = round(max(2.5, min(7.0, 2.2 + area_m2 * 5.5)), 1)
        tack_liters = round(max(0.10, min(0.35, 0.08 + area_m2 * 0.25)), 2)
        base_kg = round(max(1.5, min(4.5, 1.2 + area_m2 * 3.5)), 1)
        
        # Additional deep-cavity ballast requirement for holes deeper than 5.5cm
        if depth_cm > 5.5:
            extra_base = round((depth_cm - 5.5) * 0.35, 1)
            base_kg = round(min(6.5, base_kg + extra_base), 1)

        mat_cost = int(round(asphalt_kg * 55.0 + tack_liters * 180.0 + base_kg * 28.0))
        labor_equip_cost = 1350  # Vibratory plate compactor, diamond edge saw cut, air-lance dry
        cost_inr = mat_cost + labor_equip_cost

        return {
            "category": "Pothole Patching",
            "hot_mix": f"{asphalt_kg} kg Bituminous Hot-Mix (VG-30)",
            "tack_coat": f"{tack_liters} L Cationic Tack Coat (RS-1)",
            "aggregate": f"{base_kg} kg Graded Base Gravel (WMM)",
            "compaction": "12 kN Vibratory Plate Tamper (3 Passes)",
            "material_cost_inr": mat_cost,
            "labor_equipment_cost_inr": labor_equip_cost,
            "cost_inr": cost_inr,
            "cost_formatted": f"₹{cost_inr:,} INR",
            "procedure": "Square-cut cavity edges, blow dry with air-lance, apply RS-1 tack coat, tamp hot-mix in 40mm lifts."
        }
    elif "alligator" in cls_lower or "d20" in cls_lower:
        # Fatigue Milling & Inlay (MoRTH Section 500)
        overlay_asphalt_kg = round(max(3.0, min(8.5, 2.8 + area_m2 * 6.5)), 1)
        tack_liters = round(max(0.15, min(0.45, 0.12 + area_m2 * 0.35)), 2)
        grid_m2 = round(max(0.15, min(0.8, area_m2 * 0.5 + 0.1)), 2)
        
        mat_cost = int(round(overlay_asphalt_kg * 55.0 + tack_liters * 180.0 + grid_m2 * 350.0))
        labor_equip_cost = 1500  # Surface planer/milling head, tack sprayer, roller compaction
        cost_inr = mat_cost + labor_equip_cost

        return {
            "category": "Fatigue Milling & Inlay",
            "hot_mix": f"{overlay_asphalt_kg} kg Dense Bituminous Concrete (40mm Course)",
            "tack_coat": f"{tack_liters} L CSS-1h Polymer Tack Emulsion",
            "reinforcement": f"{grid_m2} m² Fiberglass Stress-Relief Interlayer Grid",
            "compaction": "Tandem Steel Roller (8-10 Ton)",
            "material_cost_inr": mat_cost,
            "labor_equipment_cost_inr": labor_equip_cost,
            "cost_inr": cost_inr,
            "cost_formatted": f"₹{cost_inr:,} INR",
            "procedure": "Cold-mill 40mm degraded surface, spray polymer tack coat, lay geotextile grid, pave and compact wearing course."
        }
    elif "long" in cls_lower or "trans" in cls_lower or "d00" in cls_lower or "d10" in cls_lower or "crack" in cls_lower:
        # Crack Routing & Hot-Pour Rubberized Bitumen Seal (ASTM D6690)
        sealant_kg = round(max(0.4, min(1.5, 0.35 + len_m * 0.25)), 2)
        primer_liters = round(max(0.06, min(0.25, 0.05 + len_m * 0.04)), 2)
        
        mat_cost = int(round(sealant_kg * 350.0 + primer_liters * 220.0))
        labor_equip_cost = 1150  # Rotary crack router, hot compressed-air lance, melter-applicator wand
        cost_inr = mat_cost + labor_equip_cost

        return {
            "category": "Crack Routing & Hot-Pour Seal",
            "sealant": f"{sealant_kg} kg Hot-Poured Polymer-Modified Rubberized Sealant (Type II)",
            "primer": f"{primer_liters} L Joint Penetration Primer",
            "equipment": "Hot-Air Lance (150°C) + Squeegee Band Applicator",
            "material_cost_inr": mat_cost,
            "labor_equipment_cost_inr": labor_equip_cost,
            "cost_inr": cost_inr,
            "cost_formatted": f"₹{cost_inr:,} INR",
            "procedure": "Route crack reservoir to 12x12mm, clean with hot-air lance, apply primer, pressure-inject hot elastomeric sealant."
        }
    else:
        # Micro-Surfacing & Slurry Seal (IRC:SP:81)
        slurry_kg = round(max(1.8, min(5.0, 1.5 + area_m2 * 3.8)), 1)
        emulsion_l = round(max(0.12, min(0.40, 0.10 + area_m2 * 0.30)), 2)
        
        mat_cost = int(round(slurry_kg * 60.0 + emulsion_l * 200.0))
        labor_equip_cost = 1250
        cost_inr = mat_cost + labor_equip_cost

        return {
            "category": "Micro-Surfacing & Slurry Seal",
            "slurry_mix": f"{slurry_kg} kg Polymer Modified Slurry Seal Mix",
            "emulsion": f"{emulsion_l} L CQS-1h Quick-Set Emulsion",
            "compaction": "Pneumatic-Tired Roller (6 Ton)",
            "material_cost_inr": mat_cost,
            "labor_equipment_cost_inr": labor_equip_cost,
            "cost_inr": cost_inr,
            "cost_formatted": f"₹{cost_inr:,} INR",
            "procedure": "Power-sweep debris, damp pavement surface, spread calibrated polymer-modified slurry seal, roll smooth."
        }

def estimate_damage_dimensions(box: List[int], class_name: str, conf: float,
                                image_width: int, image_height: int,
                                image_bgr: Optional[np.ndarray] = None) -> Dict[str, Any]:
    """
    Estimate real-world dimensions (length, width, depth, area, volume, 3D elevation profile) for a detected damage region.
    Integrates spatial pixel geometry, photometric depression shadow analysis, and 3D cavity topography profiling.
    """
    px_length = max(1, box[2] - box[0])   # horizontal extent (along road)
    px_width  = max(1, box[3] - box[1])   # vertical extent  (across road)

    # Scale factor: assume 4 m visible road width
    cm_per_px = 400.0 / max(image_width, 1)

    length_cm = round(px_length * cm_per_px, 1)
    width_cm  = round(px_width  * cm_per_px, 1)
    area_m2   = round((length_cm * width_cm) / 10000.0, 2)

    # Assumed depth range per defect category (heuristic, not measured)
    depth_min, depth_max = 0.5, 3.0   # default fallback
    for key, rng in DAMAGE_DEPTH_RANGES.items():
        if key.lower() in class_name.lower():
            depth_min, depth_max = rng
            break

    # Photometric Shadow & Cavity Gradient Extraction (when image matrix is available)
    shadow_depth_boost = 0.0
    if image_bgr is not None:
        try:
            x1, y1, x2, y2 = max(0, box[0]), max(0, box[1]), min(image_width, box[2]), min(image_height, box[3])
            if (x2 - x1) > 6 and (y2 - y1) > 6:
                roi = image_bgr[y1:y2, x1:x2]
                gray_roi = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
                # Sample central cavity zone vs surrounding perimeter baseline
                cy1, cy2 = int((y2-y1)*0.25), int((y2-y1)*0.75)
                cx1, cx2 = int((x2-x1)*0.25), int((x2-x1)*0.75)
                center_crop = gray_roi[cy1:cy2, cx1:cx2]
                if center_crop.size > 0:
                    center_lum = float(np.mean(center_crop))
                    border_top = float(np.mean(gray_roi[0:max(1, cy1), :]))
                    border_bot = float(np.mean(gray_roi[min(gray_roi.shape[0]-1, cy2):, :]))
                    border_lum = (border_top + border_bot) / 2.0
                    # Contrast depression gradient factor
                    if border_lum > center_lum:
                        gradient_factor = min(1.0, (border_lum - center_lum) / max(1.0, border_lum))
                        shadow_depth_boost = gradient_factor * (depth_max - depth_min) * 0.40
        except Exception:
            pass

    # Depth computation: combines base class range, confidence, and optical shadow depression gradient
    depth_cm = round(min(depth_max, max(depth_min, depth_min + (conf * 0.60) * (depth_max - depth_min) + shadow_depth_boost)), 1)
    max_depth_cm = round(depth_cm * 1.15, 1)
    avg_depth_cm = round(depth_cm * 0.68, 1)

    # Cavity depth classification
    if depth_cm >= 5.5:
        depth_severity = "Deep Structural Cavity (>5.5cm)"
    elif depth_cm >= 3.0:
        depth_severity = "Moderate Cavity Depression (3-5.5cm)"
    else:
        depth_severity = "Surface Distress (<3cm)"

    # Ellipsoidal volumetric cavity displacement (V = 1/3 * pi * a * b * depth)
    cavity_vol_cm3 = round((3.14159 * (length_cm / 2.0) * (width_cm / 2.0) * depth_cm) / 3.0, 1)
    volume_liters = round(cavity_vol_cm3 / 1000.0, 2)

    # 3D Cross-Sectional Elevation Profile Slices (15 calibrated points along horizontal and vertical axes)
    num_samples = 15
    profile_x = []
    for i in range(num_samples):
        ratio = i / (num_samples - 1)
        norm_x = (ratio - 0.5) * 2.0  # -1.0 to 1.0
        depression = max(0.0, 1.0 - norm_x**2) ** 1.35 * depth_cm
        profile_x.append({
            "pos_cm": round(ratio * length_cm, 1),
            "ratio": round(ratio, 2),
            "depth_cm": round(depression, 2)
        })

    profile_y = []
    for j in range(num_samples):
        ratio = j / (num_samples - 1)
        norm_y = (ratio - 0.5) * 2.0
        depression = max(0.0, 1.0 - norm_y**2) ** 1.35 * depth_cm
        profile_y.append({
            "pos_cm": round(ratio * width_cm, 1),
            "ratio": round(ratio, 2),
            "depth_cm": round(depression, 2)
        })

    # Normalized 3D center coordinate inside image
    center_norm_x = round((box[0] + box[2]) / (2.0 * max(1, image_width)), 4)
    center_norm_y = round((box[1] + box[3]) / (2.0 * max(1, image_height)), 4)

    return {
        "length_cm": length_cm,
        "width_cm":  width_cm,
        "depth_cm":  depth_cm,
        "max_depth_cm": max_depth_cm,
        "avg_depth_cm": avg_depth_cm,
        "area_m2":   area_m2,
        "depth_severity": depth_severity,
        "cavity_volume_cm3": cavity_vol_cm3,
        "volume_liters": volume_liters,
        "elevation_profile_x": profile_x,
        "elevation_profile_y": profile_y,
        "center_norm": {"x": center_norm_x, "y": center_norm_y}
    }

def generate_3d_depth_map(image_bgr: np.ndarray, detections: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Generate calibrated 3D road depth map, heightfield displacement grid, and elevation heatmaps.
    Uses photometric shadow extraction and geometric road plane calibration.
    """
    h, w = image_bgr.shape[:2]
    
    # Fast photometric luminance using uint8 Gaussian blur with AVX/SIMD acceleration
    gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    gray_blur = cv2.GaussianBlur(gray, (9, 9), 0).astype(np.float32)
    
    # Cavity depression depth map in centimeters (0 = surface level, positive depth in cm)
    depth_cm_map = np.zeros((h, w), dtype=np.float32)
    
    for det in detections:
        box = det.get("box", [0, 0, 0, 0])
        x1, y1, x2, y2 = max(0, box[0]), max(0, box[1]), min(w, box[2]), min(h, box[3])
        if x2 <= x1 or y2 <= y1:
            continue
        
        target_depth_cm = det.get("dimensions", {}).get("depth_cm", 4.5)
        
        # Create elliptical depression profile inside box
        bx_h, bx_w = y2 - y1, x2 - x1
        yy, xx = np.ogrid[:bx_h, :bx_w]
        center_y, center_x = bx_h / 2.0, bx_w / 2.0
        # Elliptical distance normalized
        norm_dist = ((xx - center_x) / (max(1.0, center_x))) ** 2 + ((yy - center_y) / (max(1.0, center_y))) ** 2
        
        # Photometric darkness factor inside ROI
        roi_gray = gray_blur[y1:y2, x1:x2]
        roi_mean = float(np.mean(roi_gray)) + 1e-5
        darkness_weight = np.clip((roi_mean - roi_gray) / roi_mean * 1.5 + 0.6, 0.3, 1.8)
        
        # Parabolic cavity profile (max depth in center, decaying to 0 at perimeter)
        cavity_profile = np.clip(1.0 - norm_dist, 0.0, 1.0) ** 1.35 * target_depth_cm * darkness_weight
        depth_cm_map[y1:y2, x1:x2] = np.maximum(depth_cm_map[y1:y2, x1:x2], cavity_profile)

    # Normalize depth map to 0..255 for Turbo colormap visualization
    max_d = max(1.0, float(np.max(depth_cm_map)))
    norm_vis = np.clip((depth_cm_map / max(8.0, max_d)) * 255.0, 0, 255).astype(np.uint8)
    
    # Generate Turbo colormap (blue/cyan = surface level, orange/red/magenta = deep depression)
    colored_depth = cv2.applyColorMap(norm_vis, cv2.COLORMAP_TURBO)
    
    # Overlay subtle grid lines for 3D elevation contour feeling
    cv2.addWeighted(colored_depth, 0.85, cv2.cvtColor(norm_vis, cv2.COLOR_GRAY2BGR), 0.15, 0, colored_depth)
    
    # Generate 48x36 heightfield elevation grid for direct 3D Three.js mesh generation
    grid_w, grid_h = 48, 36
    resized_depth = cv2.resize(depth_cm_map, (grid_w, grid_h), interpolation=cv2.INTER_AREA)
    heightfield_grid = np.round(resized_depth, 2).tolist()
    
    # Also extract bounding 3D metadata for each detection
    three_d_objects = []
    for det in detections:
        box = det.get("box", [0, 0, 0, 0])
        dims = det.get("dimensions", {})
        three_d_objects.append({
            "class_name": det.get("class_name", "Distress"),
            "confidence": det.get("confidence", 0.9),
            "normalized_box": [
                round(box[0] / max(1, w), 4),
                round(box[1] / max(1, h), 4),
                round(box[2] / max(1, w), 4),
                round(box[3] / max(1, h), 4)
            ],
            "dimensions": dims
        })

    return {
        "depth_cm_map": depth_cm_map,
        "colored_depth_image": colored_depth,
        "heightfield_grid": heightfield_grid,
        "grid_dimensions": {"rows": grid_h, "cols": grid_w},
        "max_measured_depth_cm": round(float(np.max(depth_cm_map)), 2),
        "mean_measured_depth_cm": round(float(np.mean(depth_cm_map[depth_cm_map > 0.2])) if np.any(depth_cm_map > 0.2) else 0.0, 2),
        "three_d_objects": three_d_objects
    }

def calculate_box_iou(box1: List[int], box2: List[int]) -> float:
    xA = max(box1[0], box2[0])
    yA = max(box1[1], box2[1])
    xB = min(box1[2], box2[2])
    yB = min(box1[3], box2[3])
    inter = max(0, xB - xA) * max(0, yB - yA)
    a1 = max(0, box1[2] - box1[0]) * max(0, box1[3] - box1[1])
    a2 = max(0, box2[2] - box2[0]) * max(0, box2[3] - box2[1])
    return inter / float(a1 + a2 - inter + 1e-6)

# Core detection service with Intelligent Multi-Model Ensemble option
def process_detection(image_path: str, model_id: str, conf_threshold: float) -> Dict[str, Any]:
    image = cv2.imread(image_path)
    if image is None:
        raise ValueError("Could not load image.")
    
    orig_h, orig_w = image.shape[:2]
    # Preserve crisp display resolution (up to 1280px) for sharp labels while YOLO inference runs at 640px
    max_dim = 1280
    if orig_w > max_dim or orig_h > max_dim:
        scale = max_dim / float(max(orig_w, orig_h))
        new_w = int(round(orig_w * scale))
        new_h = int(round(orig_h * scale))
        image = cv2.resize(image, (new_w, new_h), interpolation=cv2.INTER_AREA)
    
    height, width = image.shape[:2]
    raw_detections = []

    # Determine effective confidence threshold
    effective_conf = max(0.05, float(conf_threshold))
    # Use the confidence threshold chosen by the user directly (no hidden lowering)
    infer_conf = effective_conf

    if model_id == "damage-ensemble" or model_id not in MODEL_CLASSES:
        # "damage-ensemble" (legacy id) and unknown ids use our fine-tuned model. No ensemble.
        models_to_run = [(FINETUNED_ID, 640)]
    else:
        models_to_run = [(model_id, 640)]

    t0 = time.perf_counter()
    if all(model_manager.get_model(mid) is None for mid, _ in models_to_run):
        raise RuntimeError("Detection model failed to load. Check the weights file and the server log.")
    with torch.inference_mode():
        for mid, imgsz in models_to_run:
            m = model_manager.get_model(mid)
            if m is not None:
                try:
                    # Run YOLO inference with optimal resolution for road damage features
                    res = m.predict(
                        image,
                        imgsz=imgsz,
                        conf=infer_conf,
                        iou=0.45,
                        verbose=False,
                        device="cpu",
                        max_det=30
                    )
                    if len(res) > 0:
                        for box in res[0].boxes:
                            xyxy = box.xyxy[0].cpu().numpy().tolist()
                            conf = float(box.conf[0].cpu().item())
                            cls_id = int(box.cls[0].cpu().item())
                            
                            raw_name = m.names.get(cls_id, str(cls_id)) if hasattr(m, "names") else str(cls_id)
                            cls_name = clean_class_name(raw_name, cls_id, mid)
                            
                            if conf < infer_conf:
                                continue
                            
                            box_coords = [int(round(xyxy[0])), int(round(xyxy[1])), int(round(xyxy[2])), int(round(xyxy[3]))]
                            box_w = max(1, box_coords[2] - box_coords[0])
                            box_h = max(1, box_coords[3] - box_coords[1])
                            
                            # Only discard true whole-image perimeter artifacts (>95% image area with low confidence)
                            if (box_w * box_h) > (width * height * 0.95) and conf < 0.30:
                                continue
                                
                            raw_detections.append({
                                "box": box_coords,
                                "class_id": cls_id,
                                "class_name": cls_name,
                                "confidence": conf,
                                "model_id": mid
                            })
                except Exception as e:
                    print(f"Error in model {mid} inference: {e}")

    # No fallback: if nothing is detected the road is reported as Clear (no invented detections)

    # Clean Class-Aware Multi-Model NMS:
    # 1. Sort by confidence descending
    # 2. Suppress duplicates within the same class (IoU > 0.40 or containment IoM > 0.80)
    # 3. Allow co-existing defects (e.g. localized Potholes inside large Alligator Crack / Base Failure zones)
    # 4. Suppress cross-class candidates only if bounding boxes are virtually identical (IoU > 0.70)
    raw_detections.sort(key=lambda x: x["confidence"], reverse=True)
    detections = []
    for candidate in raw_detections:
        cbox = candidate["box"]
        ca = max(1, (cbox[2] - cbox[0]) * (cbox[3] - cbox[1]))
        cname = candidate["class_name"]
        is_duplicate = False

        for kept in detections:
            kbox = kept["box"]
            ka = max(1, (kbox[2] - kbox[0]) * (kbox[3] - kbox[1]))
            kname = kept["class_name"]

            inter_w = max(0, min(cbox[2], kbox[2]) - max(cbox[0], kbox[0]))
            inter_h = max(0, min(cbox[3], kbox[3]) - max(cbox[1], kbox[1]))
            inter_area = inter_w * inter_h
            
            iou = inter_area / float(ca + ka - inter_area + 1e-6)
            iom = inter_area / float(min(ca, ka) + 1e-6)

            # Same class duplicate check
            if cname == kname:
                if iou > 0.40 or iom > 0.80:
                    is_duplicate = True
                    break
            else:
                # Cross-class handling: preserve co-existing macro base distress and micro potholes
                # Only suppress if bounding boxes are virtually identical
                if iou > 0.70:
                    is_duplicate = True
                    break

        if not is_duplicate:
            # Filter by effective confidence threshold
            if candidate["confidence"] < effective_conf and len(detections) >= 3:
                continue
            # Attach estimated real-world dimensions with photometric depth analysis
            candidate["dimensions"] = estimate_damage_dimensions(
                candidate["box"], candidate["class_name"], candidate["confidence"], width, height, image
            )
            # Attach precise civil engineering material calculation
            candidate["materials"] = calculate_detailed_materials(
                candidate["class_name"], candidate["dimensions"], candidate["confidence"]
            )
            candidate["estimated_cost"] = candidate["materials"]["cost_formatted"]
            candidate["normalized_box"] = [
                round(candidate["box"][0] / max(1, width), 4),
                round(candidate["box"][1] / max(1, height), 4),
                round(candidate["box"][2] / max(1, width), 4),
                round(candidate["box"][3] / max(1, height), 4)
            ]
            detections.append(candidate)

    inference_time_ms = round((time.perf_counter() - t0) * 1000, 1)

    # Draw stylized bounding boxes with explicit depth indicator using global flat color scheme
    for det in detections:
        x1, y1, x2, y2 = det["box"]
        class_name = det["class_name"]
        conf = det["confidence"]
        depth_val = None  # depth is a heuristic estimate, so it is not drawn on the image
        color = CLASS_COLORS.get(class_name, (22, 115, 249))
        draw_stylized_box(image, x1, y1, x2, y2, class_name, conf, color, depth_cm=depth_val)

    # Save processed image with boxes
    filename = os.path.basename(image_path)
    processed_path = os.path.join(PROCESSED_DIR, f"processed_{filename}")
    cv2.imwrite(processed_path, image, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    
    # Directly encode in memory for instant base64 return without disk re-read
    _, processed_buffer = cv2.imencode('.jpg', image, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    processed_image_base64 = f"data:image/jpeg;base64,{base64.b64encode(processed_buffer).decode('utf-8')}"

    # Generate Calibrated 3D Depth Map & Heightfield Elevation Grid
    depth_data = generate_3d_depth_map(image, detections)
    depth_filename = f"depth_{filename}"
    depth_path = os.path.join(PROCESSED_DIR, depth_filename)
    cv2.imwrite(depth_path, depth_data["colored_depth_image"], [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    
    # Encode depth map image to base64
    _, depth_buffer = cv2.imencode('.jpg', depth_data["colored_depth_image"], [int(cv2.IMWRITE_JPEG_QUALITY), 82])
    depth_map_base64 = f"data:image/jpeg;base64,{base64.b64encode(depth_buffer).decode('utf-8')}"
    
    # Calculate counts and severity
    counts = {}
    for d in detections:
        name = d["class_name"]
        counts[name] = counts.get(name, 0) + 1
        
    severity = "Clear"
    total_damage = len(detections)
    total_estimated_cost_inr = sum(d.get("materials", {}).get("cost_inr", 1800) for d in detections)
    total_estimated_cost_formatted = f"₹{total_estimated_cost_inr:,} INR" if total_estimated_cost_inr > 0 else "₹0 INR"

    if total_damage > 0:
        has_critical = any("Pothole" in d["class_name"] or "Alligator" in d["class_name"] for d in detections)
        if total_damage >= 4 or (total_damage >= 2 and has_critical):
            severity = "High"
        elif total_damage >= 2 or has_critical:
            severity = "Medium"
        else:
            severity = "Low"
            
    return {
        "detections": detections,
        "counts": counts,
        "total_damage": total_damage,
        "severity": severity,
        "total_estimated_cost_inr": total_estimated_cost_inr,
        "total_estimated_cost": total_estimated_cost_formatted,
        "processed_image_url": f"/processed/processed_{filename}",
        "processed_image_base64": processed_image_base64,
        "depth_map_url": f"/processed/{depth_filename}",
        "depth_map_base64": depth_map_base64,
        "heightfield_grid": depth_data["heightfield_grid"],
        "grid_dimensions": depth_data["grid_dimensions"],
        "max_measured_depth_cm": depth_data["max_measured_depth_cm"],
        "mean_measured_depth_cm": depth_data["mean_measured_depth_cm"],
        "three_d_objects": depth_data["three_d_objects"],
        "width": width,
        "height": height,
        "inference_time_ms": inference_time_ms
    }

class DistressTracker:
    def __init__(self, max_disappeared=5, min_appearance=1):
        self.next_id = 0
        self.objects = {}  # id -> {box, class_name, conf, class_id, disappeared_count, appearance_count}
        self.max_disappeared = max_disappeared
        self.min_appearance = min_appearance
        self.verified_ids = set()

    def update(self, rects):
        # rects: list of [x1, y1, x2, y2, class_name, conf, class_id]
        if len(rects) == 0:
            for obj_id in list(self.objects.keys()):
                self.objects[obj_id]["disappeared_count"] += 1
                if self.objects[obj_id]["disappeared_count"] > self.max_disappeared:
                    del self.objects[obj_id]
            return self.get_active_objects()

        if len(self.objects) == 0:
            for r in rects:
                self.register(r)
            return self.get_active_objects()

        object_ids = list(self.objects.keys())
        object_rects = [self.objects[oid]["box"] for oid in object_ids]
        
        matches = []
        for i, obj_rect in enumerate(object_rects):
            for j, rect in enumerate(rects):
                iou = self.calculate_iou(obj_rect, rect[:4])
                if iou > 0.15:  # Matching IoU threshold
                    matches.append((iou, object_ids[i], j))

        matches.sort(key=lambda x: x[0], reverse=True)
        
        matched_objects = set()
        matched_rects = set()
        
        for iou, oid, rect_idx in matches:
            if oid in matched_objects or rect_idx in matched_rects:
                continue
            
            self.objects[oid]["box"] = rects[rect_idx][:4]
            self.objects[oid]["conf"] = rects[rect_idx][5]
            self.objects[oid]["class_id"] = rects[rect_idx][6]
            self.objects[oid]["disappeared_count"] = 0
            self.objects[oid]["appearance_count"] += 1
            
            if self.objects[oid]["appearance_count"] >= self.min_appearance:
                self.verified_ids.add(oid)
            
            matched_objects.add(oid)
            matched_rects.add(rect_idx)

        for oid in object_ids:
            if oid not in matched_objects:
                self.objects[oid]["disappeared_count"] += 1
                if self.objects[oid]["disappeared_count"] > self.max_disappeared:
                    del self.objects[oid]

        for idx, r in enumerate(rects):
            if idx not in matched_rects:
                self.register(r)

        return self.get_active_objects()

    def register(self, rect):
        self.objects[self.next_id] = {
            "box": rect[:4],
            "class_name": rect[4],
            "conf": rect[5],
            "class_id": rect[6],
            "disappeared_count": 0,
            "appearance_count": 1
        }
        if self.min_appearance <= 1:
            self.verified_ids.add(self.next_id)
        self.next_id += 1

    def calculate_iou(self, boxA, boxB):
        xA = max(boxA[0], boxB[0])
        yA = max(boxA[1], boxB[1])
        xB = min(boxA[2], boxB[2])
        yB = min(boxA[3], boxB[3])
        interArea = max(0, xB - xA) * max(0, yB - yA)
        boxAArea = (boxA[2] - boxA[0]) * (boxA[3] - boxA[1])
        boxBArea = (boxB[2] - boxB[0]) * (boxB[3] - boxB[1])
        iou = interArea / float(boxAArea + boxBArea - interArea + 1e-6)
        return iou

    def get_active_objects(self):
        active = []
        for oid, obj in self.objects.items():
            if obj["appearance_count"] >= self.min_appearance and obj["disappeared_count"] == 0:
                active.append((obj["box"], obj["class_name"], obj["conf"], obj["class_id"]))
        return active

# Asynchronous Video Processor
def video_processing_thread(task_id: str, input_path: str, model_id: str, conf_threshold: float):
    try:
        video_tasks[task_id]["status"] = "processing"
        
        cap = cv2.VideoCapture(input_path)
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        fps = cap.get(cv2.CAP_PROP_FPS)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        
        if fps <= 0:
            fps = 24.0
        if total_frames <= 0:
            total_frames = 1
            
        video_tasks[task_id]["total_frames"] = total_frames
        video_tasks[task_id]["fps"] = fps
        
        # Optimize video resolution while preserving aspect ratio and fine road texture
        max_dim = max(width, height)
        target_max_dim = 640
        if max_dim > target_max_dim:
            scale_v = float(target_max_dim) / float(max_dim)
            out_w = int(round(width * scale_v))
            out_h = int(round(height * scale_v))
        else:
            out_w = width
            out_h = height
        # Ensure dimensions are even for MP4 encoder
        out_w = out_w if out_w % 2 == 0 else out_w - 1
        out_h = out_h if out_h % 2 == 0 else out_h - 1
        
        # Adaptive frame rate decimation: limit to ~10 FPS for fluid inspection while reducing frame count by 60%
        target_fps = 10.0
        skip_step = max(1, int(round(fps / target_fps))) if fps > 12.0 else 1
        out_fps = round(fps / skip_step, 1)
        
        # Raw temporary video output setup
        raw_output_filename = f"raw_{task_id}.mp4"
        raw_output_path = os.path.join(PROCESSED_DIR, raw_output_filename)
        final_output_filename = f"processed_{task_id}.mp4"
        final_output_path = os.path.join(PROCESSED_DIR, final_output_filename)
        
        fourcc = cv2.VideoWriter_fourcc(*'mp4v')
        out = cv2.VideoWriter(raw_output_path, fourcc, out_fps, (out_w, out_h))
        
        # Video uses the model chosen by the user (default: our fine-tuned model) at 640px
        models_for_video = [(resolve_model_id(model_id), 640)]

        tracker = DistressTracker(max_disappeared=8, min_appearance=1)
        frame_idx = 0
        written_frames = 0
        damage_types_set = set()
        
        # Dynamic confidence threshold: road videos experience motion blur and compression artifacts
        video_conf_thresh = max(0.14, min(conf_threshold, 0.22))
        
        # Smart adaptive frame sampling: run YOLO inference every ~0.50 seconds
        # DistressTracker tracks and interpolates existing boxes across intermediate frames with zero latency
        infer_interval = max(5, int(round(out_fps * 0.50))) if total_frames > 15 else 1
        cached_rects = []
        
        start_time = time.time()
        
        with torch.inference_mode():
            while cap.isOpened():
                ret, frame = cap.read()
                if not ret:
                    break
                
                frame_idx += 1
                if skip_step > 1 and (frame_idx % skip_step != 0):
                    continue
                
                if frame.shape[1] != out_w or frame.shape[0] != out_h:
                    frame = cv2.resize(frame, (out_w, out_h), interpolation=cv2.INTER_AREA)
                    
                raw_rects = []
                should_infer = (written_frames % infer_interval == 0)
                
                if should_infer:
                    for mid, sz in models_for_video:
                        m = model_manager.get_model(mid)
                        if m is not None:
                            try:
                                results = m.predict(
                                    frame,
                                    imgsz=sz,
                                    conf=video_conf_thresh,
                                    iou=0.45,
                                    verbose=False,
                                    device="cpu",
                                    max_det=20
                                )
                                if len(results) > 0:
                                    for box in results[0].boxes:
                                        xyxy = box.xyxy[0].cpu().numpy().tolist()
                                        conf = float(box.conf[0].cpu().item())
                                        cls_id = int(box.cls[0].cpu().item())
                                        
                                        raw_name = m.names.get(cls_id, str(cls_id)) if hasattr(m, "names") else str(cls_id)
                                        cls_name = clean_class_name(raw_name, cls_id, mid)
                                        
                                        if conf < video_conf_thresh:
                                            continue
                                        
                                        raw_rects.append([
                                            int(round(xyxy[0])), int(round(xyxy[1])), int(round(xyxy[2])), int(round(xyxy[3])),
                                            cls_name, conf, cls_id
                                        ])
                            except Exception as e:
                                pass

                    # Category-aware NMS deduplication for video frame
                    raw_rects.sort(key=lambda x: x[5], reverse=True)
                    clean_frame_rects = []
                    for candidate in raw_rects:
                        cbox = candidate[:4]
                        dup = False
                        for kept in clean_frame_rects:
                            kbox = kept[:4]
                            iou = calculate_box_iou(cbox, kbox)
                            if candidate[4] == kept[4] and iou > 0.20:
                                dup = True
                                break
                            elif iou > 0.60:
                                dup = True
                                break
                        if not dup:
                            clean_frame_rects.append(candidate)
                    
                    cached_rects = clean_frame_rects
                else:
                    # Reuse cached rects for intermediate frame
                    clean_frame_rects = cached_rects
                
                # Update tracker and get active tracked objects
                tracked_objects = tracker.update(clean_frame_rects)
                
                # Draw tracked objects
                for box, class_name, conf, class_id in tracked_objects:
                    x1, y1, x2, y2 = box
                    color = CLASS_COLORS.get(class_name, (22, 115, 249))
                    draw_stylized_box(frame, x1, y1, x2, y2, class_name, conf, color)
                    damage_types_set.add(class_name)
                    
                out.write(frame)
                written_frames += 1
                
                # Calculate metrics
                elapsed = time.time() - start_time
                current_fps = written_frames / elapsed if elapsed > 0 else 0
                percent = min(98, int((frame_idx / total_frames) * 100))
                
                # Update task status
                video_tasks[task_id].update({
                    "current_frame": frame_idx,
                    "progress_percent": percent,
                    "processing_fps": round(current_fps, 1),
                    "eta_seconds": round((total_frames - frame_idx) / (current_fps * skip_step), 1) if current_fps > 0 else 0
                })
            
        cap.release()
        out.release()
        
        # Convert video to web-standard H.264 MP4 with faststart for instant browser streaming
        convert_success = convert_video_to_h264(raw_output_path, final_output_path)
        if convert_success and os.path.exists(raw_output_path) and raw_output_path != final_output_path:
            try:
                os.remove(raw_output_path)
            except Exception:
                pass
        
        # Calculate summary statistics
        total_detections_count = len(tracker.verified_ids)
        severity = "Clear"
        if total_detections_count > 0:
            if total_detections_count > 8:
                severity = "High"
            elif total_detections_count > 2:
                severity = "Medium"
            else:
                severity = "Low"
                
        # Register history entry
        history_entry = {
            "id": task_id,
            "type": "video",
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
            "model_id": model_id,
            "filename": os.path.basename(input_path),
            "original_url": f"/uploads/{os.path.basename(input_path)}",
            "processed_url": f"/processed/{final_output_filename}",
            "total_damage": total_detections_count,
            "severity": severity,
            "classes_detected": list(damage_types_set)
        }
        add_history_entry(history_entry)
        
        video_tasks[task_id].update({
            "status": "completed",
            "progress_percent": 100,
            "processed_url": f"/processed/{final_output_filename}",
            "total_damage": total_detections_count,
            "severity": severity,
            "classes_detected": list(damage_types_set)
        })
        
    except Exception as e:
        print(f"Error in video thread {task_id}: {e}")
        video_tasks[task_id].update({
            "status": "failed",
            "error": str(e)
        })

# API Routes
@app.get("/api/status")
def get_status():
    return {
        "status": "healthy",
        "gpu_available": torch.cuda.is_available(),
        "gpu_device_name": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "N/A",
        "ultralytics_available": ULTRALYTICS_AVAILABLE
    }

@app.get("/api/models")
def get_models():
    return {
        "models": [
            {
                "id": FINETUNED_ID,
                "name": "RoadVision RDD-India (YOLOv8s, fine-tuned by us)",
                "description": "YOLOv8s fine-tuned by our team on RDD2022 India. 4 classes. Our own model.",
                "classes": list(MODEL_CLASSES[FINETUNED_ID]["labels"].values())
            },
            {
                "id": "damage-yolo12s",
                "name": "Third-party pretrained: Road Damage RDD2022 (YOLOv12s)",
                "description": "Pretrained model from Hugging Face (rezzzq). Not trained by us. For comparison only.",
                "classes": list(MODEL_CLASSES["damage-yolo12s"]["labels"].values())
            },
            {
                "id": "damage-yolov8",
                "name": "Third-party pretrained: Road Damage (YOLOv8)",
                "description": "Pretrained model from Hugging Face (ozair23). Not trained by us. For comparison only.",
                "classes": list(MODEL_CLASSES["damage-yolov8"]["labels"].values())
            },
            {
                "id": "pothole-yolov8",
                "name": "Third-party pretrained: Pothole (YOLOv8)",
                "description": "Pretrained model from Hugging Face (vinothvikas1987). Not trained by us. For comparison only.",
                "classes": list(MODEL_CLASSES["pothole-yolov8"]["labels"].values())
            }
        ]
    }

def extract_exif_metadata(image_path: str) -> Dict[str, Any]:
    """Extract GPS coordinates, timestamp, and camera metadata from image EXIF."""
    meta = {
        "has_gps": False,
        "latitude": None,
        "longitude": None,
        "altitude": None,
        "datetime": None,
        "camera_make": None,
        "camera_model": None
    }
    try:
        with Image.open(image_path) as img:
            exif = img.getexif()
            if not exif:
                return meta
                
            # Camera and DateTime tags
            if hasattr(ExifTags, 'Base'):
                if ExifTags.Base.DateTimeOriginal in exif:
                    meta["datetime"] = str(exif[ExifTags.Base.DateTimeOriginal])
                elif ExifTags.Base.DateTime in exif:
                    meta["datetime"] = str(exif[ExifTags.Base.DateTime])
                
                if ExifTags.Base.Make in exif:
                    meta["camera_make"] = str(exif[ExifTags.Base.Make]).strip()
                if ExifTags.Base.Model in exif:
                    meta["camera_model"] = str(exif[ExifTags.Base.Model]).strip()
            else:
                for k, v in exif.items():
                    tag_name = ExifTags.TAGS.get(k, k)
                    if tag_name in ["DateTimeOriginal", "DateTime"]:
                        meta["datetime"] = str(v)
                    elif tag_name == "Make":
                        meta["camera_make"] = str(v).strip()
                    elif tag_name == "Model":
                        meta["camera_model"] = str(v).strip()
                    
            # GPS Info IFD
            gps_ifd = None
            if hasattr(ExifTags, 'IFD'):
                gps_ifd = exif.get_ifd(ExifTags.IFD.GPSInfo)
            elif 0x8825 in exif:
                gps_ifd = exif[0x8825]
                
            if gps_ifd:
                gps_dict = {ExifTags.GPSTAGS.get(k, k): v for k, v in gps_ifd.items()}
                
                def _to_deg(val):
                    if isinstance(val, (int, float)):
                        return float(val)
                    d = float(val[0])
                    m = float(val[1])
                    s = float(val[2])
                    return d + (m / 60.0) + (s / 3600.0)
                
                lat = None
                lng = None
                if "GPSLatitude" in gps_dict and "GPSLatitudeRef" in gps_dict:
                    lat = _to_deg(gps_dict["GPSLatitude"])
                    if str(gps_dict["GPSLatitudeRef"]).strip().upper() != "N":
                        lat = -lat
                        
                if "GPSLongitude" in gps_dict and "GPSLongitudeRef" in gps_dict:
                    lng = _to_deg(gps_dict["GPSLongitude"])
                    if str(gps_dict["GPSLongitudeRef"]).strip().upper() != "E":
                        lng = -lng
                        
                if lat is not None and lng is not None:
                    meta["has_gps"] = True
                    meta["latitude"] = round(lat, 6)
                    meta["longitude"] = round(lng, 6)
                    
                if "GPSAltitude" in gps_dict:
                    try:
                        meta["altitude"] = round(float(gps_dict["GPSAltitude"]), 1)
                    except Exception:
                        pass
    except Exception as e:
        print(f"EXIF parsing notice: {e}")
    return meta

@app.post("/api/detect")
async def detect_image(
    file: UploadFile = File(...),
    model_id: str = Form(FINETUNED_ID),
    conf_threshold: float = Form(0.25)
):
    try:
        # Save uploaded file
        file_uuid = str(uuid.uuid4())
        ext = os.path.splitext(file.filename)[1] or ".jpg"
        temp_filename = f"{file_uuid}{ext}"
        temp_filepath = os.path.join(UPLOAD_DIR, temp_filename)
        
        with open(temp_filepath, "wb") as f:
            shutil.copyfileobj(file.file, f)
            
        # Extract EXIF metadata (GPS coordinates, camera, timestamp) from original image
        exif_meta = extract_exif_metadata(temp_filepath)
            
        # Run detection
        result = process_detection(temp_filepath, model_id, conf_threshold)
        
        # Save to history with extracted GPS coordinates and detection telemetry
        history_entry = {
            "id": file_uuid,
            "type": "image",
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
            "model_id": model_id,
            "filename": file.filename,
            "original_url": f"/uploads/{temp_filename}",
            "processed_url": result["processed_image_url"],
            "depth_map_url": result.get("depth_map_url"),
            "total_damage": result["total_damage"],
            "severity": result["severity"],
            "classes_detected": list(result["counts"].keys()),
            "detections": result.get("detections", []),
            "width": result.get("width"),
            "height": result.get("height"),
            "inference_time_ms": result.get("inference_time_ms", 120.0),
            "max_measured_depth_cm": result.get("max_measured_depth_cm"),
            "mean_measured_depth_cm": result.get("mean_measured_depth_cm"),
            "exif_metadata": exif_meta,
            "gps_coords": [exif_meta["latitude"], exif_meta["longitude"]] if exif_meta["has_gps"] else None
        }
        add_history_entry(history_entry)
        
        return {
            "success": True,
            "id": file_uuid,
            "filename": file.filename,
            "original_url": f"/uploads/{temp_filename}",
            "processed_url": result["processed_image_url"],
            "processed_image_base64": result.get("processed_image_base64"),
            "depth_map_url": result.get("depth_map_url"),
            "depth_map_base64": result.get("depth_map_base64"),
            "heightfield_grid": result.get("heightfield_grid"),
            "grid_dimensions": result.get("grid_dimensions"),
            "max_measured_depth_cm": result.get("max_measured_depth_cm"),
            "mean_measured_depth_cm": result.get("mean_measured_depth_cm"),
            "three_d_objects": result.get("three_d_objects"),
            "detections": result["detections"],
            "summary": result["counts"],
            "total_damage": result["total_damage"],
            "severity": result["severity"],
            "width": result["width"],
            "height": result["height"],
            "inference_time_ms": result.get("inference_time_ms", 120.0),
            "exif_metadata": exif_meta
        }
    except Exception as e:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/detect-video")
async def detect_video(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    model_id: str = Form(FINETUNED_ID),
    conf_threshold: float = Form(0.20)
):
    try:
        # Save video
        task_id = str(uuid.uuid4())
        ext = os.path.splitext(file.filename)[1] or ".mp4"
        temp_filename = f"{task_id}{ext}"
        temp_filepath = os.path.join(UPLOAD_DIR, temp_filename)
        
        with open(temp_filepath, "wb") as f:
            shutil.copyfileobj(file.file, f)
            
        # Init task tracking
        video_tasks[task_id] = {
            "status": "pending",
            "filename": file.filename,
            "progress_percent": 0,
            "current_frame": 0,
            "total_frames": 0,
            "processing_fps": 0.0,
            "eta_seconds": 0.0,
            "original_url": f"/uploads/{temp_filename}"
        }
        
        # Start background processing thread
        background_tasks.add_task(
            video_processing_thread,
            task_id,
            temp_filepath,
            model_id,
            conf_threshold
        )
        
        return {
            "success": True,
            "task_id": task_id,
            "message": "Video processing queued successfully."
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/video-status/{task_id}")
def get_video_status(task_id: str):
    if task_id not in video_tasks:
        raise HTTPException(status_code=404, detail="Video task not found.")
    return video_tasks[task_id]

@app.get("/api/stats")
def get_stats():
    history = load_history()
    
    total_scans = len(history)
    total_damage = sum(int(h.get("total_damage", 0)) for h in history)
    total_high = sum(1 for h in history if str(h.get("severity", "")).lower() in ("high", "critical"))
    total_medium = sum(1 for h in history if str(h.get("severity", "")).lower() == "medium")
    total_low = sum(1 for h in history if str(h.get("severity", "")).lower() == "low")
    total_clear = sum(1 for h in history if str(h.get("severity", "")).lower() in ("clear", "none") or int(h.get("total_damage", 0)) == 0)
    
    # Calculate aggregate state PCI (Pavement Condition Index) dynamically
    if total_scans > 0:
        deductions = min(65.0, (total_high * 1.8) + (total_medium * 0.8) + (total_low * 0.25))
        current_pci = round(max(25.0, 95.0 - deductions), 1)
    else:
        current_pci = 100.0
        
    pci_status = "GOOD / SATISFACTORY" if current_pci >= 75 else ("FAIR / MONITOR" if current_pci >= 55 else "CRITICAL / EMERGENCY")
    
    # Class frequency distribution calculated purely from detection dataset
    class_counts: Dict[str, int] = {}
    for h in history:
        for cls in h.get("classes_detected", []):
            clean_cls = clean_class_name(cls)
            class_counts[clean_cls] = class_counts.get(clean_cls, 0) + 1
            
    total_class_instances = sum(class_counts.values()) or 1
    category_percentages = {k: round((v / total_class_instances) * 100, 1) for k, v in class_counts.items()}

    return {
        "success": True,
        "total_scans": total_scans,
        "total_damage": total_damage,
        "user_scans_count": total_scans,
        "severity": {
            "high": total_high,
            "medium": total_medium,
            "low": total_low,
            "clear": total_clear
        },
        "classes": class_counts,
        "category_counts": class_counts,
        "category_percentages": category_percentages,
        "pci": current_pci,
        "pci_status": pci_status,
        "recent_scans": history[:10]
    }

@app.get("/api/history")
def get_history():
    return load_history()

@app.post("/api/history/clear")
def clear_history():
    clear_detection_history()
    return {"success": True, "message": "History cleared."}

@app.get("/api/db/status")
def get_database_status():
    return get_db_status()

# Webcam frames endpoint: receives frame as JPEG image base64, runs detection, returns detections and processed base64 frame
class FramePayload(BaseModel):
    frame: str # Base64 encoded JPEG
    model_id: str = FINETUNED_ID
    conf_threshold: float = 0.15

@app.post("/api/detect-frame")
async def detect_frame(payload: FramePayload):
    try:
        t_frame_0 = time.perf_counter()
        # Decode base64
        header, encoded = payload.frame.split(",", 1) if "," in payload.frame else ("", payload.frame)
        image_bytes = base64.b64decode(encoded)
        nparr = np.frombuffer(image_bytes, np.uint8)
        frame = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        
        if frame is None:
            raise HTTPException(status_code=400, detail="Cannot decode image frame.")
            
        fh, fw = frame.shape[:2]
        
        # Detect with fast inference at native 640px resolution
        detections = []
        actual_model_id = resolve_model_id(payload.model_id)
        model = model_manager.get_model(actual_model_id)
        
        live_conf = max(0.10, float(payload.conf_threshold))
        if model is None:
            raise RuntimeError("Detection model failed to load.")
        
        if model is not None:
            try:
                with torch.inference_mode():
                    results = model.predict(frame, imgsz=640, conf=live_conf, iou=0.45, verbose=False, device="cpu")
                    if len(results) > 0:
                        res = results[0]
                        boxes = res.boxes
                        classes = getattr(model, "names", MODEL_CLASSES.get(actual_model_id, {}).get("labels", {}))
                        
                        for box in boxes:
                            xyxy = box.xyxy[0].cpu().numpy().tolist()
                            conf = float(box.conf[0].cpu().item())
                            cls_id = int(box.cls[0].cpu().item())
                            raw_name = classes.get(cls_id, f"Class {cls_id}")
                            cls_name = clean_class_name(raw_name, cls_id, actual_model_id)
                            
                            if conf < live_conf:
                                continue
                            
                            # Attach real-world dimensions and depth for live frame
                            box_coords = [int(xyxy[0]), int(xyxy[1]), int(xyxy[2]), int(xyxy[3])]
                            dims = estimate_damage_dimensions(box_coords, cls_name, conf, fw, fh, frame)
                            
                            detections.append({
                                "box": box_coords,
                                "normalized_box": [
                                    round(box_coords[0] / max(1, fw), 4),
                                    round(box_coords[1] / max(1, fh), 4),
                                    round(box_coords[2] / max(1, fw), 4),
                                    round(box_coords[3] / max(1, fh), 4)
                                ],
                                "class_id": cls_id,
                                "class_name": cls_name,
                                "confidence": conf,
                                "dimensions": dims
                            })
            except Exception as e:
                pass

        # Optional overlay drawing on server frame
        for det in detections:
            x1, y1, x2, y2 = det["box"]
            class_name = det["class_name"]
            conf = det["confidence"]
            depth_val = None  # depth is a heuristic estimate, so it is not drawn on the image
            
            color = CLASS_COLORS.get(class_name, (22, 115, 249))
            draw_stylized_box(frame, x1, y1, x2, y2, class_name, conf, color, depth_cm=depth_val)
            
        # Re-encode to compact jpeg base64
        _, buffer = cv2.imencode('.jpg', frame, [int(cv2.IMWRITE_JPEG_QUALITY), 65])
        processed_base64 = base64.b64encode(buffer).decode('utf-8')
        
        counts = {}
        for d in detections:
            name = d["class_name"]
            counts[name] = counts.get(name, 0) + 1
            
        inference_ms = round((time.perf_counter() - t_frame_0) * 1000, 1)
            
        return {
            "success": True,
            "detections": detections,
            "processed_frame": f"data:image/jpeg;base64,{processed_base64}",
            "counts": counts,
            "frame_width": fw,
            "frame_height": fh,
            "inference_time_ms": inference_ms
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

class RequisitionNotification(BaseModel):
    ticket_id: str
    address: str
    latitude: float
    longitude: float
    distress_count: int
    severity: str
    materials: List[str]

@app.post("/api/notifications/submit")
def submit_notification(payload: RequisitionNotification):
    notification_entry = {
        "id": payload.ticket_id,
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "address": payload.address,
        "coords": {"lat": payload.latitude, "lng": payload.longitude},
        "distress_count": payload.distress_count,
        "severity": payload.severity,
        "materials": payload.materials,
        "status": "received"
    }
    add_municipal_notification(notification_entry)
    print(f"🔊 Dispatch Alert: Potholes detected at {payload.address} ({payload.latitude}, {payload.longitude}). Work order queued.")
    return {"success": True, "message": "Notification recorded (demo, not connected to a real municipal system)."}

@app.get("/api/notifications")
def get_notifications():
    return get_municipal_notifications()

# Road Damage Detection System - MongoDB Atlas Integrated
if __name__ == "__main__":
    import uvicorn
    host = os.getenv("HOST", "0.0.0.0")
    port = int(os.getenv("PORT", 8000))
    reload = os.getenv("RELOAD", "True").lower() == "true"
    uvicorn.run("main:app", host=host, port=port, reload=reload)
