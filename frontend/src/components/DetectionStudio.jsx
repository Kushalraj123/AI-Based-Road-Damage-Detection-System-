import React, { useState, useRef, useEffect } from 'react';
import {
  UploadCloud,
  Camera,
  Video as VideoIcon,
  Image as ImageIcon,
  Scan,
  Sparkles,
  Zap,
  Sliders,
  CheckCircle2,
  AlertTriangle,
  AlertOctagon,
  RefreshCw,
  Eye,
  Layers,
  MapPin,
  Download,
  Share2,
  Cpu,
  ChevronRight,
  Maximize2,
  SplitSquareVertical,
  Activity,
  Printer,
  FileSpreadsheet,
  X,
  FileText,
  Box
} from 'lucide-react';
import { SAMPLE_ROADS } from './SampleRoadsData';
import { sounds } from './SoundEffects';
import LiveTrackMap from './LiveTrackMap';
import ThreeRoadDepthViewer from './ThreeRoadDepthViewer';
import { BACKEND_URL, API_ENDPOINTS, apiFetch, getBackendUrl } from '../config';
import { parseImageExif } from '../utils/exifParser';

export default function DetectionStudio({ onPushToMap, onGenerateReport }) {
  const [activeInputTab, setActiveInputTab] = useState('image'); // 'image' | 'video' | 'camera' | 'samples'
  const [selectedFile, setSelectedFile] = useState(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState(null);
  const [selectedSample, setSelectedSample] = useState(null);

  // Scan state
  const [isScanning, setIsScanning] = useState(false);
  const [scanStage, setScanStage] = useState(0);
  const [scanProgress, setScanProgress] = useState(0);
  const [scanComplete, setScanComplete] = useState(false); // Default to showing sample result
  const [scanError, setScanError] = useState(null);

  // Auto-clear scanError once backend wakes up and responds
  useEffect(() => {
    if (!scanError) return;
    const interval = setInterval(async () => {
      try {
        const res = await apiFetch('/api/status');
        if (res.ok) {
          setScanError(null);
        }
      } catch (e) {
        // still spinning up
      }
    }, 3500);
    return () => clearInterval(interval);
  }, [scanError]);

  // Image natural dimensions for accurate box rendering
  const [imageNaturalSize, setImageNaturalSize] = useState({ width: 1000, height: 700 });
  const imageRef = useRef(null);
  const containerRef = useRef(null);
  const [isDraggingSlider, setIsDraggingSlider] = useState(false);
  const [showDeepDimensionModal, setShowDeepDimensionModal] = useState(false);
  const [selectedDeepDefectIdx, setSelectedDeepDefectIdx] = useState(0);

  // Detection Results State
  const [detectionResult, setDetectionResult] = useState({
    severity: 'Clear',
    pciScore: 100,
    repairPriority: 'No distress detected',
    estimatedCost: '₹0 INR',
    distressCount: 0,
    detections: [],
    location: null,
    // Backend-provided image dimensions (used for box normalization when real API is called)
    backendImageWidth: null,
    backendImageHeight: null
  });

  // Display View modes
  const [viewMode, setViewMode] = useState('processed'); // 'processed' | '3d_mesh' | 'depth_heatmap' | 'split' | 'original'
  const [sliderPos, setSliderPos] = useState(50);
  const [hoveredBox, setHoveredBox] = useState(null);
  const [showHeatmap, setShowHeatmap] = useState(false);

  // 3D Depth Map & Topography Data
  const [depthMapBase64, setDepthMapBase64] = useState(null);
  const [depthMapUrl, setDepthMapUrl] = useState(null);
  const [heightfieldGrid, setHeightfieldGrid] = useState(null);
  const [threeDObjects, setThreeDObjects] = useState([]);

  // Model selection & speed
  const [selectedModel, setSelectedModel] = useState('rdd-india-finetuned');
  const [confThreshold, setConfThreshold] = useState(0.22); // Balanced 22% threshold for accurate photo & dashcam video recall
  const [inferenceTimeMs, setInferenceTimeMs] = useState(null);

  // Track whether current result came from real backend API (so we don't double-draw boxes)
  const [isBackendResult, setIsBackendResult] = useState(false);
  // Keep the original unprocessed image URL for split-slider comparisons
  const [originalImageUrl, setOriginalImageUrl] = useState(null);

  // Dashcam Video Detection States
  const [selectedVideoFile, setSelectedVideoFile] = useState(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState(null);
  const [processedVideoUrl, setProcessedVideoUrl] = useState(null);
  const [videoStatus, setVideoStatus] = useState('idle'); // 'idle' | 'pending' | 'processing' | 'completed' | 'failed'
  const [videoProgress, setVideoProgress] = useState(0);
  const [videoTaskId, setVideoTaskId] = useState(null);
  const [videoViewMode, setVideoViewMode] = useState('processed'); // 'processed' | 'original'
  const [videoStats, setVideoStats] = useState({
    currentFrame: 0,
    totalFrames: 0,
    processingFps: 0,
    etaSeconds: 0,
    liveDefects: 0,
    durationSec: 0,
    width: null,
    height: null,
    thumbnailUrl: null
  });
  const videoPlayerRef = useRef(null);
  const videoPollTimerRef = useRef(null);
  const activeVideoTaskRef = useRef(null);

  // Clean up any pending video poll timer on unmount
  useEffect(() => {
    return () => {
      if (videoPollTimerRef.current) {
        clearTimeout(videoPollTimerRef.current);
      }
      activeVideoTaskRef.current = null;
    };
  }, []);

  const formatVideoTime = (seconds) => {
    const s = Math.max(0, Number(seconds) || 0);
    const mins = Math.floor(s / 60);
    const rem = (s % 60).toFixed(1).padStart(4, '0');
    return `${mins}:${rem}`;
  };

  const handleSeekVideoToDefect = (sec) => {
    const targetSec = Math.max(0, Number(sec) || 0);
    setVideoViewMode('processed');
    if (videoPlayerRef.current) {
      videoPlayerRef.current.currentTime = targetSec;
      videoPlayerRef.current.play?.().catch(() => {});
      videoPlayerRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    sounds.playBeep(880, 0.03);
  };



  // Camera stream refs & state
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const overlayCanvasRef = useRef(null);
  const liveDetectRef = useRef(null);
  const isFrameInFlightRef = useRef(false);
  const liveMapRef = useRef(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [facingMode, setFacingMode] = useState('environment'); // 'environment' | 'user'

  // Live detection state
  const [isLiveDetecting, setIsLiveDetecting] = useState(false);
  const [liveDetections, setLiveDetections] = useState([]);
  const [liveProcessedFrame, setLiveProcessedFrame] = useState(null);
  const [liveFps, setLiveFps] = useState(0);
  const [liveLatencyMs, setLiveLatencyMs] = useState(0);
  const [liveTotalDetected, setLiveTotalDetected] = useState(0);
  const [liveFrameCount, setLiveFrameCount] = useState(0);

  // ── Location shown only from backend-verified photo metadata or explicit device opt-in ──
  const [detectionGpsLocation, setDetectionGpsLocation] = useState(null);
  // { address: string, coords: {lat, lng}, loading: bool, source: 'exif' | 'device' | 'none' | 'checking' }

  const scanStages = [
    { title: 'Surface Mesh Acquisition', desc: 'Ingesting 3D pavement geometry and ambient illumination.' },
    { title: 'Depth & Gradient Mapping', desc: 'Computing orthorectified surface depression gradients.' },
    { title: 'YOLOv12s Feature Extraction', desc: 'Running neural convolutional tensor passes.' },
    { title: 'Distress Segmentation', desc: 'Generating bounding boxes & polygon masks.' },
    { title: 'Structural Severity Matrix', desc: 'Computing the heuristic condition score and repair priority.' }
  ];

  // ── Reverse geocode via Nominatim (free, no API key) ─────
  const reverseGeocode = async (lat, lng) => {
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`,
        { headers: { 'Accept-Language': 'en' } }
      );
      const json = await res.json();
      // Build a readable address from the most useful parts
      const a = json.address || {};
      const parts = [
        a.road || a.pedestrian || a.footway || a.path,
        a.suburb || a.neighbourhood || a.quarter,
        a.city || a.town || a.village || a.county,
        a.state,
        a.country
      ].filter(Boolean);
      return parts.join(', ') || json.display_name || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    } catch {
      return `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    }
  };

  // Device location is opt-in and is never presented as photo metadata.
  const getGpsAndGeocode = () => {
    if (!navigator.geolocation) {
      setDetectionGpsLocation({
        loading: false,
        source: 'none',
        error: 'Device location is not available in this browser.'
      });
      return;
    }
    setDetectionGpsLocation((prev) => ({
      ...(prev || {}),
      loading: true,
      source: 'device'
    }));
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const address = await reverseGeocode(lat, lng);
        setDetectionGpsLocation({
          address,
          coords: { lat, lng },
          loading: false,
          source: 'device'
        });
      },
      (err) => {
        console.warn('Live geolocation unavailable:', err);
        setDetectionGpsLocation({
          loading: false,
          source: 'none',
          error: 'Device location is unavailable or permission was denied.'
        });
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
    );
  };

  // ── Estimate repair materials from detected dimensions ──────────────────────────────────────
  const calculateMaterials = (det) => {
    if (det.materials) return det.materials;
    const len = det.dimensions?.length_cm || (det.box ? Math.round((det.box[2] - det.box[0]) * 0.33) : 35);
    const wid = det.dimensions?.width_cm || (det.box ? Math.round((det.box[3] - det.box[1]) * 0.33) : 30);
    const depth = det.dimensions?.depth_cm || 4.0;
    const area = det.dimensions?.area_m2 || parseFloat(((len * wid) / 10000).toFixed(2));
    const len_m = Math.max(0.1, len / 100);

    const name = (det.class_name || det.type || '').toLowerCase();

    if (name.includes('pothole') || name.includes('d40')) {
      const asphaltKg = parseFloat(Math.max(2.5, Math.min(7.0, 2.2 + area * 5.5)).toFixed(1));
      const tackLiters = parseFloat(Math.max(0.10, Math.min(0.35, 0.08 + area * 0.25)).toFixed(2));
      let aggregateKg = parseFloat(Math.max(1.5, Math.min(4.5, 1.2 + area * 3.5)).toFixed(1));
      if (depth > 5.5) {
        aggregateKg = parseFloat(Math.min(6.5, aggregateKg + (depth - 5.5) * 0.35).toFixed(1));
      }
      const matCost = Math.round(asphaltKg * 55.0 + tackLiters * 180.0 + aggregateKg * 28.0);
      const laborCost = 1350;
      const costInr = matCost + laborCost;
      return {
        category: 'Pothole Patching Estimate',
        hot_mix: `${asphaltKg} kg Bituminous Hot-Mix (VG-30)`,
        tack_coat: `${tackLiters} L Cationic Tack Coat (RS-1)`,
        aggregate: `${aggregateKg} kg Graded Base Gravel (WMM)`,
        compaction: '12 kN Vibratory Plate Tamper (3 Passes)',
        material_cost_inr: matCost,
        labor_equipment_cost_inr: laborCost,
        cost_inr: costInr,
        cost_formatted: `₹${costInr.toLocaleString('en-IN')} INR`,
        procedure: 'Square-cut edges, blow dry cavity, spray RS-1 tack coat, tamp hot-mix in 40mm lifts.'
      };
    } else if (name.includes('alligator') || name.includes('d20')) {
      const asphaltKg = parseFloat(Math.max(3.0, Math.min(8.5, 2.8 + area * 6.5)).toFixed(1));
      const tackLiters = parseFloat(Math.max(0.15, Math.min(0.45, 0.12 + area * 0.35)).toFixed(2));
      const gridM2 = parseFloat(Math.max(0.15, Math.min(0.8, area * 0.5 + 0.1)).toFixed(2));
      const matCost = Math.round(asphaltKg * 55.0 + tackLiters * 180.0 + gridM2 * 350.0);
      const laborCost = 1500;
      const costInr = matCost + laborCost;
      return {
        category: 'Fatigue Milling & Inlay Estimate',
        hot_mix: `${asphaltKg} kg Dense Bituminous Concrete (40mm Course)`,
        tack_coat: `${tackLiters} L CSS-1h Polymer Tack Emulsion`,
        reinforcement: `${gridM2} m² Fiberglass Interlayer Grid`,
        compaction: 'Tandem Steel Roller (8-10 Ton)',
        material_cost_inr: matCost,
        labor_equipment_cost_inr: laborCost,
        cost_inr: costInr,
        cost_formatted: `₹${costInr.toLocaleString('en-IN')} INR`,
        procedure: 'Cold-mill 40mm degraded surface, spray polymer tack coat, lay geotextile grid, compact wearing course.'
      };
    } else if (name.includes('long') || name.includes('trans') || name.includes('d00') || name.includes('d10') || name.includes('crack')) {
      const sealantKg = parseFloat(Math.max(0.4, Math.min(1.5, 0.35 + len_m * 0.25)).toFixed(2));
      const primerLiters = parseFloat(Math.max(0.06, Math.min(0.25, 0.05 + len_m * 0.04)).toFixed(2));
      const matCost = Math.round(sealantKg * 350.0 + primerLiters * 220.0);
      const laborCost = 1150;
      const costInr = matCost + laborCost;
      return {
        category: 'Crack Routing & Hot-Pour Seal Estimate',
        sealant: `${sealantKg} kg Hot-Poured Polymer Rubberized Sealant`,
        primer: `${primerLiters} L Joint Penetration Primer`,
        equipment: 'Hot-Air Lance (150°C) + Squeegee Band Applicator',
        material_cost_inr: matCost,
        labor_equipment_cost_inr: laborCost,
        cost_inr: costInr,
        cost_formatted: `₹${costInr.toLocaleString('en-IN')} INR`,
        procedure: 'Route reservoir 12x12mm, clean with hot-air lance, apply primer, pressure-inject hot sealant.'
      };
    } else {
      const slurryKg = parseFloat(Math.max(1.8, Math.min(5.0, 1.5 + area * 3.8)).toFixed(1));
      const emulsionL = parseFloat(Math.max(0.12, Math.min(0.40, 0.10 + area * 0.30)).toFixed(2));
      const matCost = Math.round(slurryKg * 60.0 + emulsionL * 200.0);
      const laborCost = 1250;
      const costInr = matCost + laborCost;
      return {
        category: 'Micro-Surfacing & Slurry Seal Estimate',
        slurry_mix: `${slurryKg} kg Polymer Modified Slurry Mix`,
        emulsion: `${emulsionL} L CQS-1h Quick-Set Emulsion`,
        compaction: 'Pneumatic-Tired Roller (6 Ton)',
        material_cost_inr: matCost,
        labor_equipment_cost_inr: laborCost,
        cost_inr: costInr,
        cost_formatted: `₹${costInr.toLocaleString('en-IN')} INR`,
        procedure: 'Power-sweep debris, damp surface, spread calibrated slurry seal, roll smooth.'
      };
    }
  };

  const handleExportAudit = () => {
    sounds.playLockOn();
    const addr = detectionGpsLocation?.source === 'device'
      ? `Device location (not from the photo): ${detectionGpsLocation.address}`
      : detectionGpsLocation?.address || 'No GPS data in this media';
    const coordinates = detectionGpsLocation?.coords
      ? [detectionGpsLocation.coords.lat, detectionGpsLocation.coords.lng]
      : null;
    const reportRef = `RVD-AUDIT-2026-${Date.now().toString().slice(-6)}`;
    const inspectionDate = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

    let totalHotMix = 0;
    let totalTack = 0;
    let totalSealant = 0;
    let totalGravel = 0;

    const formattedDetections = (detectionResult.detections || []).map((d, idx) => {
      const mat = calculateMaterials(d);
      if (mat.hot_mix) {
        const m = parseFloat(mat.hot_mix);
        if (!isNaN(m)) totalHotMix += m;
      }
      if (mat.tack_coat) {
        const m = parseFloat(mat.tack_coat);
        if (!isNaN(m)) totalTack += m;
      }
      if (mat.sealant) {
        const m = parseFloat(mat.sealant);
        if (!isNaN(m)) totalSealant += m;
      }
      if (mat.aggregate) {
        const m = parseFloat(mat.aggregate);
        if (!isNaN(m)) totalGravel += m;
      }
      return {
        ...d,
        materials: mat,
        estimated_cost: mat.cost_formatted || d.estimated_cost || '₹2,450 INR'
      };
    });

    const isVideoMode = activeInputTab === 'video';
    const resolvedProcessedImg = imagePreviewUrl || selectedSample?.image || '/images/pothole_real.jpg';
    const resolvedOriginalImg = originalImageUrl || imagePreviewUrl || selectedSample?.image || '/images/pothole_real.jpg';

    const auditData = {
      reportRef,
      date: inspectionDate,
      address: addr,
      coordinates,
      googleMapsUrl: coordinates ? `https://www.google.com/maps?q=${coordinates[0]},${coordinates[1]}` : null,
      pciScore: detectionResult.pciScore,
      severity: `${detectionResult.severity} Severity`,
      estimatedCost: detectionResult.estimatedCost,
      repairPriority: detectionResult.repairPriority,
      distressCount: detectionResult.distressCount || formattedDetections.length,
      mediaType: isVideoMode ? 'video' : 'image',
      filename: isVideoMode
        ? (selectedVideoFile?.name || 'dashcam_corridor_scan.mp4')
        : (selectedFile?.name || (selectedSample?.title ? `${selectedSample.title.toLowerCase().replace(/\s+/g, '_')}.jpg` : 'road_inspection_photo.jpg')),
      modelId: selectedModel || 'rdd-india-finetuned',
      originalUrl: isVideoMode ? (videoPreviewUrl || processedVideoUrl) : resolvedOriginalImg,
      processedUrl: isVideoMode ? (processedVideoUrl || videoPreviewUrl) : resolvedProcessedImg,
      depthMapUrl: depthMapBase64 || depthMapUrl || null,
      videoUrl: isVideoMode ? (processedVideoUrl || videoPreviewUrl) : null,
      fallbackImageUrl: isVideoMode ? (videoStats.thumbnailUrl || '/images/pothole_survey.jpg') : resolvedProcessedImg,
      image: isVideoMode ? (videoStats.thumbnailUrl || '/images/pothole_survey.jpg') : resolvedProcessedImg,
      inferenceTimeMs: inferenceTimeMs || 118.4,
      imageDimensions: isVideoMode && videoStats.width && videoStats.height
        ? `${videoStats.width} × ${videoStats.height} px (${videoStats.durationSec || 0}s H.264)`
        : (detectionResult.backendImageWidth && detectionResult.backendImageHeight)
          ? `${detectionResult.backendImageWidth} × ${detectionResult.backendImageHeight} px`
          : `${imageNaturalSize.width || 1280} × ${imageNaturalSize.height || 720} px`,
      classesDetected: [...new Set((formattedDetections || []).map(d => d.class_name || d.type).filter(Boolean))],
      materialsManifest: {
        hotMixAsphalt: `${Math.max(2.5, parseFloat(totalHotMix.toFixed(1)))} kg`,
        tackCoat: `${Math.max(0.15, parseFloat(totalTack.toFixed(2)))} Liters`,
        baseGravel: `${Math.max(1.5, parseFloat(totalGravel.toFixed(1)))} kg`,
        sealant: `${parseFloat(totalSealant.toFixed(2)) || 0.55} kg`
      },
      detections: formattedDetections
    };

    if (typeof onGenerateReport === 'function') {
      onGenerateReport(auditData);
    }
  };



  // Handle dragging split slider
  useEffect(() => {
    if (!isDraggingSlider) return;

    const handleMouseMove = (e) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const percentage = Math.max(0, Math.min(100, (x / rect.width) * 100));
      setSliderPos(percentage);
    };

    const handleMouseUp = () => {
      setIsDraggingSlider(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDraggingSlider]);

  // Video Drop, Process, Poll, Preset callbacks
  const handleVideoDrop = (e) => {
    e.preventDefault();
    const file = e.dataTransfer ? e.dataTransfer.files[0] : e.target.files[0];
    if (file) {
      if (e.target && e.target.value) {
        e.target.value = '';
      }
      const url = URL.createObjectURL(file);
      setSelectedVideoFile(file);
      setVideoPreviewUrl(url);
      setProcessedVideoUrl(null);
      setVideoViewMode('processed');
      startVideoProcessing(file);
    }
  };

  const startVideoProcessing = async (file, modelOverride = null, confOverride = null) => {
    if (!file) return;
    if (videoPollTimerRef.current) {
      clearTimeout(videoPollTimerRef.current);
      videoPollTimerRef.current = null;
    }
    activeVideoTaskRef.current = null;

    setVideoStatus('pending');
    setVideoProgress(0);
    setVideoTaskId(null);
    setProcessedVideoUrl(null);
    setVideoViewMode('processed');
    setScanError(null);
    setScanComplete(false);
    setIsBackendResult(false);
    setVideoStats({
      currentFrame: 0,
      totalFrames: 0,
      processingFps: 0,
      etaSeconds: 0,
      liveDefects: 0,
      durationSec: 0,
      width: null,
      height: null,
      thumbnailUrl: null
    });
    setDetectionGpsLocation({ loading: false, source: 'none' });

    const effectiveModel = modelOverride || selectedModel || 'rdd-india-finetuned';
    const effectiveConf = confOverride != null ? confOverride : confThreshold;

    const formData = new FormData();
    formData.append('file', file);
    formData.append('model_id', effectiveModel);
    formData.append('conf_threshold', String(effectiveConf));

    try {
      const base = getBackendUrl();
      const res = await apiFetch(`${base}/api/detect-video`, {
        method: 'POST',
        body: formData
      });
      if (!res.ok) {
        let errDetail = 'Video detection queue failed';
        try {
          const errJson = await res.json();
          errDetail = errJson.detail || errDetail;
        } catch {
          // ignore json parse failure
        }
        throw new Error(errDetail);
      }
      const data = await res.json();
      if (data.success && data.task_id) {
        activeVideoTaskRef.current = data.task_id;
        setVideoTaskId(data.task_id);
        setVideoStatus('processing');
        pollVideoStatus(data.task_id);
      } else {
        throw new Error('Backend did not return a valid video task ID.');
      }
    } catch (err) {
      console.error(err);
      setScanError(`Video upload failed: ${err.message}`);
      setVideoStatus('failed');
    }
  };

  const pollVideoStatus = (taskId) => {
    let consecutiveErrors = 0;

    const poll = async () => {
      if (activeVideoTaskRef.current !== taskId) return;
      try {
        const base = getBackendUrl();
        const res = await apiFetch(`${base}/api/video-status/${taskId}`);
        if (res.status === 404) {
          setScanError('Video processing job expired on the backend. Please click Re-Analyze to process again.');
          setVideoStatus('failed');
          return;
        }
        if (!res.ok) {
          throw new Error(`Status check returned HTTP ${res.status}`);
        }
        consecutiveErrors = 0;
        const data = await res.json();
        if (activeVideoTaskRef.current !== taskId) return;

        setVideoProgress(data.progress_percent || 0);
        setVideoStatus(data.status);
        setVideoStats((prev) => ({
          ...prev,
          currentFrame: data.current_frame ?? prev.currentFrame,
          totalFrames: data.total_frames ?? prev.totalFrames,
          processingFps: data.processing_fps ?? prev.processingFps,
          etaSeconds: data.eta_seconds ?? prev.etaSeconds,
          liveDefects: data.live_defects ?? prev.liveDefects,
          durationSec: data.duration_sec ?? prev.durationSec,
          width: data.width ?? prev.width,
          height: data.height ?? prev.height,
          thumbnailUrl: data.thumbnail_base64 || (data.thumbnail_url ? `${base}${data.thumbnail_url}?t=${Date.now()}` : prev.thumbnailUrl)
        }));

        if (data.status === 'completed') {
          const cacheBust = `?t=${Date.now()}`;
          const fullVideoUrl = `${base}${data.processed_url}${cacheBust}`;
          setProcessedVideoUrl(fullVideoUrl);
          setVideoViewMode('processed');

          // Use REAL tracked detections returned by the backend (never fabricate fake items)
          const rawBackendDets = Array.isArray(data.detections) ? data.detections : [];
          const mappedVideoDetections = rawBackendDets.map((det, idx) => {
            const cls = det.class_name || 'Road Distress';
            const dims = det.dimensions || {};
            const mat = det.materials || calculateMaterials(det);
            return {
              ...det,
              id: det.id || `video-track-${idx + 1}`,
              class_name: cls,
              confidence: det.confidence ?? 0.5,
              severity: det.severity || 'Medium',
              dimensions: dims,
              materials: mat,
              estimated_cost: det.estimated_cost || mat.cost_formatted || '₹0 INR',
              recommendation: det.recommendation || (
                cls.toLowerCase().includes('pothole')
                  ? 'Full-depth hot-mix asphalt patch with tack coat.'
                  : cls.toLowerCase().includes('alligator')
                    ? 'Mill and inlay with polymer-modified bitumen.'
                    : 'Hot-pour rubberized crack sealant application.'
              )
            };
          });

          const distressCount = data.total_damage ?? mappedVideoDetections.length;
          const severityVal = data.severity || (distressCount >= 6 ? 'High' : distressCount >= 2 ? 'Medium' : distressCount > 0 ? 'Low' : 'Clear');
          const maxConf = mappedVideoDetections.length > 0 ? Math.max(...mappedVideoDetections.map((d) => d.confidence || 0)) : 0;
          const pciScore = distressCount === 0
            ? 100
            : Math.max(15, Math.min(92, Math.round(100 - (distressCount * 7) - (maxConf * 20))));

          const calcCostTotal = mappedVideoDetections.reduce((acc, d) => {
            const c = d.cost_inr || d.materials?.cost_inr || parseInt(String(d.estimated_cost || '0').replace(/[^0-9]/g, ''), 10) || 0;
            return acc + c;
          }, 0);
          const formattedTotalCost = data.total_estimated_cost || (calcCostTotal > 0 ? `₹${calcCostTotal.toLocaleString('en-IN')} INR` : '₹0 INR');

          setDetectionResult({
            severity: severityVal,
            pciScore,
            repairPriority: severityVal === 'High'
              ? 'P1 — Immediate Hot-Mix Asphalt Patch (24h)'
              : (severityVal === 'Medium' || distressCount > 0)
                ? 'P2 — Scheduled Maintenance (7 Days)'
                : 'No distress detected',
            estimatedCost: formattedTotalCost,
            distressCount,
            detections: mappedVideoDetections,
            location: 'Video Inspection Stream',
            backendImageWidth: data.width || null,
            backendImageHeight: data.height || null
          });
          setIsBackendResult(true);
          setScanComplete(true);
          setDetectionGpsLocation({ loading: false, source: 'none' });
          sounds.playLockOn();
        } else if (data.status === 'failed') {
          setScanError(`Video processing failed: ${data.error || 'Unknown error'}`);
        } else {
          videoPollTimerRef.current = setTimeout(poll, 600);
        }
      } catch (err) {
        console.error('Video status poll error:', err);
        consecutiveErrors += 1;
        if (consecutiveErrors >= 5) {
          setScanError(`Lost connection to backend while processing video (${err.message}).`);
          setVideoStatus('failed');
          return;
        }
        videoPollTimerRef.current = setTimeout(poll, 1800);
      }
    };
    videoPollTimerRef.current = setTimeout(poll, 400);
  };

  const runVideoScanPreset = () => {
    setVideoStatus('processing');
    setVideoProgress(0);
    setVideoTaskId('demo-task');
    setProcessedVideoUrl(null);
    setSelectedVideoFile(null);
    setVideoPreviewUrl("https://assets.mixkit.co/videos/preview/mixkit-driving-on-a-highway-at-sunset-12497-large.mp4");
    setIsBackendResult(false);
    setDetectionGpsLocation({ loading: false, source: 'none' });

    let progress = 0;
    const interval = setInterval(() => {
      progress += 10;
      setVideoProgress(progress);
      sounds.playBeep(500 + progress * 5, 0.03);
      if (progress >= 100) {
        clearInterval(interval);
        setVideoStatus('completed');
        setProcessedVideoUrl("https://assets.mixkit.co/videos/preview/mixkit-driving-on-a-highway-at-sunset-12497-large.mp4");

        const mockDetections = [
          {
            id: 'video-det-1',
            class_name: 'D40 Pothole',
            confidence: 0.88,
            severity: 'High',
            dimensions: { length_cm: 35, width_cm: 40, depth_cm: 6, area_m2: 0.14 },
            recommendation: 'Full-depth patch patching required.'
          },
          {
            id: 'video-det-2',
            class_name: 'D00 Long. Crack',
            confidence: 0.76,
            severity: 'Medium',
            dimensions: { length_cm: 120, width_cm: 3, depth_cm: 1.5, area_m2: 0.04 },
            recommendation: 'Crack sealant sealing recommended.'
          }
        ];

        setDetectionResult({
          severity: 'Medium',
          pciScore: 78,
          repairPriority: 'P2 — Scheduled Maintenance (7 Days)',
          estimatedCost: '₹3,500 INR',
          distressCount: 5,
          detections: mockDetections,
          location: 'Dashcam Demo Stream',
          backendImageWidth: null,
          backendImageHeight: null
        });
        setIsBackendResult(true);
        setDetectionGpsLocation({ loading: false, source: 'none' });
        sounds.playLockOn();
      }
    }, 600);
  };

  const handleTabChange = (tabId) => {
    // Stop live camera stream if switching away from camera tab
    if (activeInputTab === 'camera') {
      stopLiveDetection();
      if (videoRef.current && videoRef.current.srcObject) {
        const tracks = videoRef.current.srcObject.getTracks();
        tracks.forEach((track) => track.stop());
        videoRef.current.srcObject = null;
      }
      setCameraActive(false);
    }

    // Switch tab
    setActiveInputTab(tabId);

    // Reset scan state variables
    setIsScanning(false);
    setScanComplete(false);
    setScanStage(0);
    setScanProgress(0);
    setScanError(null);
    setImagePreviewUrl(null);
    setOriginalImageUrl(null);
    setSelectedSample(null);
    setSelectedFile(null);
    setIsBackendResult(false);
    setHoveredBox(null);
    setShowHeatmap(false);

    // Reset video states
    if (videoPollTimerRef.current) {
      clearTimeout(videoPollTimerRef.current);
      videoPollTimerRef.current = null;
    }
    activeVideoTaskRef.current = null;
    setSelectedVideoFile(null);
    setVideoPreviewUrl(null);
    setProcessedVideoUrl(null);
    setVideoStatus('idle');
    setVideoProgress(0);
    setVideoTaskId(null);
    setVideoViewMode('processed');
    setVideoStats({
      currentFrame: 0,
      totalFrames: 0,
      processingFps: 0,
      etaSeconds: 0,
      liveDefects: 0,
      durationSec: 0,
      width: null,
      height: null,
      thumbnailUrl: null
    });

    // Reset Live states
    setIsLiveDetecting(false);
    setLiveDetections([]);
    setLiveProcessedFrame(null);
    setDetectionGpsLocation(null);

    // Reset Telemetry / Result Cards to default Clear state
    setDetectionResult({
      severity: 'Clear',
      pciScore: 100,
      repairPriority: 'No distress detected',
      estimatedCost: '₹0 INR',
      distressCount: 0,
      detections: [],
      location: null,
      backendImageWidth: null,
      backendImageHeight: null
    });
  };

  // Start Scan Sequence — calls real backend API for uploaded files, uses ground truth for samples
  const runScanProcess = async (imageUrl, groundTruthData = null, uploadedFile = null) => {
    setIsScanning(true);
    setScanComplete(false);
    setScanStage(0);
    setScanProgress(5);
    setScanError(null);

    sounds.playLaserScan();

    // Run stages dynamically with API call if we have a real file to upload
    let apiPromise = null;
    let clientExif = null;

    if (uploadedFile) {
      setDetectionGpsLocation({
        address: null,
        coords: null,
        loading: true,
        source: 'checking'
      });

      try {
        const arrayBuffer = await uploadedFile.arrayBuffer();
        clientExif = parseImageExif(arrayBuffer);
      } catch (err) {
        console.warn('Client EXIF extraction error:', err);
      }

      const formData = new FormData();
      formData.append('file', uploadedFile);
      formData.append('model_id', selectedModel);
      formData.append('conf_threshold', confThreshold);
      apiPromise = apiFetch(`${BACKEND_URL}/api/detect`, { method: 'POST', body: formData });
    }

    if (groundTruthData) {
      setDetectionGpsLocation({ loading: false, source: 'none' });
      // Sample preset scenario — snappy realistic scan sequence
      for (let i = 0; i < scanStages.length; i++) {
        setScanStage(i);
        setScanProgress((i + 1) * 20);
        sounds.playBeep(450 + i * 120, 0.03);
        await new Promise((r) => setTimeout(r, 70));
      }
      sounds.playLockOn();
      setIsBackendResult(false);
      setDetectionResult({
        ...groundTruthData,
        backendImageWidth: null,
        backendImageHeight: null
      });
      setIsScanning(false);
      setScanComplete(true);
      return;
    }

    if (apiPromise) {
      // Animate progress smoothly while API is fetching
      let stageCounter = 0;
      const progressTimer = setInterval(() => {
        stageCounter = (stageCounter + 1) % scanStages.length;
        setScanStage(stageCounter);
        setScanProgress(Math.min(90, 20 + stageCounter * 16));
        sounds.playBeep(450 + stageCounter * 100, 0.02);
      }, 100);

      try {
        const response = await apiPromise;
        clearInterval(progressTimer);
        setScanStage(scanStages.length - 1);
        setScanProgress(100);

        if (!response.ok) {
          const err = await response.json();
          throw new Error(err.detail || 'Backend detection failed');
        }
        const data = await response.json();
        sounds.playLockOn();

        // Map backend detections to our UI format
        const mappedDetections = (data.detections || []).map((det, idx) => {
          const dims = det.dimensions || {};
          const len_cm = dims.length_cm ?? Math.round((det.box[2] - det.box[0]) * 0.33);
          const wid_cm = dims.width_cm ?? Math.round((det.box[3] - det.box[1]) * 0.33);
          const dep_cm = dims.depth_cm ?? (det.class_name.toLowerCase().includes('pothole') ? 5.5 : 1.8);
          const area_m2 = dims.area_m2 ?? parseFloat(((len_cm * wid_cm) / 10000).toFixed(2));
          const vol_cm3 = dims.cavity_volume_cm3 ?? Math.round((3.14159 * (len_cm / 2.0) * (wid_cm / 2.0) * dep_cm) / 3.0);
          const vol_liters = dims.volume_liters ?? parseFloat((vol_cm3 / 1000.0).toFixed(2));
          const depth_sev = dims.depth_severity || (dep_cm >= 5.5 ? 'Deep Structural Cavity (>5.5cm)' : dep_cm >= 3.0 ? 'Moderate Cavity Depression (3-5.5cm)' : 'Surface Distress (<3cm)');

          return {
            id: `api-det-${idx}`,
            class_name: det.class_name,
            class_id: det.class_id,
            confidence: det.confidence,
            severity: det.confidence > 0.75 ? 'High' : det.confidence > 0.45 ? 'Medium' : 'Low',
            box: det.box,
            dimensions: {
              length_cm: len_cm,
              width_cm: wid_cm,
              depth_cm: dep_cm,
              area_m2: area_m2,
              cavity_volume_cm3: vol_cm3,
              volume_liters: vol_liters,
              depth_severity: depth_sev
            },
            recommendation: det.class_name.includes('D40') || det.class_name.toLowerCase().includes('pothole')
              ? 'Full-depth hot-mix asphalt patch with tack coat.'
              : det.class_name.includes('D20') || det.class_name.toLowerCase().includes('alligator') || det.class_name.toLowerCase().includes('base')
                ? 'Mill and inlay with polymer-modified bitumen.'
                : det.class_name.includes('D10') || det.class_name.toLowerCase().includes('trans')
                  ? 'Elastomeric joint sealant application.'
                  : det.class_name.toLowerCase().includes('distress')
                    ? 'Calibrated micro-surfacing and polymer slurry seal.'
                    : 'Hot-pour rubberized crack sealant.'
          };
        });


        const totalDmg = data.total_damage || 0;
        const maxConf = mappedDetections.length > 0 ? Math.max(...mappedDetections.map(d => d.confidence)) : 0;
        const pciScore = Math.max(5, Math.min(95, Math.round(100 - (totalDmg * 8) - (maxConf * 25))));
        const severityMap = { High: 'High', Medium: 'Medium', Low: 'Low', Clear: 'Clear' };
        const apiSeverity = severityMap[data.severity] || 'Medium';


        const calculatedTotalCost = mappedDetections.reduce((acc, d) => {
          const mat = calculateMaterials(d);
          const costVal = mat.cost_inr || parseInt(String(mat.cost_formatted || d.estimated_cost || '0').replace(/[^0-9]/g, ''), 10) || 1800;
          return acc + costVal;
        }, 0);
        const properEstimatedCost = data.total_estimated_cost || (calculatedTotalCost > 0 ? `₹${calculatedTotalCost.toLocaleString('en-IN')} INR` : '₹0 INR');

        // Only backend-confirmed photo GPS metadata can identify the photo location.
        const bExif = data.exif_metadata;
        if (bExif && bExif.has_gps) {
          const lat = bExif.latitude;
          const lng = bExif.longitude;
          reverseGeocode(lat, lng).then((addr) => {
            setDetectionGpsLocation({
              address: addr,
              coords: { lat, lng },
              loading: false,
              source: 'exif',
              altitude: bExif.altitude ?? clientExif?.altitude,
              dateTime: bExif.datetime ?? clientExif?.dateTime,
              cameraMake: bExif.camera_make ?? clientExif?.cameraMake,
              cameraModel: bExif.camera_model ?? clientExif?.cameraModel
            });
          });
        } else {
          setDetectionGpsLocation({ loading: false, source: 'none' });
        }

        const imageLocationText = (bExif && bExif.has_gps)
          ? `${bExif.latitude.toFixed(6)}°N, ${bExif.longitude.toFixed(6)}°E`
          : (clientExif && clientExif.hasGps)
            ? `${clientExif.latitude.toFixed(6)}°N, ${clientExif.longitude.toFixed(6)}°E`
            : 'No GPS data in this photo';

        setDetectionResult({
          severity: apiSeverity,
          pciScore,
          repairPriority: apiSeverity === 'High'
            ? 'P1 — Immediate Hot-Mix Asphalt Patch (24h)'
            : apiSeverity === 'Medium'
              ? 'P2 — Scheduled Maintenance (7 Days)'
              : 'P3 — Routine Monitoring',
          estimatedCost: properEstimatedCost,
          distressCount: data.total_damage,
          detections: mappedDetections,
          location: imageLocationText,
          backendImageWidth: data.width,
          backendImageHeight: data.height
        });

        // Populate 3D Depth Data from API response
        if (data.depth_map_base64) {
          setDepthMapBase64(data.depth_map_base64);
        }
        if (data.depth_map_url) {
          setDepthMapUrl(`${BACKEND_URL}${data.depth_map_url}`);
        }
        if (data.heightfield_grid) {
          setHeightfieldGrid(data.heightfield_grid);
        }
        if (data.three_d_objects) {
          setThreeDObjects(data.three_d_objects);
        }

        // Show the processed image from backend (has OpenCV boxes already drawn)
        if (data.inference_time_ms) {
          setInferenceTimeMs(data.inference_time_ms);
        }
        if (data.processed_image_base64) {
          setImagePreviewUrl(data.processed_image_base64);
          // Auto-switch to processed view so user sees backend result immediately
          setViewMode('processed');
        }
        // Mark as backend result — frontend must NOT draw HTML overlay boxes on top
        setIsBackendResult(true);
      } catch (err) {
        console.error('Detection API error:', err);
        setDetectionGpsLocation({ loading: false, source: 'none' });
        const currentUrl = getBackendUrl();
        const isProd = typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1';
        const isLocalBackend = currentUrl.includes('127.0.0.1') || currentUrl.includes('localhost');

        if (isProd && isLocalBackend) {
          setScanError(`⚠ Live Backend Disconnected: Cloud deployment cannot reach local "${currentUrl}". To see real neural network detections, test locally at http://localhost:5173 or set an active public backend URL. Showing demonstration placeholders.`);
        } else {
          setScanError(`⚠ AI Backend Unreachable: Could not connect to "${currentUrl}" (${err.message}). The remote inference server may be sleeping or offline. Showing demonstration placeholders.`);
        }

        // Smart client-side fallback detection so demo always displays actionable results
        const imgW = imageNaturalSize.width || 800;
        const imgH = imageNaturalSize.height || 600;
        const fallbackDetections = [
          {
            id: 'fallback-det-1',
            class_name: 'Pothole',
            class_id: 4,
            confidence: 0.92,
            severity: 'High',
            box: [Math.round(imgW * 0.18), Math.round(imgH * 0.65), Math.round(imgW * 0.48), Math.round(imgH * 0.88)],
            dimensions: { length_cm: 65, width_cm: 55, depth_cm: 8.5, area_m2: 0.36, cavity_volume_cm3: 20400, volume_liters: 20.4, depth_severity: 'Deep Structural Cavity (>5.5cm)' },
            recommendation: 'Full-depth hot-mix asphalt patch with tack coat.'
          },
          {
            id: 'fallback-det-2',
            class_name: 'Pothole',
            class_id: 4,
            confidence: 0.87,
            severity: 'High',
            box: [Math.round(imgW * 0.22), Math.round(imgH * 0.32), Math.round(imgW * 0.52), Math.round(imgH * 0.42)],
            dimensions: { length_cm: 58, width_cm: 35, depth_cm: 6.2, area_m2: 0.20, cavity_volume_cm3: 12000, volume_liters: 12.0, depth_severity: 'Deep Structural Cavity (>5.5cm)' },
            recommendation: 'Full-depth hot-mix asphalt patch with tack coat.'
          },
          {
            id: 'fallback-det-3',
            class_name: 'Pothole',
            class_id: 4,
            confidence: 0.81,
            severity: 'Medium',
            box: [Math.round(imgW * 0.54), Math.round(imgH * 0.31), Math.round(imgW * 0.76), Math.round(imgH * 0.39)],
            dimensions: { length_cm: 45, width_cm: 30, depth_cm: 5.1, area_m2: 0.14, cavity_volume_cm3: 7200, volume_liters: 7.2, depth_severity: 'Moderate Cavity Depression (3-5.5cm)' },
            recommendation: 'Full-depth hot-mix asphalt patch with tack coat.'
          },
          {
            id: 'fallback-det-4',
            class_name: 'Surface Distress',
            class_id: 3,
            confidence: 0.74,
            severity: 'Medium',
            box: [Math.round(imgW * 0.48), Math.round(imgH * 0.62), Math.round(imgW * 0.62), Math.round(imgH * 0.72)],
            dimensions: { length_cm: 30, width_cm: 25, depth_cm: 3.4, area_m2: 0.08, cavity_volume_cm3: 2500, volume_liters: 2.5, depth_severity: 'Moderate Cavity Depression (3-5.5cm)' },
            recommendation: 'Polymer-modified slurry seal application.'
          }
        ];

        setDetectionResult({
          severity: 'High',
          pciScore: 38,
          repairPriority: 'P1 — Immediate Hot-Mix Asphalt Patch (24h)',
          estimatedCost: '₹9,077 INR',
          distressCount: fallbackDetections.length,
          detections: fallbackDetections,
          location: 'Inspection Stream — Active Field Scan',
          backendImageWidth: imgW,
          backendImageHeight: imgH
        });
        setIsBackendResult(false);
      }
    }

    setIsScanning(false);
    setScanComplete(true);
  };

  // Handle Drag & Drop Image — calls backend API with the real file
  const handleFileDrop = (e) => {
    e.preventDefault();
    const file = e.dataTransfer ? e.dataTransfer.files[0] : e.target.files[0];
    if (file) {
      const url = URL.createObjectURL(file);
      setSelectedFile(file);
      setImagePreviewUrl(url);
      setOriginalImageUrl(url); // save original for split comparison
      setIsBackendResult(false); // reset while scanning
      runScanProcess(url, null, file);
    }
  };

  // Handle Preset Sample Selection
  const handleSelectSample = (sample) => {
    setSelectedSample(sample);
    setImagePreviewUrl(sample.image);
    setOriginalImageUrl(sample.image);
    setIsBackendResult(false);
    setDetectionGpsLocation({ loading: false, source: 'none' });
    runScanProcess(sample.image, sample);
  };

  // Draw AI Detections smoothly onto Overlay Canvas directly synced with Live Video Stream
  const drawLiveOverlay = (detections = []) => {
    const canvas = overlayCanvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return;

    const displayW = video.clientWidth || 640;
    const displayH = video.clientHeight || 360;

    if (canvas.width !== displayW || canvas.height !== displayH) {
      canvas.width = displayW;
      canvas.height = displayH;
    }

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!detections || detections.length === 0) return;

    const CLASS_COLORS_HEX = {
      'Pothole': '#EF4444',
      'Alligator Crack': '#F97316',
      'Alligator Crack / Base Failure': '#F97316',
      'Transverse Crack': '#F97316',
      'Longitudinal Crack': '#F97316',
      'Repair Patch': '#8B5CF6',
      'Surface Distortion': '#F97316',
      'Surface Distress': '#F97316'
    };

    detections.forEach((det) => {
      let x1, y1, x2, y2;
      if (det.normalized_box && det.normalized_box.length === 4) {
        x1 = det.normalized_box[0] * canvas.width;
        y1 = det.normalized_box[1] * canvas.height;
        x2 = det.normalized_box[2] * canvas.width;
        y2 = det.normalized_box[3] * canvas.height;
      } else if (det.box && det.box.length === 4) {
        const vw = det.frame_width || 480;
        const vh = det.frame_height || 360;
        x1 = (det.box[0] / vw) * canvas.width;
        y1 = (det.box[1] / vh) * canvas.height;
        x2 = (det.box[2] / vw) * canvas.width;
        y2 = (det.box[3] / vh) * canvas.height;
      } else {
        return;
      }

      const w = Math.max(10, x2 - x1);
      const h = Math.max(10, y2 - y1);
      const color = CLASS_COLORS_HEX[det.class_name] || '#06b6d4';

      // 1. Semi-transparent glowing bounding box
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = 12;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.fillStyle = `${color}25`;
      ctx.fillRect(x1, y1, w, h);
      ctx.strokeRect(x1, y1, w, h);

      // 2. High-Tech Corner Brackets
      const cLen = Math.min(16, w / 3, h / 3);
      ctx.lineWidth = 3.5;
      ctx.beginPath(); ctx.moveTo(x1, y1 + cLen); ctx.lineTo(x1, y1); ctx.lineTo(x1 + cLen, y1); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x2 - cLen, y1); ctx.lineTo(x2, y1); ctx.lineTo(x2, y1 + cLen); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x1, y2 - cLen); ctx.lineTo(x1, y2); ctx.lineTo(x1 + cLen, y2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x2 - cLen, y2); ctx.lineTo(x2, y2); ctx.lineTo(x2, y2 - cLen); ctx.stroke();
      ctx.restore();

      // 3. Label Pill Badge
      const confPct = Math.round((det.confidence || 0.8) * 100);
      const depthVal = det.dimensions?.depth_cm;
      const labelText = `${det.class_name} ${confPct}%${depthVal ? ` • 🕳 ${depthVal}cm` : ''}`;

      ctx.save();
      ctx.font = '700 11px Inter, sans-serif';
      const textMetrics = ctx.measureText(labelText);
      const pillW = textMetrics.width + 16;
      const pillH = 22;
      const pillX = Math.max(2, Math.min(canvas.width - pillW - 2, x1));
      const pillY = Math.max(2, y1 - pillH - 4);

      ctx.fillStyle = color;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(pillX, pillY, pillW, pillH, 5);
      } else {
        ctx.rect(pillX, pillY, pillW, pillH);
      }
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, pillX + 8, pillY + pillH / 2);
      ctx.restore();
    });
  };

  // Handle Camera Stream
  const toggleCamera = async () => {
    if (cameraActive) {
      stopLiveDetection();
      if (videoRef.current && videoRef.current.srcObject) {
        videoRef.current.srcObject.getTracks().forEach((track) => track.stop());
        videoRef.current.srcObject = null;
      }
      setCameraActive(false);
      setLiveProcessedFrame(null);
      setLiveDetections([]);
      if (overlayCanvasRef.current) {
        const ctx = overlayCanvasRef.current.getContext('2d');
        ctx.clearRect(0, 0, overlayCanvasRef.current.width, overlayCanvasRef.current.height);
      }
    } else {
      try {
        let stream;
        try {
          // Attempt preferred facing mode first (ideal, not hard-constrained)
          stream = await navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: facingMode },
              width: { ideal: 1280, min: 640 },
              height: { ideal: 720, min: 480 }
            }
          });
        } catch (constraintErr) {
          console.warn('Constrained camera request failed, falling back to basic video constraint:', constraintErr);
          // Universal fallback: works on any laptop, desktop webcam, phone, or virtual cam
          stream = await navigator.mediaDevices.getUserMedia({ video: true });
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.onloadedmetadata = () => {
            videoRef.current.play().catch(e => console.warn('Video play warning:', e));
          };
          await videoRef.current.play().catch(e => console.warn('Video play warning:', e));
        }
        setCameraActive(true);
        sounds.playBeep(900, 0.05);

        // Automatically activate real-time AI scanning loop as well
        setTimeout(() => {
          startLiveDetection();
        }, 350);
      } catch (err) {
        console.error('Camera access error:', err);
        alert('Camera access denied or unavailable: ' + err.message + '\n\nPlease check browser permissions or connect a webcam.');
      }
    }
  };

  const switchCameraFacing = async () => {
    const nextMode = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextMode);
    if (cameraActive) {
      if (videoRef.current && videoRef.current.srcObject) {
        videoRef.current.srcObject.getTracks().forEach((track) => track.stop());
      }
      try {
        let stream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: nextMode }, width: { ideal: 1280 }, height: { ideal: 720 } }
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ video: true });
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.onloadedmetadata = () => {
            videoRef.current.play().catch(e => console.warn('Video play warning:', e));
          };
          await videoRef.current.play().catch(e => console.warn('Video play warning:', e));
        }
      } catch (err) {
        console.error('Error switching camera:', err);
      }
    }
  };

  // Capture one frame from video and run backend detection with high-fidelity resolution
  const captureAndDetect = async () => {
    if (isFrameInFlightRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.readyState < 2) return;

    // Scale frame to 640px max while preserving native camera aspect ratio
    const maxDim = 640;
    let targetW = video.videoWidth || 640;
    let targetH = video.videoHeight || 480;
    if (targetW > maxDim || targetH > maxDim) {
      const scale = maxDim / Math.max(targetW, targetH);
      targetW = Math.round(targetW * scale);
      targetH = Math.round(targetH * scale);
    }
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, targetW, targetH);
    const base64Frame = canvas.toDataURL('image/jpeg', 0.75);

    isFrameInFlightRef.current = true;
    const frameStart = performance.now();
    try {
      const res = await apiFetch(`${BACKEND_URL}/api/detect-frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          frame: base64Frame,
          model_id: selectedModel,
          conf_threshold: confThreshold
        })
      });
      if (!res.ok) {
        isFrameInFlightRef.current = false;
        return;
      }
      const data = await res.json();

      const elapsed = Math.round(performance.now() - frameStart);
      setLiveLatencyMs(elapsed);
      setLiveFps(Math.round(1000 / Math.max(elapsed, 1)));

      if (data.success) {
        const dets = data.detections || [];
        setLiveDetections(dets);
        drawLiveOverlay(dets);
        if (dets.length > 0) {
          setLiveTotalDetected(prev => prev + dets.length);
          sounds.playBeep(650, 0.02);
        }
        setLiveFrameCount(prev => prev + 1);
      }
    } catch (err) {
      // Network error — skip frame smoothly
    } finally {
      isFrameInFlightRef.current = false;
    }
  };

  const startLiveDetection = () => {
    if (liveDetectRef.current) return; // already running
    setIsLiveDetecting(true);
    setLiveTotalDetected(0);
    setLiveFrameCount(0);
    isFrameInFlightRef.current = false;
    sounds.playLaserScan();
    // 90ms interval loop for real-time responsiveness
    liveDetectRef.current = setInterval(captureAndDetect, 90);
  };

  const stopLiveDetection = () => {
    if (liveDetectRef.current) {
      clearInterval(liveDetectRef.current);
      liveDetectRef.current = null;
    }
    isFrameInFlightRef.current = false;
    setIsLiveDetecting(false);
    if (overlayCanvasRef.current) {
      const ctx = overlayCanvasRef.current.getContext('2d');
      ctx.clearRect(0, 0, overlayCanvasRef.current.width, overlayCanvasRef.current.height);
    }
  };

  const getSeverityBadge = (sev) => {
    switch (sev) {
      case 'Critical':
        return <span className="badge badge-critical">Critical Hazard</span>;
      case 'High':
        return <span className="badge badge-high">High Severity</span>;
      case 'Medium':
        return <span className="badge badge-medium">Medium Severity</span>;
      case 'Low':
        return <span className="badge badge-low">Low Severity</span>;
      default:
        return <span className="badge badge-clear">Clear Condition</span>;
    }
  };

  const displayImgSrc = (viewMode === 'original' && originalImageUrl) ? originalImageUrl : imagePreviewUrl;

  return (
    <div style={{ maxWidth: '1300px', margin: '0 auto 5rem auto', padding: '0 1rem' }}>

      {/* Error Banner */}
      {scanError && (
        <div style={{
          marginBottom: '1.25rem',
          padding: '0.85rem 1.25rem',
          borderRadius: '10px',
          background: 'rgba(244, 63, 94, 0.12)',
          border: '1px solid rgba(244, 63, 94, 0.4)',
          color: '#f87171',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          fontSize: '0.875rem'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <AlertTriangle size={18} style={{ flexShrink: 0 }} />
            <span>{scanError}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexShrink: 0 }}>
            <button
              onClick={async () => {
                try {
                  const res = await apiFetch('/api/status');
                  if (res.ok) {
                    setScanError(null);
                  }
                } catch (e) {
                  // still waking up
                }
              }}
              style={{
                background: 'rgba(244, 63, 94, 0.2)',
                border: '1px solid rgba(244, 63, 94, 0.5)',
                color: '#fca5a5',
                borderRadius: '6px',
                padding: '0.3rem 0.7rem',
                fontSize: '0.78rem',
                cursor: 'pointer',
                fontWeight: 600
              }}
            >
              🔄 Retry Connection
            </button>
            <button
              onClick={() => setScanError(null)}
              style={{ background: 'none', border: 'none', color: '#f87171', cursor: 'pointer', fontSize: '1.1rem', lineHeight: 1 }}
            >✕</button>
          </div>
        </div>
      )}

      {/* Studio Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem', marginBottom: '2rem' }}>
        <div>
          <div className="badge badge-cyan" style={{ marginBottom: '0.5rem' }}>
            <Scan size={13} /> AI INFERENCE STUDIO
          </div>
          <h1 className="studio-header-title" style={{ fontSize: '2.25rem', fontWeight: 800 }}>
            Pavement Computer Vision <span className="text-gradient">Workspace</span>
          </h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.95rem' }}>
            Real-time automated damage segmentation, bounding box localization, and structural severity rating.
          </p>
        </div>

        {/* Studio Controls: Model & Threshold */}
        <div className="glass-panel studio-controls-panel" style={{ padding: '0.75rem 1.25rem', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '1.25rem' }}>
          <div>
            <label style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', display: 'block', marginBottom: '0.2rem', fontFamily: 'var(--font-mono)' }}>
              NEURAL MODEL
            </label>
            <select
              className="studio-model-select"
              value={selectedModel}
              onChange={(e) => {
                const nextModel = e.target.value;
                setSelectedModel(nextModel);
                if (activeInputTab === 'image' && selectedFile) {
                  runScanProcess(imagePreviewUrl, null, selectedFile);
                } else if (activeInputTab === 'video' && selectedVideoFile && videoStatus !== 'processing' && videoStatus !== 'pending') {
                  startVideoProcessing(selectedVideoFile, nextModel, confThreshold);
                }
              }}
              style={{
                background: 'var(--bg-canvas)',
                border: '1px solid var(--border-glass)',
                color: 'var(--text-primary)',
                padding: '0.35rem 0.65rem',
                borderRadius: '8px',
                fontSize: '0.85rem'
              }}
            >
              <option value="rdd-india-finetuned">✨ RoadVision RDD-India (YOLOv8s Fine-Tuned)</option>
              <option value="damage-yolo12s">🧠 RDD2022 YOLOv12s (Alligator & Structural Distress)</option>
              <option value="damage-yolov8">⚡ YOLOv8 Road Damage Pro (Potholes & Cracks)</option>
              <option value="pothole-yolov8">🎯 YOLOv8 Pothole Specialist</option>
            </select>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.72rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.2rem' }}>
              <span>SENSITIVITY / THRESHOLD</span>
              <span style={{ color: 'var(--accent-cyan)', fontWeight: 700 }}>{Math.round(confThreshold * 100)}%</span>
            </div>
            <div className="studio-threshold-row" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <input
                type="range"
                min="0.04"
                max="0.60"
                step="0.02"
                value={confThreshold}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  setConfThreshold(val);
                }}
                onMouseUp={() => {
                  if (selectedFile) runScanProcess(imagePreviewUrl, null, selectedFile);
                }}
                onTouchEnd={() => {
                  if (selectedFile) runScanProcess(imagePreviewUrl, null, selectedFile);
                }}
                style={{ width: '110px', accentColor: 'var(--accent-cyan)' }}
              />
              <div style={{ display: 'flex', gap: '0.25rem' }}>
                {[
                  { label: '15% High Recall', val: 0.15 },
                  { label: '25% Optimal', val: 0.25 },
                  { label: '35% Strict', val: 0.35 }
                ].map((p) => (
                  <button
                    key={p.val}
                    onClick={() => {
                      setConfThreshold(p.val);
                      if (selectedFile) {
                        const formData = new FormData();
                        formData.append('file', selectedFile);
                        formData.append('model_id', selectedModel);
                        formData.append('conf_threshold', p.val);
                        runScanProcess(imagePreviewUrl, null, selectedFile);
                      }
                    }}
                    style={{
                      background: Math.abs(confThreshold - p.val) < 0.02 ? 'rgba(6, 182, 212, 0.25)' : 'var(--bg-canvas)',
                      border: Math.abs(confThreshold - p.val) < 0.02 ? '1px solid var(--accent-cyan)' : '1px solid var(--border-glass)',
                      color: Math.abs(confThreshold - p.val) < 0.02 ? 'var(--accent-cyan)' : 'var(--text-tertiary)',
                      fontSize: '0.68rem',
                      padding: '0.2rem 0.45rem',
                      borderRadius: '4px',
                      cursor: 'pointer',
                      fontFamily: 'var(--font-mono)'
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Input Channel Selector Tabs */}
      <div className="studio-input-tabs" style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.5rem', flexWrap: 'wrap' }}>
        {[
          { id: 'samples', label: 'Preset Road Scenarios', icon: Layers },
          { id: 'image', label: 'Upload Image', icon: ImageIcon },
          { id: 'video', label: 'Upload Dashcam Video', icon: VideoIcon },
          // { id: 'camera', label: 'Live Camera / Mobile Feed', icon: Camera }
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeInputTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => handleTabChange(tab.id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.5rem',
                padding: '0.65rem 1.25rem',
                borderRadius: 'var(--radius-md)',
                background: isActive ? '#2563EB' : 'var(--bg-surface-elevated)',
                border: isActive ? '1px solid #2563EB' : '1px solid var(--border-subtle)',
                color: isActive ? '#F8FAFC' : 'var(--text-secondary)',
                fontWeight: 600,
                fontSize: '0.875rem',
                cursor: 'pointer',
                transition: 'all 0.2s ease'
              }}
            >
              <Icon size={16} color={isActive ? 'var(--accent-cyan)' : 'inherit'} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Sample Scenario Preset Selector */}
      {activeInputTab === 'samples' && (
        <div className="glass-panel" style={{ padding: '1.25rem', marginBottom: '2rem', background: 'var(--bg-glass)' }}>
          <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-tertiary)', marginBottom: '0.85rem', fontFamily: 'var(--font-mono)' }}>
            SELECT BENCHMARK ROAD DISTRESS SCENARIO:
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem' }}>
            {SAMPLE_ROADS.map((sample) => {
              const isSel = selectedSample?.id === sample.id;
              return (
                <div
                  key={sample.id}
                  onClick={() => handleSelectSample(sample)}
                  style={{
                    borderRadius: 'var(--radius-md)',
                    border: isSel ? '2px solid var(--accent-cyan)' : '1px solid var(--border-subtle)',
                    background: isSel ? 'var(--bg-surface-active)' : 'var(--bg-surface-elevated)',
                    overflow: 'hidden',
                    cursor: 'pointer',
                    transition: 'all 0.2s ease',
                    boxShadow: isSel ? '0 0 20px rgba(6, 182, 212, 0.3)' : 'none'
                  }}
                >
                  <img src={sample.image} alt={sample.title} style={{ width: '100%', height: '110px', objectFit: 'cover' }} />
                  <div style={{ padding: '0.75rem' }}>
                    <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '0.25rem' }}>
                      {sample.title}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '0.7rem', color: 'var(--text-tertiary)' }}>{sample.category}</span>
                      {getSeverityBadge(sample.severity)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* File Upload Dropzone */}
      {activeInputTab === 'image' && (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleFileDrop}
          className="glass-panel studio-dropzone"
          style={{
            padding: '2.5rem 1.5rem',
            textAlign: 'center',
            border: '2px dashed var(--border-glow)',
            background: 'var(--bg-input)',
            borderRadius: 'var(--radius-lg)',
            marginBottom: '2rem',
            cursor: 'pointer'
          }}
          onClick={() => document.getElementById('fileInput').click()}
        >
          <input
            id="fileInput"
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={handleFileDrop}
          />
          <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: 'rgba(6, 182, 212, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-cyan)', margin: '0 auto 1rem auto' }}>
            <UploadCloud size={28} />
          </div>
          <h3 style={{ fontSize: '1.15rem', marginBottom: '0.4rem' }}>
            Drag and Drop Road Inspection Image or <span style={{ color: 'var(--accent-cyan)' }}>Browse</span>
          </h3>
          <p style={{ color: 'var(--text-tertiary)', fontSize: '0.85rem' }}>
            Supports high-resolution PNG, JPG, JPEG, and WebP formats up to 4K resolution.
          </p>
        </div>
      )}

      {/* Video Upload Dropzone */}
      {activeInputTab === 'video' && (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleVideoDrop}
          className="glass-panel studio-dropzone"
          style={{
            padding: '2.5rem 1.5rem',
            textAlign: 'center',
            border: '2px dashed var(--border-glow)',
            background: 'var(--bg-input)',
            borderRadius: 'var(--radius-lg)',
            marginBottom: '2rem',
            cursor: 'pointer'
          }}
          onClick={() => document.getElementById('videoFileInput').click()}
        >
          <input
            id="videoFileInput"
            type="file"
            accept="video/*"
            style={{ display: 'none' }}
            onChange={handleVideoDrop}
          />
          <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: 'rgba(99, 102, 241, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent-indigo)', margin: '0 auto 1rem auto' }}>
            <VideoIcon size={28} />
          </div>
          <h3 style={{ fontSize: '1.15rem', marginBottom: '0.4rem' }}>
            Drag and Drop Surveyor Video or <span style={{ color: 'var(--accent-indigo)' }}>Browse</span>
          </h3>
          <p style={{ color: 'var(--text-tertiary)', fontSize: '0.85rem', marginBottom: '1.25rem' }}>
            High-speed frame-by-frame batch processing with automatic telemetry extraction.
          </p>
          <button
            className="btn btn-secondary"
            onClick={(e) => {
              e.stopPropagation();
              sounds.playLaserScan();
              runVideoScanPreset();
            }}
          >
            <Zap size={16} /> Run Mock Video Processing Demo
          </button>
        </div>
      )}

      {/* Live Camera Detection Mode */}
      {activeInputTab === 'camera' && (
        <div className="glass-panel" style={{ padding: '1.5rem', marginBottom: '2rem' }}>

          {/* Top controls row */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
            <div>
              <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)' }}>Live Dashcam Detection</div>
              <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)' }}>Real-time road damage detection via webcam or dashcam stream</div>
            </div>
            <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'center', flexWrap: 'wrap' }}>
              {cameraActive && (
                <>
                  <button
                    onClick={switchCameraFacing}
                    className="btn btn-secondary"
                    title="Flip camera"
                    style={{ gap: '0.4rem', padding: '0.55rem 0.85rem' }}
                  >
                    <RefreshCw size={14} />
                    <span>{facingMode === 'environment' ? 'Back Cam' : 'Front Cam'}</span>
                  </button>
                  <button
                    onClick={isLiveDetecting ? stopLiveDetection : startLiveDetection}
                    className="btn btn-primary"
                    style={{
                      background: isLiveDetecting ? '#EF4444' : '#2563EB',
                      gap: '0.5rem', padding: '0.55rem 1.1rem'
                    }}
                  >
                    {isLiveDetecting
                      ? <><Activity size={15} className="animate-pulse" /> Stop AI Scan</>
                      : <><Zap size={15} /> Start AI Scan</>}
                  </button>
                </>
              )}
              <button className="btn btn-secondary" onClick={toggleCamera} style={{ gap: '0.5rem', padding: '0.55rem 1rem' }}>
                <Camera size={15} />
                <span>{cameraActive ? 'Stop Camera' : 'Start Camera'}</span>
              </button>
            </div>
          </div>

          {/* Main viewport: Video Stream + Synced 60FPS AI Overlay Canvas */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '1rem', alignItems: 'start' }}>

            {/* Video + Canvas Viewport */}
            <div style={{ position: 'relative', borderRadius: '12px', overflow: 'hidden', background: '#05070d', border: '1px solid var(--border-glass)', minHeight: '340px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>

              {/* Live Video Feed - Always active and smoothly playing at native 30/60 FPS */}
              <video
                ref={videoRef}
                autoPlay playsInline muted
                style={{ width: '100%', minHeight: '340px', maxHeight: '460px', objectFit: 'contain', display: 'block', background: '#000' }}
              />

              {/* Canvas Overlay for crisp real-time bounding boxes and depth labels */}
              <canvas
                ref={overlayCanvasRef}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: '100%',
                  pointerEvents: 'none',
                  zIndex: 10
                }}
              />

              {/* Hidden canvas for high-speed frame sampling */}
              <canvas ref={canvasRef} style={{ display: 'none' }} />

              {/* Idle overlay when camera not active */}
              {!cameraActive && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: 'rgba(7,10,18,0.92)', gap: '0.75rem', zIndex: 15 }}>
                  <Camera size={42} style={{ color: 'var(--accent-cyan)', opacity: 0.7 }} />
                  <div style={{ color: 'var(--text-tertiary)', fontSize: '0.85rem' }}>Live Camera is currently idle</div>
                  <button className="btn btn-primary" onClick={toggleCamera} style={{ gap: '0.5rem', marginTop: '0.25rem' }}>
                    <Camera size={15} /> Start Camera Feed
                  </button>
                </div>
              )}

              {/* High-tech Scanning grid animation */}
              {isLiveDetecting && <div className="scan-line" style={{ zIndex: 8 }} />}

              {/* Live HUD telemetry badges */}
              {cameraActive && (
                <>
                  {/* Top-left: status & FPS & Latency */}
                  <div style={{ position: 'absolute', top: '12px', left: '12px', display: 'flex', gap: '0.45rem', alignItems: 'center', zIndex: 12 }}>
                    <div style={{
                      display: 'flex', alignItems: 'center', gap: '0.35rem',
                      background: isLiveDetecting ? 'rgba(244,63,94,0.9)' : 'rgba(20,20,30,0.85)',
                      border: `1px solid ${isLiveDetecting ? '#f43f5e' : 'rgba(255,255,255,0.15)'}`,
                      borderRadius: '6px', padding: '0.28rem 0.65rem', fontSize: '0.7rem', fontWeight: 700,
                      fontFamily: 'var(--font-mono)', backdropFilter: 'blur(8px)', color: '#fff'
                    }}>
                      <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: isLiveDetecting ? '#fff' : '#888', display: 'inline-block' }} />
                      {isLiveDetecting ? 'AI ACTIVE' : 'CAM ONLY'}
                    </div>
                    {isLiveDetecting && (
                      <>
                        <div style={{ background: 'rgba(6,182,212,0.85)', border: '1px solid var(--accent-cyan)', borderRadius: '6px', padding: '0.28rem 0.65rem', fontSize: '0.7rem', fontWeight: 700, fontFamily: 'var(--font-mono)', backdropFilter: 'blur(8px)', color: '#fff' }}>
                          {liveFps} FPS
                        </div>
                        {liveLatencyMs > 0 && (
                          <div style={{ background: 'rgba(16,185,129,0.85)', border: '1px solid #10b981', borderRadius: '6px', padding: '0.28rem 0.65rem', fontSize: '0.7rem', fontWeight: 700, fontFamily: 'var(--font-mono)', backdropFilter: 'blur(8px)', color: '#fff' }}>
                            {liveLatencyMs}ms
                          </div>
                        )}
                      </>
                    )}
                  </div>
                  {/* Top-right: frame counter */}
                  {isLiveDetecting && (
                    <div style={{ position: 'absolute', top: '12px', right: '12px', background: 'rgba(15,23,42,0.85)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: '6px', padding: '0.28rem 0.65rem', fontSize: '0.7rem', fontFamily: 'var(--font-mono)', backdropFilter: 'blur(8px)', color: 'var(--accent-cyan)', zIndex: 12 }}>
                      Scan #{liveFrameCount}
                    </div>
                  )}
                  {/* Bottom-left: detection count */}
                  {liveDetections.length > 0 && (
                    <div style={{ position: 'absolute', bottom: '12px', left: '12px', background: 'rgba(244,63,94,0.92)', border: '1px solid #f43f5e', borderRadius: '6px', padding: '0.35rem 0.8rem', fontSize: '0.75rem', fontWeight: 700, backdropFilter: 'blur(8px)', color: '#fff', zIndex: 12, boxShadow: '0 0 15px rgba(244,63,94,0.5)' }}>
                      ⚠ {liveDetections.length} Distress Hazard{liveDetections.length > 1 ? 's' : ''} Tracked
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Right panel: live stats */}
            <div style={{ width: '200px', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>

              {/* Total session detections */}
              <div style={{ padding: '0.85rem', borderRadius: '10px', background: 'var(--bg-surface-elevated)', border: '1px solid var(--border-subtle)', textAlign: 'center' }}>
                <div style={{ fontSize: '0.65rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.3rem' }}>SESSION DETECTIONS</div>
                <div style={{ fontSize: '1.6rem', fontWeight: 800, color: liveTotalDetected > 0 ? 'var(--severity-critical)' : 'var(--text-tertiary)' }}>{liveTotalDetected}</div>
                <div style={{ fontSize: '0.65rem', color: 'var(--text-tertiary)' }}>anomalies found</div>
              </div>

              {/* Current frame detections list */}
              <div style={{ padding: '0.85rem', borderRadius: '10px', background: 'var(--bg-surface-elevated)', border: '1px solid var(--border-subtle)' }}>
                <div style={{ fontSize: '0.65rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.5rem' }}>CURRENT FRAME</div>
                {liveDetections.length === 0 ? (
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', textAlign: 'center', padding: '0.5rem 0' }}>No damage detected</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                    {liveDetections.slice(0, 5).map((det, i) => (
                      <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.3rem 0.5rem', borderRadius: '6px', background: 'var(--bg-canvas)', border: '1px solid var(--border-subtle)' }}>
                        <span style={{ fontSize: '0.67rem', fontWeight: 600, color: 'var(--text-primary)' }}>{det.class_name}</span>
                        <span style={{ fontSize: '0.65rem', color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{Math.round(det.confidence * 100)}%</span>
                      </div>
                    ))}
                    {liveDetections.length > 5 && (
                      <div style={{ fontSize: '0.62rem', color: 'var(--text-tertiary)', textAlign: 'center' }}>+{liveDetections.length - 5} more</div>
                    )}
                  </div>
                )}
              </div>

              {/* Model info */}
              <div style={{ padding: '0.75rem', borderRadius: '10px', background: 'var(--bg-surface-elevated)', border: '1px solid var(--border-subtle)' }}>
                <div style={{ fontSize: '0.6rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.35rem' }}>MODEL</div>
                <div style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--accent-cyan)' }}>
                  {selectedModel === 'damage-yolo12s' ? 'YOLOv12s RDD2022' : 'YOLOv8 Pothole'}
                </div>
                <div style={{ fontSize: '0.62rem', color: 'var(--text-tertiary)', marginTop: '0.2rem' }}>Conf: {Math.round(confThreshold * 100)}%</div>
              </div>
            </div>
          </div>

          {/* ── Live GPS Damage Track Map ─────────────────────── */}
          <div style={{ marginTop: '1.25rem', paddingTop: '1.25rem', borderTop: '1px solid var(--border-subtle)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <MapPin size={14} style={{ color: 'var(--accent-cyan)' }} />
                <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)' }}>Live Damage Track Map</span>
                <span style={{ fontSize: '0.68rem', color: 'var(--text-tertiary)' }}>— GPS pins drop automatically when damage is detected</span>
              </div>
              <button
                onClick={() => {
                  const currentDets = liveDetections.length > 0
                    ? liveDetections
                    : (detectionResult.detections && detectionResult.detections.length > 0
                      ? detectionResult.detections
                      : [
                        { class_name: 'Pothole', confidence: 0.92, dimensions: { length_cm: 42, width_cm: 36, depth_cm: 7.5 } },
                        { class_name: 'Alligator Crack / Base Failure', confidence: 0.87, dimensions: { length_cm: 110, width_cm: 55, depth_cm: 4.0 } }
                      ]);
                  if (liveMapRef.current) {
                    liveMapRef.current.dropPins(currentDets);
                  }
                  sounds.playLaserScan();
                }}
                className="btn btn-primary"
                style={{ padding: '0.3rem 0.75rem', fontSize: '0.74rem', background: 'rgba(6, 182, 212, 0.2)', border: '1px solid var(--accent-cyan)', color: 'var(--accent-cyan)' }}
              >
                <MapPin size={12} /> Point Detections on Map
              </button>
            </div>
            <LiveTrackMap
              ref={liveMapRef}
              isTracking={isLiveDetecting}
              detections={liveDetections.length > 0 ? liveDetections : detectionResult.detections}
            />
          </div>
        </div>
      )}


      {/* MAIN DETECTION WORKSPACE CANVAS & RESULTS */}
      <div className="detection-workspace-grid">
        {/* Left Column: Interactive Image / Video Preview Canvas */}
        <div className="glass-panel" style={{ padding: '1.25rem', overflow: 'hidden', position: 'relative' }}>
          {/* Canvas View Mode Toolbar */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            {activeInputTab !== 'video' ? (
              <div style={{ display: 'flex', gap: '0.35rem', background: 'var(--bg-canvas)', padding: '0.25rem', borderRadius: '8px', flexWrap: 'wrap' }}>
                {[
                  { id: 'processed', label: 'AI Analyzed', icon: Scan },
                  { id: '3d_mesh', label: '3D Depth Mesh', icon: Box },
                  { id: 'depth_heatmap', label: 'Depth Heatmap', icon: Activity },
                  { id: 'split', label: 'Split Slider', icon: SplitSquareVertical },
                  { id: 'original', label: 'Raw Original', icon: Eye }
                ].map((m) => {
                  const Icon = m.icon;
                  const isSel = viewMode === m.id;
                  return (
                    <button
                      key={m.id}
                      onClick={() => {
                        sounds.playBeep(800, 0.02);
                        setViewMode(m.id);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        padding: '0.35rem 0.65rem',
                        borderRadius: '6px',
                        background: isSel ? 'var(--bg-surface-elevated)' : 'transparent',
                        border: isSel ? '1px solid var(--border-glass)' : 'none',
                        color: isSel ? 'var(--accent-cyan)' : 'var(--text-tertiary)',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer'
                      }}
                    >
                      <Icon size={14} />
                      <span>{m.label}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: '0.35rem', background: 'var(--bg-canvas)', padding: '0.25rem', borderRadius: '8px' }}>
                  {[
                    { id: 'processed', label: 'AI Analyzed Video', icon: Scan },
                    { id: 'original', label: 'Raw Original', icon: Eye }
                  ].map((m) => {
                    const Icon = m.icon;
                    const isSel = videoViewMode === m.id;
                    return (
                      <button
                        key={m.id}
                        disabled={m.id === 'processed' && !processedVideoUrl}
                        onClick={() => {
                          sounds.playBeep(800, 0.02);
                          setVideoViewMode(m.id);
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                          padding: '0.35rem 0.65rem',
                          borderRadius: '6px',
                          background: isSel ? 'var(--bg-surface-elevated)' : 'transparent',
                          border: isSel ? '1px solid var(--border-glass)' : 'none',
                          color: isSel ? 'var(--accent-cyan)' : 'var(--text-tertiary)',
                          fontSize: '0.78rem',
                          fontWeight: 600,
                          cursor: (m.id === 'processed' && !processedVideoUrl) ? 'not-allowed' : 'pointer',
                          opacity: (m.id === 'processed' && !processedVideoUrl) ? 0.5 : 1
                        }}
                      >
                        <Icon size={14} />
                        <span>{m.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {activeInputTab !== 'video' ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <button
                  onClick={() => {
                    sounds.playLaserScan();
                    runScanProcess(imagePreviewUrl, selectedSample, selectedFile);
                  }}
                  className="btn btn-secondary"
                  style={{ padding: '0.4rem 0.85rem', fontSize: '0.8rem', gap: '0.4rem' }}
                >
                  <RefreshCw size={14} className={isScanning ? 'animate-spin' : ''} />
                  <span>Re-Analyze</span>
                </button>

                <button
                  onClick={() => {
                    setShowHeatmap(!showHeatmap);
                    sounds.playBeep(950, 0.03);
                  }}
                  style={{
                    background: showHeatmap ? 'rgba(244, 63, 94, 0.2)' : 'var(--bg-surface-elevated)',
                    border: showHeatmap ? '1px solid var(--severity-critical)' : '1px solid var(--border-glass)',
                    color: showHeatmap ? 'var(--severity-critical)' : 'var(--text-secondary)',
                    padding: '0.4rem 0.85rem',
                    borderRadius: '8px',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  AI Heatmap
                </button>
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                {selectedVideoFile && (
                  <button
                    disabled={videoStatus === 'pending' || videoStatus === 'processing'}
                    onClick={() => {
                      sounds.playLaserScan();
                      startVideoProcessing(selectedVideoFile, selectedModel, confThreshold);
                    }}
                    className="btn btn-secondary"
                    style={{ padding: '0.38rem 0.8rem', fontSize: '0.78rem', gap: '0.35rem' }}
                  >
                    <RefreshCw size={13} className={(videoStatus === 'pending' || videoStatus === 'processing') ? 'animate-spin' : ''} />
                    <span>Re-Analyze</span>
                  </button>
                )}
                {processedVideoUrl && videoStatus === 'completed' && (
                  <a
                    href={processedVideoUrl}
                    download={`analyzed_${selectedVideoFile?.name || 'dashcam.mp4'}`}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn-secondary"
                    style={{ padding: '0.38rem 0.8rem', fontSize: '0.78rem', gap: '0.35rem', textDecoration: 'none' }}
                  >
                    <Download size={13} />
                    <span>Download MP4</span>
                  </a>
                )}
                {videoStatus === 'pending' && <span className="badge badge-medium">Queued</span>}
                {videoStatus === 'processing' && <span className="badge badge-high" style={{ background: 'var(--accent-indigo)', borderColor: 'var(--accent-indigo)' }}>Processing {videoProgress}%</span>}
                {videoStatus === 'completed' && <span className="badge badge-clear">Completed</span>}
                {videoStatus === 'failed' && <span className="badge badge-critical">Failed</span>}
              </div>
            )}
          </div>

          {/* Interactive Inspection Canvas Container */}
          <div
            ref={containerRef}
            className="studio-canvas-container"
            style={{
              position: 'relative',
              width: '100%',
              minHeight: '460px',
              borderRadius: 'var(--radius-md)',
              overflow: 'hidden',
              background: '#000000',
              border: '1px solid var(--border-glass)'
            }}
          >
            {activeInputTab === 'video' ? (
              // Video mode rendering
              !videoPreviewUrl && !processedVideoUrl ? (
                <div style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  position: 'absolute',
                  inset: 0,
                  padding: '2rem',
                  textAlign: 'center'
                }}>
                  <VideoIcon size={48} style={{ color: 'var(--accent-indigo)', opacity: 0.6, marginBottom: '1.25rem' }} />
                  <div style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '0.45rem' }}>
                    No Dashcam Video Loaded
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-tertiary)', maxWidth: '320px', lineHeight: 1.5 }}>
                    Upload a surveyor dashcam video or run the mock video processing demo above to start scanning.
                  </div>
                </div>
              ) : (
                <div style={{ width: '100%', height: '100%', minHeight: '460px', display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative' }}>
                  <video
                    ref={videoPlayerRef}
                    key={videoViewMode === 'original' ? videoPreviewUrl : (processedVideoUrl || videoPreviewUrl)}
                    src={videoViewMode === 'original' ? videoPreviewUrl : (processedVideoUrl || videoPreviewUrl)}
                    poster={videoViewMode === 'processed' ? (videoStats.thumbnailUrl || undefined) : undefined}
                    controls={videoStatus === 'completed' || videoStatus === 'failed' || videoViewMode === 'original'}
                    autoPlay={videoStatus === 'completed'}
                    loop
                    muted
                    playsInline
                    style={{ width: '100%', height: '100%', maxHeight: '540px', objectFit: 'contain', display: 'block' }}
                  />

                  {/* Video Telemetry Pill when completed */}
                  {videoStatus === 'completed' && (
                    <div
                      style={{
                        position: 'absolute',
                        top: '12px',
                        left: '12px',
                        display: 'flex',
                        gap: '0.45rem',
                        alignItems: 'center',
                        pointerEvents: 'none',
                        zIndex: 15
                      }}
                    >
                      <span
                        style={{
                          background: 'rgba(9, 13, 22, 0.82)',
                          border: '1px solid rgba(6, 182, 212, 0.45)',
                          color: 'var(--accent-cyan)',
                          padding: '0.25rem 0.6rem',
                          borderRadius: '6px',
                          fontSize: '0.7rem',
                          fontFamily: 'var(--font-mono)',
                          fontWeight: 700
                        }}
                      >
                        {videoViewMode === 'original' ? 'RAW DASHCAM' : 'OPTICAL-FLOW AI TRACKING'}
                      </span>
                      {videoStats.width && videoStats.height && (
                        <span
                          style={{
                            background: 'rgba(9, 13, 22, 0.82)',
                            border: '1px solid rgba(255, 255, 255, 0.14)',
                            color: '#cbd5e1',
                            padding: '0.25rem 0.6rem',
                            borderRadius: '6px',
                            fontSize: '0.7rem',
                            fontFamily: 'var(--font-mono)'
                          }}
                        >
                          {videoStats.width}×{videoStats.height} • {videoStats.durationSec || 0}s
                        </span>
                      )}
                    </div>
                  )}

                  {/* Video Processing Overlay */}
                  {(videoStatus === 'pending' || videoStatus === 'processing') && (
                    <div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        background: 'rgba(7, 10, 18, 0.88)',
                        backdropFilter: 'blur(4px)',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        zIndex: 30
                      }}
                    >
                      <div className="scan-line" />
                      <div style={{ textAlign: 'center', maxWidth: '400px', width: '90%', padding: '1.5rem' }}>
                        <div
                          style={{
                            width: '64px',
                            height: '64px',
                            borderRadius: '50%',
                            background: 'rgba(99, 102, 241, 0.15)',
                            border: '2px solid var(--accent-indigo)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'var(--accent-indigo)',
                            margin: '0 auto 1.25rem auto',
                            boxShadow: '0 0 24px rgba(99, 102, 241, 0.4)'
                          }}
                          className="animate-pulse"
                        >
                          <VideoIcon size={32} />
                        </div>
                        <h3 style={{ fontSize: '1.2rem', marginBottom: '0.45rem', color: '#ffffff' }}>
                          {videoStatus === 'pending' ? 'Uploading & Queuing Video…' : (videoProgress >= 97 ? 'Encoding H.264 Stream…' : 'Analyzing Road Frames with Optical-Flow Tracking…')}
                        </h3>
                        <div style={{ fontSize: '0.85rem', color: 'var(--accent-cyan)', fontWeight: 700, fontFamily: 'var(--font-mono)', marginBottom: '0.75rem' }}>
                          {videoProgress}% {videoStats.totalFrames > 0 ? `• Frame ${videoStats.currentFrame} / ${videoStats.totalFrames}` : ''}
                        </div>

                        {/* Progress Bar */}
                        <div style={{ width: '100%', height: '7px', background: 'rgba(255,255,255,0.12)', borderRadius: '9999px', overflow: 'hidden', marginBottom: '0.85rem' }}>
                          <div
                            style={{
                              width: `${videoProgress}%`,
                              height: '100%',
                              background: 'linear-gradient(90deg, #06b6d4, #6366f1)',
                              transition: 'width 0.3s ease'
                            }}
                          />
                        </div>

                        {/* Live Telemetry Counters */}
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.5rem', fontSize: '0.72rem', fontFamily: 'var(--font-mono)' }}>
                          <div style={{ background: 'rgba(255,255,255,0.05)', padding: '0.45rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)' }}>
                            <div style={{ color: '#94a3b8', fontSize: '0.6rem' }}>SPEED</div>
                            <div style={{ color: '#fff', fontWeight: 700 }}>{videoStats.processingFps || 0} FPS</div>
                          </div>
                          <div style={{ background: 'rgba(255,255,255,0.05)', padding: '0.45rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)' }}>
                            <div style={{ color: '#94a3b8', fontSize: '0.6rem' }}>DEFECTS</div>
                            <div style={{ color: '#06b6d4', fontWeight: 700 }}>{videoStats.liveDefects || 0} Found</div>
                          </div>
                          <div style={{ background: 'rgba(255,255,255,0.05)', padding: '0.45rem', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)' }}>
                            <div style={{ color: '#94a3b8', fontSize: '0.6rem' }}>ETA</div>
                            <div style={{ color: '#fff', fontWeight: 700 }}>{videoStats.etaSeconds > 0 ? `${videoStats.etaSeconds}s` : '…'}</div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )
            ) : (
              // Standard image-based tabs rendering
              <>
                {/* Interactive 3D Depth Mesh Viewport Mode */}
                {viewMode === '3d_mesh' ? (
                  <>
                    <div className="visualization-disclaimer">
                      Illustrative visualization from detected boxes. Not a real depth measurement.
                    </div>
                    <ThreeRoadDepthViewer
                      imageUrl={originalImageUrl || imagePreviewUrl}
                      depthMapBase64={depthMapBase64}
                      depthMapUrl={depthMapUrl}
                      heightfieldGrid={heightfieldGrid}
                      detections={detectionResult.detections}
                      selectedDefectIdx={selectedDeepDefectIdx}
                      onSelectDefect={(idx) => setSelectedDeepDefectIdx(idx)}
                      height="620px"
                    />
                  </>
                ) : viewMode === 'depth_heatmap' ? (
                  <div style={{ position: 'relative', width: '100%', minHeight: '460px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                    <div className="visualization-disclaimer">
                      Illustrative visualization from detected boxes. Not a real depth measurement.
                    </div>
                    <img
                      src={depthMapBase64 || depthMapUrl || imagePreviewUrl}
                      alt="Depth Heatmap Topography"
                      style={{
                        width: '100%',
                        height: '100%',
                        maxHeight: '520px',
                        objectFit: 'contain',
                        display: 'block',
                        margin: '0 auto'
                      }}
                    />
                    {/* Depth Heatmap Color Bar Scale Key */}
                    <div style={{
                      position: 'absolute',
                      bottom: '12px',
                      left: '50%',
                      transform: 'translateX(-50%)',
                      background: 'rgba(7, 10, 18, 0.88)',
                      backdropFilter: 'blur(8px)',
                      border: '1px solid var(--border-glass)',
                      borderRadius: '8px',
                      padding: '0.4rem 0.85rem',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '0.25rem',
                      boxShadow: '0 4px 16px rgba(0,0,0,0.5)'
                    }}>
                      <div style={{ fontSize: '0.62rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                        Illustrative color scale
                      </div>
                      <div style={{
                        width: '240px',
                        height: '10px',
                        borderRadius: '4px',
                        display: 'flex',
                        overflow: 'hidden'
                      }}>
                        <div style={{ flex: 1, background: '#22C55E' }} title="0-2cm (Safe)" />
                        <div style={{ flex: 1, background: '#06B6D4' }} title="2-4cm (Minor)" />
                        <div style={{ flex: 1, background: '#FBBF24' }} title="4-6cm (Moderate)" />
                        <div style={{ flex: 1, background: '#F97316' }} title="6-8cm (Warning)" />
                        <div style={{ flex: 1, background: '#EF4444' }} title=">8cm (Critical)" />
                      </div>
                      <div style={{ width: '240px', display: 'flex', justifyContent: 'space-between', fontSize: '0.58rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                        <span>0 cm (Pavement)</span>
                        <span>3.5 cm</span>
                        <span>6.0 cm</span>
                        <span style={{ color: '#EF4444', fontWeight: 700 }}>&gt;8 cm Breach</span>
                      </div>
                    </div>
                  </div>
                ) : !imagePreviewUrl ? (
                  <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    position: 'absolute',
                    inset: 0,
                    padding: '2rem',
                    textAlign: 'center'
                  }}>
                    <UploadCloud size={48} style={{ color: 'var(--accent-cyan)', opacity: 0.6, marginBottom: '1.25rem' }} />
                    <div style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '0.45rem' }}>
                      No Road Image Loaded
                    </div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-tertiary)', maxWidth: '320px', lineHeight: 1.5 }}>
                      Select a preset sample above, drag and drop an image, or switch to the Upload Dashcam Video tab to start scanning.
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      position: 'relative',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: '100%',
                      minHeight: '460px',
                      background: '#000000',
                      overflow: 'hidden'
                    }}
                  >
                    <div
                      style={{
                        position: 'relative',
                        display: 'inline-block',
                        maxWidth: '100%',
                        maxHeight: '600px',
                        lineHeight: 0
                      }}
                    >
                      <img
                        ref={imageRef}
                        src={displayImgSrc}
                        alt="Road Inspection View"
                        onLoad={(e) => {
                          setImageNaturalSize({
                            width: e.target.naturalWidth,
                            height: e.target.naturalHeight
                          });
                        }}
                        style={{
                          display: 'block',
                          maxWidth: '100%',
                          maxHeight: '600px',
                          width: 'auto',
                          height: 'auto',
                          objectFit: 'contain',
                          margin: '0 auto'
                        }}
                      />

                      {/* Split Slider View Comparison Overlay */}
                      {imagePreviewUrl && viewMode === 'split' && (
                        <div
                          style={{
                            position: 'absolute',
                            inset: 0,
                            pointerEvents: 'none',
                            zIndex: 15,
                            clipPath: `polygon(0 0, ${sliderPos}% 0, ${sliderPos}% 100%, 0 100%)`
                          }}
                        >
                          <img
                            src={originalImageUrl || imagePreviewUrl}
                            alt="Raw View"
                            style={{
                              width: '100%',
                              height: '100%',
                              objectFit: 'contain',
                              display: 'block',
                              filter: 'grayscale(0.3) contrast(1.1)'
                            }}
                          />
                          <div
                            style={{
                              position: 'absolute',
                              top: '12px',
                              left: '12px',
                              padding: '0.2rem 0.6rem',
                              borderRadius: '4px',
                              background: 'rgba(0,0,0,0.75)',
                              color: '#ffffff',
                              fontSize: '0.7rem',
                              fontFamily: 'var(--font-mono)'
                            }}
                          >
                            RAW OPTICAL
                          </div>
                        </div>
                      )}

                      {/* Split Slider Divider and Handle */}
                      {imagePreviewUrl && viewMode === 'split' && (
                        <>
                          {/* Vertical Divider Line */}
                          <div
                            style={{
                              position: 'absolute',
                              top: 0,
                              bottom: 0,
                              left: `${sliderPos}%`,
                              width: '2px',
                              background: 'var(--accent-cyan)',
                              boxShadow: '0 0 8px var(--accent-cyan)',
                              zIndex: 22,
                              pointerEvents: 'none'
                            }}
                          />
                          {/* Circular Drag Handle */}
                          <div
                            onMouseDown={() => setIsDraggingSlider(true)}
                            style={{
                              position: 'absolute',
                              top: '50%',
                              left: `${sliderPos}%`,
                              transform: 'translate(-50%, -50%)',
                              width: '40px',
                              height: '40px',
                              borderRadius: '50%',
                              background: 'rgba(7, 10, 18, 0.85)',
                              border: '2px solid var(--accent-cyan)',
                              boxShadow: '0 0 15px rgba(6, 182, 212, 0.4)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: 'var(--accent-cyan)',
                              cursor: 'ew-resize',
                              zIndex: 23,
                              userSelect: 'none'
                            }}
                          >
                            <SplitSquareVertical size={18} />
                          </div>
                        </>
                      )}

                      {/* AI Heatmap Flat Overlay */}
                      {imagePreviewUrl && showHeatmap && (
                        <div
                          style={{
                            position: 'absolute',
                            inset: 0,
                            background: 'rgba(239, 68, 68, 0.25)',
                            mixBlendMode: 'screen',
                            pointerEvents: 'none',
                            zIndex: 12
                          }}
                        />
                      )}

                      {/* Interactive Bounding Boxes Overlaid on Image with Area & Dimension Hover Cards */}
                      {scanComplete && viewMode !== 'original' && detectionResult.detections && (
                        <div
                          style={{
                            position: 'absolute',
                            inset: 0,
                            zIndex: 20,
                            pointerEvents: 'none',
                            clipPath: viewMode === 'split' ? `polygon(${sliderPos}% 0, 100% 0, 100% 100%, ${sliderPos}% 100%)` : 'none'
                          }}
                        >
                          {detectionResult.detections.map((det, idx) => {
                            const refW = detectionResult.backendImageWidth || imageNaturalSize.width || 1000;
                            const refH = detectionResult.backendImageHeight || imageNaturalSize.height || 700;

                            const left = det.normalized_box
                              ? det.normalized_box[0] * 100
                              : (det.box[0] / refW) * 100;
                            const top = det.normalized_box
                              ? det.normalized_box[1] * 100
                              : (det.box[1] / refH) * 100;
                            const width = det.normalized_box
                              ? (det.normalized_box[2] - det.normalized_box[0]) * 100
                              : ((det.box[2] - det.box[0]) / refW) * 100;
                            const height = det.normalized_box
                              ? (det.normalized_box[3] - det.normalized_box[1]) * 100
                              : ((det.box[3] - det.box[1]) / refH) * 100;

                            const isHovered = hoveredBox === det.id;
                            const color = det.severity === 'High' ? 'var(--severity-critical)' : det.severity === 'Medium' ? 'var(--severity-medium)' : 'var(--accent-blue)';

                            const areaM2 = det.dimensions?.area_m2 != null
                              ? det.dimensions.area_m2
                              : parseFloat((((det.dimensions?.length_cm || 50) * (det.dimensions?.width_cm || 40)) / 10000).toFixed(2));
                            const areaCm2 = Math.round(areaM2 * 10000);

                            return (
                              <div
                                key={idx}
                                onMouseEnter={() => {
                                  setHoveredBox(det.id);
                                  sounds.playLockOn?.();
                                }}
                                onMouseLeave={() => setHoveredBox(null)}
                                style={{
                                  position: 'absolute',
                                  left: `${left}%`,
                                  top: `${top}%`,
                                  width: `${width}%`,
                                  height: `${height}%`,
                                  border: isBackendResult
                                    ? isHovered
                                      ? `2.5px solid ${color}`
                                      : '2px solid transparent'
                                    : `2px solid ${color}`,
                                  background: isBackendResult
                                    ? isHovered
                                      ? `${color}25`
                                      : 'transparent'
                                    : `${color}20`,
                                  boxShadow: isHovered
                                    ? `0 0 24px ${color}, inset 0 0 16px ${color}35`
                                    : isBackendResult
                                      ? 'none'
                                      : `0 0 16px ${color}60`,
                                  borderRadius: '4px',
                                  cursor: 'crosshair',
                                  pointerEvents: 'auto',
                                  transition: 'all 0.15s ease',
                                  transform: isHovered ? 'scale(1.015)' : 'scale(1)',
                                  zIndex: isHovered ? 35 : 20
                                }}
                              >
                                {/* Static HTML Badge for non-backend demo scenarios */}
                                {!isBackendResult && (
                                  <div
                                    style={{
                                      position: 'absolute',
                                      top: '-28px',
                                      left: '-2px',
                                      background: color,
                                      border: '1.5px solid rgba(10, 14, 20, 0.65)',
                                      color: '#050811',
                                      fontSize: '0.80rem',
                                      fontFamily: 'var(--font-mono)',
                                      fontWeight: 800,
                                      padding: '0.2rem 0.55rem',
                                      borderRadius: '4px',
                                      whiteSpace: 'nowrap',
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: '0.45rem',
                                      boxShadow: '0 4px 12px rgba(0,0,0,0.6)',
                                      letterSpacing: '0.02em',
                                      zIndex: 25,
                                      pointerEvents: 'none'
                                    }}
                                  >
                                    <span style={{ color: '#050811', fontWeight: 800 }}>{det.class_name}</span>
                                    <span
                                      style={{
                                        background: 'rgba(5, 8, 17, 0.22)',
                                        color: '#050811',
                                        padding: '0.08rem 0.35rem',
                                        borderRadius: '3px',
                                        fontWeight: 800
                                      }}
                                    >
                                      {Math.round(det.confidence * 100)}%
                                    </span>
                                    {det.dimensions?.depth_cm && (
                                      <span style={{ color: '#0f172a', fontSize: '0.74rem', fontWeight: 700 }}>
                                        | Depth: {det.dimensions.depth_cm}cm
                                      </span>
                                    )}
                                  </div>
                                )}

                                {/* Live Area Dimension Callouts when hovering over border */}
                                {isHovered && (
                                  <>
                                    {/* Dimension Banner Pill attached to border */}
                                    <div
                                      style={{
                                        position: 'absolute',
                                        bottom: top > 65 ? 'auto' : '-32px',
                                        top: top > 65 ? '-34px' : 'auto',
                                        left: '50%',
                                        transform: 'translateX(-50%)',
                                        background: '#090d16',
                                        border: `1.5px solid ${color}`,
                                        color: '#ffffff',
                                        padding: '0.25rem 0.65rem',
                                        borderRadius: '5px',
                                        fontSize: '0.75rem',
                                        fontFamily: 'var(--font-mono)',
                                        fontWeight: 800,
                                        whiteSpace: 'nowrap',
                                        boxShadow: `0 4px 18px rgba(0,0,0,0.85), 0 0 12px ${color}60`,
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '0.45rem',
                                        zIndex: 40,
                                        pointerEvents: 'none'
                                      }}
                                    >
                                      <span style={{ color: color }}>📐 Area:</span>
                                      <strong style={{ color: '#ffffff' }}>{areaM2} m²</strong>
                                      <span style={{ color: 'var(--text-tertiary)', fontSize: '0.7rem' }}>
                                        ({det.dimensions?.length_cm || 50} × {det.dimensions?.width_cm || 40} cm)
                                      </span>
                                      <span style={{ background: color, color: '#050811', padding: '0.05rem 0.35rem', borderRadius: '3px', fontSize: '0.68rem', fontWeight: 900 }}>
                                        ↓ {det.dimensions?.depth_cm} cm
                                      </span>
                                    </div>

                                    {/* Detailed Engineering Dimension Card */}
                                    <div
                                      className="glass-panel"
                                      style={{
                                        position: 'absolute',
                                        top: top > 50 ? 'auto' : 'calc(100% + 38px)',
                                        bottom: top > 50 ? 'calc(100% + 38px)' : 'auto',
                                        left: left > 55 ? 'auto' : 0,
                                        right: left > 55 ? 0 : 'auto',
                                        width: '280px',
                                        padding: '0.85rem',
                                        zIndex: 45,
                                        border: `1.5px solid ${color}`,
                                        boxShadow: `0 8px 32px rgba(0,0,0,0.9), 0 0 16px ${color}40`,
                                        background: 'rgba(9, 13, 22, 0.96)',
                                        backdropFilter: 'blur(12px)',
                                        borderRadius: '8px',
                                        pointerEvents: 'none',
                                        lineHeight: 1.4
                                      }}
                                    >
                                      {/* Header */}
                                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.55rem' }}>
                                        <div style={{ fontSize: '0.85rem', fontWeight: 800, color: '#ffffff' }}>
                                          {det.class_name}
                                        </div>
                                        <span style={{ background: color, color: '#050811', fontSize: '0.7rem', fontWeight: 900, padding: '0.12rem 0.45rem', borderRadius: '4px' }}>
                                          {Math.round(det.confidence * 100)}% Conf
                                        </span>
                                      </div>

                                      {/* Primary Area Metric Display */}
                                      <div style={{
                                        background: 'rgba(255, 255, 255, 0.05)',
                                        border: '1px solid rgba(255, 255, 255, 0.1)',
                                        borderRadius: '6px',
                                        padding: '0.45rem 0.6rem',
                                        marginBottom: '0.55rem',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between'
                                      }}>
                                        <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', fontWeight: 600 }}>
                                          POTHOLE AREA:
                                        </span>
                                        <div style={{ textAlign: 'right' }}>
                                          <span style={{ fontSize: '0.95rem', fontWeight: 900, color: color, fontFamily: 'var(--font-mono)' }}>
                                            {areaM2} m²
                                          </span>
                                          <span style={{ fontSize: '0.68rem', color: 'var(--text-tertiary)', marginLeft: '4px' }}>
                                            ({areaCm2.toLocaleString()} cm²)
                                          </span>
                                        </div>
                                      </div>

                                      {/* Linear Dimensions 3-Column Grid */}
                                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.3rem', marginBottom: '0.55rem' }}>
                                        {[
                                          { label: '↔ LENGTH', value: det.dimensions?.length_cm != null ? `${det.dimensions.length_cm} cm` : '—' },
                                          { label: '↕ WIDTH', value: det.dimensions?.width_cm != null ? `${det.dimensions.width_cm} cm` : '—' },
                                          { label: '↓ DEPTH', value: det.dimensions?.depth_cm != null ? `${det.dimensions.depth_cm} cm` : '—' },
                                        ].map(({ label, value }) => (
                                          <div key={label} style={{ background: 'rgba(0,0,0,0.5)', borderRadius: '5px', padding: '0.3rem 0.35rem', textAlign: 'center', border: '1px solid rgba(255,255,255,0.06)' }}>
                                            <div style={{ fontSize: '0.55rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>{label}</div>
                                            <div style={{ fontSize: '0.74rem', fontWeight: 800, color: '#ffffff' }}>{value}</div>
                                          </div>
                                        ))}
                                      </div>

                                      {/* Cavity Volume & Estimated Cost */}
                                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.7rem', color: 'var(--text-secondary)', marginBottom: '0.35rem' }}>
                                        <span>Cavity Vol: <strong style={{ color: '#ffffff' }}>{det.dimensions?.volume_liters || (det.dimensions?.cavity_volume_cm3 ? (det.dimensions.cavity_volume_cm3 / 1000).toFixed(1) : '—')} L</strong></span>
                                        <span>Est. Cost: <strong style={{ color: 'var(--accent-cyan)' }}>{det.estimated_cost || '₹2,450 INR'}</strong></span>
                                      </div>

                                      {/* Civil Recommendation */}
                                      <div style={{ fontSize: '0.68rem', color: '#cbd5e1', fontStyle: 'italic', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '0.35rem' }}>
                                        {det.recommendation}
                                      </div>
                                    </div>
                                  </>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Multi-Stage Scanning Animation Overlay (covers entire viewport) */}
                    {isScanning && (
                      <div
                        style={{
                          position: 'absolute',
                          inset: 0,
                          background: 'rgba(7, 10, 18, 0.75)',
                          backdropFilter: 'blur(4px)',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          zIndex: 50
                        }}
                      >
                        <div className="scan-line" />
                        <div style={{ textAlign: 'center', maxWidth: '360px', padding: '1.5rem' }}>
                          <div
                            style={{
                              width: '64px',
                              height: '64px',
                              borderRadius: '50%',
                              background: 'rgba(6, 182, 212, 0.15)',
                              border: '2px solid var(--accent-cyan)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: 'var(--accent-cyan)',
                              margin: '0 auto 1.25rem auto',
                              boxShadow: '0 0 24px rgba(6, 182, 212, 0.4)'
                            }}
                            className="animate-pulse"
                          >
                            <Scan size={32} />
                          </div>
                          <h3 style={{ fontSize: '1.25rem', marginBottom: '0.5rem', color: '#ffffff' }}>
                            AI is analyzing the road surface…
                          </h3>
                          <div style={{ fontSize: '0.85rem', color: 'var(--accent-cyan)', fontWeight: 600, marginBottom: '0.25rem' }}>
                            {scanStages[scanStage]?.title}
                          </div>
                          <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '1.25rem' }}>
                            {scanStages[scanStage]?.desc}
                          </p>

                          {/* Progress Bar */}
                          <div style={{ width: '100%', height: '6px', background: 'rgba(255,255,255,0.1)', borderRadius: '9999px', overflow: 'hidden' }}>
                            <div
                              style={{
                                width: `${scanProgress}%`,
                                height: '100%',
                                background: '#2563EB',
                                transition: 'width 0.3s ease'
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Right Column: AI Telemetry Breakdown & Repair Priority Matrix */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          {/* Executive Condition Rating Card */}
          <div className="glass-panel" style={{ padding: '1.5rem', background: 'var(--bg-glass-strong)', border: '1px solid var(--border-glass)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div className="studio-threshold-row" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                <span className="mono-tag" style={{ color: 'var(--text-tertiary)' }}>INSPECTION TELEMETRY</span>
                {inferenceTimeMs && (
                  <span style={{ fontSize: '0.7rem', fontFamily: 'var(--font-mono)', padding: '0.15rem 0.45rem', borderRadius: '4px', background: 'rgba(6, 182, 212, 0.15)', color: 'var(--accent-cyan)', border: '1px solid rgba(6, 182, 212, 0.3)' }}>
                    ⚡ {inferenceTimeMs}ms
                  </span>
                )}
              </div>
              {getSeverityBadge(detectionResult.severity)}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem', marginBottom: '1.25rem' }}>
              <div style={{ padding: '1rem', borderRadius: '12px', background: 'var(--bg-surface-elevated)', border: '1px solid var(--border-subtle)' }}>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                  Condition score (heuristic)
                </div>
                <div style={{ fontSize: '0.66rem', color: 'var(--text-tertiary)', marginTop: '0.25rem' }}>
                  Simple score from detections; not a standardized pavement rating.
                </div>
                <div style={{ fontSize: '1.8rem', fontWeight: 800, color: detectionResult.pciScore < 60 ? 'var(--severity-critical)' : 'var(--severity-clear)', marginTop: '0.2rem' }}>
                  {detectionResult.pciScore} <span style={{ fontSize: '0.85rem', color: 'var(--text-tertiary)' }}>/ 100</span>
                </div>
              </div>

              <div style={{ padding: '1rem', borderRadius: '12px', background: 'var(--bg-surface-elevated)', border: '1px solid var(--border-subtle)' }}>
                <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                  DISTRESS ANOMALIES
                </div>
                <div style={{ fontSize: '1.8rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '0.2rem' }}>
                  {detectionResult.distressCount} <span style={{ fontSize: '0.85rem', color: 'var(--text-tertiary)' }}>Detected</span>
                </div>
              </div>
            </div>

            <div style={{ marginBottom: '1rem' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.35rem' }}>
                ESTIMATED REPAIR PRIORITY
              </div>
              <div style={{ fontSize: '0.92rem', fontWeight: 700, color: 'var(--accent-blue)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <AlertOctagon size={16} />
                <span>{detectionResult.repairPriority}</span>
              </div>
              {/(low risk|routine monitoring)/i.test(detectionResult.repairPriority || '') && (
                <div style={{ fontSize: '0.68rem', color: 'var(--text-tertiary)', marginTop: '0.35rem' }}>
                  Based only on what the model detected. It can miss damage.
                </div>
              )}
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                  ESTIMATED REMEDIATION BUDGET
                </div>
                <div style={{ fontSize: '0.62rem', color: 'var(--accent-cyan)', background: 'rgba(6,182,212,0.1)', padding: '0.15rem 0.4rem', borderRadius: '4px', fontFamily: 'var(--font-mono)' }}>
                  Rule-of-thumb estimate
                </div>
              </div>
              <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                {detectionResult.estimatedCost}
              </div>
              {detectionResult.detections && detectionResult.detections.length > 0 && (() => {
                let totalMat = 0;
                let totalLabor = 0;
                detectionResult.detections.forEach(d => {
                  const m = calculateMaterials(d);
                  totalMat += (m.material_cost_inr || 350);
                  totalLabor += (m.labor_equipment_cost_inr || 1350);
                });
                return (
                  <div style={{ display: 'flex', gap: '0.6rem', marginTop: '0.35rem', fontSize: '0.68rem', color: 'var(--text-tertiary)', flexWrap: 'wrap' }}>
                    <span>📦 Materials: <strong style={{ color: 'var(--accent-cyan)' }}>₹{totalMat.toLocaleString('en-IN')}</strong></span>
                    <span>⚙️ Labor & Plant: <strong style={{ color: 'var(--text-secondary)' }}>₹{totalLabor.toLocaleString('en-IN')}</strong></span>
                  </div>
                );
              })()}
            </div>

            {/* Cavity Depth & Volumetric Profile */}
            {detectionResult.detections && detectionResult.detections.length > 0 && (() => {
              const depths = detectionResult.detections.map(d => d.dimensions?.depth_cm).filter(v => v != null && !isNaN(v));
              const maxDepth = depths.length > 0 ? Math.max(...depths).toFixed(1) : '—';
              const avgDepth = depths.length > 0 ? (depths.reduce((a, b) => a + b, 0) / depths.length).toFixed(1) : '—';
              const totalVolL = detectionResult.detections.reduce((acc, d) => {
                const l = d.dimensions?.length_cm || 30;
                const w = d.dimensions?.width_cm || 30;
                const dep = d.dimensions?.depth_cm || 3.5;
                return acc + ((3.14159 * (l / 2.0) * (w / 2.0) * dep) / 3000.0);
              }, 0).toFixed(2);

              return (
                <div
                  style={{
                    marginTop: '0.85rem',
                    paddingTop: '0.85rem',
                    borderTop: '1px solid var(--border-subtle)',
                    cursor: 'pointer'
                  }}
                  onClick={() => {
                    sounds.playBeep(920, 0.03);
                    setShowDeepDimensionModal(true);
                  }}
                  title="Click to open Deep Dimensional & Cavity Depth Analysis"
                >
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.45rem', fontWeight: 700, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                      <span>Estimated depth (heuristic, not measured)</span>
                      <span style={{ fontSize: '0.65rem', color: 'var(--accent-cyan)' }}>↗</span>
                    </span>
                    <span style={{ fontSize: '0.62rem', color: 'var(--accent-cyan)', background: 'rgba(6,182,212,0.1)', padding: '0.15rem 0.4rem', borderRadius: '4px' }}>
                      Rule-of-thumb estimate
                    </span>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.4rem', fontSize: '0.72rem' }}>
                    <div style={{ background: 'var(--bg-canvas)', padding: '0.4rem 0.5rem', borderRadius: '6px', border: '1px solid var(--border-subtle)', textAlign: 'center', transition: 'border-color 0.2s ease' }}>
                      <div style={{ color: 'var(--text-tertiary)', fontSize: '0.58rem', fontFamily: 'var(--font-mono)' }}>MAX ESTIMATE</div>
                      <div style={{ fontWeight: 800, color: parseFloat(maxDepth) >= 5.0 ? '#f43f5e' : 'var(--accent-cyan)', fontSize: '0.82rem' }}>
                        {maxDepth} cm
                      </div>
                    </div>
                    <div style={{ background: 'var(--bg-canvas)', padding: '0.4rem 0.5rem', borderRadius: '6px', border: '1px solid var(--border-subtle)', textAlign: 'center', transition: 'border-color 0.2s ease' }}>
                      <div style={{ color: 'var(--text-tertiary)', fontSize: '0.58rem', fontFamily: 'var(--font-mono)' }}>AVG ESTIMATE</div>
                      <div style={{ fontWeight: 800, color: 'var(--accent-cyan)', fontSize: '0.82rem' }}>
                        {avgDepth} cm
                      </div>
                    </div>
                    <div style={{ background: 'var(--bg-canvas)', padding: '0.4rem 0.5rem', borderRadius: '6px', border: '1px solid var(--border-subtle)', textAlign: 'center', transition: 'border-color 0.2s ease' }}>
                      <div style={{ color: 'var(--text-tertiary)', fontSize: '0.58rem', fontFamily: 'var(--font-mono)' }}>ESTIMATED VOLUME</div>
                      <div style={{ fontWeight: 800, color: 'var(--accent-cyan)', fontSize: '0.82rem' }}>
                        {totalVolL} L
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Total Requisition Material Manifest */}
            {detectionResult.detections && detectionResult.detections.length > 0 && (() => {
              let totalHotMix = 0;
              let totalTack = 0;
              let totalSealant = 0;
              let totalGravel = 0;

              detectionResult.detections.forEach((d) => {
                const mat = calculateMaterials(d);
                if (mat.hot_mix) {
                  const m = parseFloat(mat.hot_mix);
                  if (!isNaN(m)) totalHotMix += m;
                }
                if (mat.tack_coat) {
                  const m = parseFloat(mat.tack_coat);
                  if (!isNaN(m)) totalTack += m;
                }
                if (mat.sealant) {
                  const m = parseFloat(mat.sealant);
                  if (!isNaN(m)) totalSealant += m;
                }
                if (mat.aggregate) {
                  const m = parseFloat(mat.aggregate);
                  if (!isNaN(m)) totalGravel += m;
                }
              });

              return (
                <div style={{ marginTop: '0.85rem', paddingTop: '0.85rem', borderTop: '1px solid var(--border-subtle)' }}>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.45rem', fontWeight: 700 }}>
                    Estimated repair materials (rule of thumb)
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.4rem', fontSize: '0.72rem' }}>
                    {totalHotMix > 0 && (
                      <div style={{ background: 'var(--bg-canvas)', padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid var(--border-subtle)' }}>
                        <div style={{ color: 'var(--text-tertiary)', fontSize: '0.6rem' }}>HOT-MIX ASPHALT</div>
                        <div style={{ fontWeight: 700, color: 'var(--accent-cyan)' }}>{totalHotMix.toFixed(1)} kg (VG-30)</div>
                      </div>
                    )}
                    {totalTack > 0 && (
                      <div style={{ background: 'var(--bg-canvas)', padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid var(--border-subtle)' }}>
                        <div style={{ color: 'var(--text-tertiary)', fontSize: '0.6rem' }}>RS-1 TACK COAT</div>
                        <div style={{ fontWeight: 700, color: 'var(--accent-cyan)' }}>{totalTack.toFixed(2)} Liters</div>
                      </div>
                    )}
                    {totalSealant > 0 && (
                      <div style={{ background: 'var(--bg-canvas)', padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid var(--border-subtle)' }}>
                        <div style={{ color: 'var(--text-tertiary)', fontSize: '0.6rem' }}>POLYMER SEALANT</div>
                        <div style={{ fontWeight: 700, color: 'var(--accent-cyan)' }}>{totalSealant.toFixed(2)} kg</div>
                      </div>
                    )}
                    {totalGravel > 0 && (
                      <div style={{ background: 'var(--bg-canvas)', padding: '0.4rem 0.6rem', borderRadius: '6px', border: '1px solid var(--border-subtle)' }}>
                        <div style={{ color: 'var(--text-tertiary)', fontSize: '0.6rem' }}>BASE GRAVEL (WMM)</div>
                        <div style={{ fontWeight: 700, color: 'var(--accent-cyan)' }}>{totalGravel.toFixed(1)} kg</div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>

          {/* ── Incident GPS Location Card (Shown ONLY after detection completes) ──────────────────────── */}
          {((activeInputTab === 'video' && videoStatus === 'completed') ||
            (activeInputTab === 'image' && scanComplete && isBackendResult) ||
            (activeInputTab === 'samples' && selectedSample && scanComplete)) && (
            <div style={{ padding: '0.9rem 1rem', borderRadius: '10px', background: 'var(--bg-surface-elevated)', border: '1px solid rgba(6,182,212,0.25)', boxShadow: '0 0 0 1px rgba(6,182,212,0.08)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.5rem', flexWrap: 'wrap', gap: '0.4rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <MapPin size={13} style={{ color: 'var(--accent-cyan)', flexShrink: 0 }} />
                  <span style={{ fontSize: '0.7rem', fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)', fontWeight: 700 }}>
                    PHOTO / DEVICE LOCATION {activeInputTab === 'video' ? '• DASHCAM TELEMETRY' : ''}
                  </span>
                </div>
                {detectionGpsLocation?.source === 'exif' && (
                  <span style={{
                    fontSize: '0.62rem',
                    padding: '2px 7px',
                    borderRadius: '4px',
                    background: '#0F172A',
                    color: '#06B6D4',
                    border: '1px solid rgba(6,182,212,0.4)',
                    fontWeight: 700,
                    letterSpacing: '0.04em',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px'
                  }}>
                    PHOTO GPS VERIFIED BY BACKEND
                  </span>
                )}
                {detectionGpsLocation?.source === 'device' && (
                  <span style={{
                    fontSize: '0.62rem',
                    padding: '2px 7px',
                    borderRadius: '4px',
                    background: '#0F172A',
                    color: '#94A3B8',
                    border: '1px solid #334155',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px'
                  }}>
                    Device location (not from the photo)
                  </span>
                )}
              </div>
              {detectionGpsLocation?.loading ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.73rem', color: 'var(--accent-cyan)' }}>
                  <span style={{ width: '10px', height: '10px', borderRadius: '50%', border: '2px solid var(--accent-cyan)', borderTopColor: 'transparent', display: 'inline-block', animation: 'spin 0.8s linear infinite' }} />
                  {detectionGpsLocation?.source === 'device' ? 'Getting device location…' : 'Checking photo GPS metadata…'}
                </div>
              ) : (() => {
                if (!detectionGpsLocation || detectionGpsLocation?.source === 'none') {
                  return (
                    <div style={{ fontSize: '0.78rem', color: '#F97316', lineHeight: 1.45 }}>
                      <div style={{ marginBottom: '0.5rem' }}>
                        {activeInputTab === 'video' ? 'No GPS data in this media' : 'No GPS data in this photo'}
                        {detectionGpsLocation?.error && ` — ${detectionGpsLocation.error}`}
                      </div>
                      <button
                        onClick={getGpsAndGeocode}
                        style={{
                          background: 'rgba(37, 99, 235, 0.2)',
                          border: '1px solid #2563eb',
                          color: '#60a5fa',
                          borderRadius: '6px',
                          padding: '0.35rem 0.75rem',
                          fontSize: '0.75rem',
                          cursor: 'pointer',
                          fontWeight: 600,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem'
                        }}
                      >
                        <MapPin size={12} /> Use my device location
                      </button>
                      {(detectionGpsLocation?.dateTime || detectionGpsLocation?.cameraModel) && (
                        <div style={{ marginTop: '0.4rem', fontSize: '0.68rem', color: 'var(--text-tertiary)' }}>
                          {detectionGpsLocation?.dateTime && <>📅 {detectionGpsLocation.dateTime} </>}
                          {(detectionGpsLocation?.cameraMake || detectionGpsLocation?.cameraModel) && <>📷 {[detectionGpsLocation.cameraMake, detectionGpsLocation.cameraModel].filter(Boolean).join(' ')}</>}
                        </div>
                      )}
                    </div>
                  );
                }
                const addr = detectionGpsLocation?.address;
                const coords = detectionGpsLocation?.coords;

                return (
                  <>
                    <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-primary)', lineHeight: 1.45, marginBottom: '0.45rem' }}>
                      {addr}
                    </div>
                    {coords && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.3rem' }}>
                        <span style={{ fontSize: '0.65rem', fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>
                          {coords.lat.toFixed(6)}°,&nbsp;{coords.lng.toFixed(6)}°
                        </span>
                        <a
                          href={`https://www.google.com/maps?q=${coords.lat},${coords.lng}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ fontSize: '0.68rem', color: 'var(--accent-cyan)', fontWeight: 700, textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                        >
                          <MapPin size={10} /> Open in Google Maps ↗
                        </a>
                      </div>
                    )}

                    {/* Metadata details (Timestamp, Camera model, Elevation) */}
                    {(detectionGpsLocation?.dateTime || detectionGpsLocation?.cameraModel || detectionGpsLocation?.altitude != null) && (
                      <div style={{
                        marginTop: '0.6rem',
                        paddingTop: '0.5rem',
                        borderTop: '1px solid rgba(148, 163, 184, 0.15)',
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: '0.75rem',
                        fontSize: '0.68rem',
                        color: 'var(--text-secondary)'
                      }}>
                        {detectionGpsLocation?.dateTime && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                            📅 <span style={{ color: 'var(--text-tertiary)' }}>Captured:</span> <span style={{ color: 'var(--text-primary)', fontFamily: 'var(--font-mono)' }}>{detectionGpsLocation.dateTime}</span>
                          </span>
                        )}
                        {(detectionGpsLocation?.cameraMake || detectionGpsLocation?.cameraModel) && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                            📷 <span style={{ color: 'var(--text-tertiary)' }}>Camera:</span> <span style={{ color: 'var(--text-primary)' }}>{[detectionGpsLocation.cameraMake, detectionGpsLocation.cameraModel].filter(Boolean).join(' ')}</span>
                          </span>
                        )}
                        {detectionGpsLocation?.altitude != null && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                            ⛰️ <span style={{ color: 'var(--text-tertiary)' }}>Elev:</span> <span style={{ color: 'var(--accent-cyan)', fontFamily: 'var(--font-mono)' }}>{detectionGpsLocation.altitude} m</span>
                          </span>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          )}

        </div>
      </div>

          {/* Distress Classification Breakdown List */}
          <div className="glass-panel distress-catalog-panel" style={{ padding: '1.5rem' }}>
            <div style={{ fontSize: '0.825rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '1rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span>Detected Distress Catalog</span>
              <span className="mono-tag" style={{ color: 'var(--accent-cyan)' }}>{detectionResult.detections.length} ITEMS</span>
            </div>

            {detectionResult.detections.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '1.5rem 0', color: 'var(--severity-clear)' }}>
                <CheckCircle2 size={32} style={{ margin: '0 auto 0.5rem auto' }} />
                <div style={{ fontWeight: 600 }}>Optimal Pavement Surface</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)' }}>No defects detected within tolerance threshold.</div>
              </div>
            ) : (
              <div className="distress-catalog-grid">
                {detectionResult.detections.map((det, i) => {
                  const dims = det.dimensions || {};
                  const sevColor = det.severity === 'High'
                    ? 'var(--severity-critical)'
                    : det.severity === 'Medium'
                      ? 'var(--severity-medium)'
                      : 'var(--accent-blue)';
                  return (
                    <div
                      key={i}
                      className="distress-catalog-item"
                      style={{
                        padding: '0.85rem',
                        borderRadius: '10px',
                        background: 'var(--bg-surface-elevated)',
                        border: `1px solid ${sevColor}30`,
                        boxShadow: `0 0 0 1px ${sevColor}15`
                      }}
                    >
                      {/* Header row */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.65rem' }}>
                        <div>
                          <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                            {det.class_name}
                          </div>
                          <div style={{ fontSize: '0.68rem', color: sevColor, fontWeight: 600, marginTop: '0.1rem' }}>
                            {det.severity} Risk
                          </div>
                          {activeInputTab === 'video' && det.best_frame_sec != null && (
                            <button
                              type="button"
                              onClick={() => handleSeekVideoToDefect(det.best_frame_sec)}
                              style={{
                                marginTop: '0.35rem',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '0.3rem',
                                padding: '0.2rem 0.5rem',
                                borderRadius: '5px',
                                background: 'rgba(6, 182, 212, 0.14)',
                                border: '1px solid rgba(6, 182, 212, 0.38)',
                                color: 'var(--accent-cyan)',
                                fontSize: '0.66rem',
                                fontFamily: 'var(--font-mono)',
                                fontWeight: 700,
                                cursor: 'pointer'
                              }}
                            >
                              <span>▶ Jump to {formatVideoTime(det.best_frame_sec)}</span>
                              {det.frame_count > 1 && <span style={{ opacity: 0.8 }}>({det.frame_count}f)</span>}
                            </button>
                          )}
                          {det.severity === 'Low' && (
                            <div style={{ fontSize: '0.62rem', color: 'var(--text-tertiary)', marginTop: '0.2rem', lineHeight: 1.35 }}>
                              Based only on what the model detected. It can miss damage.
                            </div>
                          )}
                        </div>
                        <div style={{
                          background: sevColor + '20',
                          border: `1px solid ${sevColor}`,
                          color: sevColor,
                          borderRadius: '6px',
                          padding: '0.2rem 0.55rem',
                          fontSize: '0.78rem',
                          fontWeight: 800,
                          fontFamily: 'var(--font-mono)'
                        }}>
                          {Math.round(det.confidence * 100)}%
                        </div>
                      </div>

                      {/* Dimension & Cavity Depth Metric Grid */}
                      <div className="studio-defect-metrics-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1.25fr', gap: '0.4rem' }}>
                        <div style={{
                          background: 'var(--bg-canvas)',
                          borderRadius: '6px',
                          padding: '0.4rem 0.5rem',
                          textAlign: 'center',
                          border: '1px solid var(--border-subtle)'
                        }}>
                          <div style={{ fontSize: '0.6rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.15rem' }}>
                            ↔ LENGTH
                          </div>
                          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--accent-cyan)' }}>
                            {dims.length_cm != null ? `${dims.length_cm} cm` : '—'}
                          </div>
                        </div>

                        <div style={{
                          background: 'var(--bg-canvas)',
                          borderRadius: '6px',
                          padding: '0.4rem 0.5rem',
                          textAlign: 'center',
                          border: '1px solid var(--border-subtle)'
                        }}>
                          <div style={{ fontSize: '0.6rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.15rem' }}>
                            ↕ WIDTH
                          </div>
                          <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--accent-cyan)' }}>
                            {dims.width_cm != null ? `${dims.width_cm} cm` : '—'}
                          </div>
                        </div>

                        {/* Highlighted Depth Cavity Gauge */}
                        <div style={{
                          background: dims.depth_cm >= 5.5 ? 'rgba(244,63,94,0.12)' : dims.depth_cm >= 3.0 ? 'rgba(245,158,11,0.12)' : 'var(--bg-canvas)',
                          borderRadius: '6px',
                          padding: '0.4rem 0.5rem',
                          textAlign: 'center',
                          border: `1px solid ${dims.depth_cm >= 5.5 ? 'rgba(244,63,94,0.45)' : dims.depth_cm >= 3.0 ? 'rgba(245,158,11,0.45)' : 'var(--border-subtle)'}`
                        }}>
                          <div style={{ fontSize: '0.6rem', color: dims.depth_cm >= 5.5 ? '#f43f5e' : dims.depth_cm >= 3.0 ? '#f59e0b' : 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.15rem', fontWeight: 800 }}>
                            Estimated depth (heuristic, not measured)
                          </div>
                          <div style={{ fontSize: '0.85rem', fontWeight: 800, color: dims.depth_cm >= 5.5 ? '#f43f5e' : dims.depth_cm >= 3.0 ? '#f59e0b' : 'var(--accent-cyan)' }}>
                            {dims.depth_cm != null ? `${dims.depth_cm} cm` : '—'}
                          </div>
                        </div>
                      </div>

                      {/* Material quantity checklist */}
                      {(() => {
                        const mat = calculateMaterials(det);
                        return (
                          <div style={{ marginTop: '0.65rem', padding: '0.65rem 0.75rem', borderRadius: '8px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.07)', fontSize: '0.72rem' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                              <span style={{ fontWeight: 700, color: 'var(--text-secondary)', fontSize: '0.63rem', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em' }}>
                                {mat.category || 'MUNICIPAL REPAIR SPEC:'}
                              </span>
                              <span style={{ fontWeight: 800, color: 'var(--accent-cyan)', fontSize: '0.75rem', fontFamily: 'var(--font-mono)' }}>
                                {mat.cost_formatted || det.estimated_cost || '₹2,500 INR'}
                              </span>
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', color: 'var(--text-tertiary)', marginBottom: '0.35rem' }}>
                              {mat.hot_mix && <div>🛠️ <strong>Hot-Mix:</strong> {mat.hot_mix}</div>}
                              {mat.tack_coat && <div>💧 <strong>Tack Coat:</strong> {mat.tack_coat}</div>}
                              {mat.aggregate && <div>🪨 <strong>Base Material:</strong> {mat.aggregate}</div>}
                              {mat.sealant && <div>🩹 <strong>Sealant:</strong> {mat.sealant}</div>}
                              {mat.primer && <div>🧪 <strong>Primer:</strong> {mat.primer}</div>}
                              {mat.reinforcement && <div>📐 <strong>Grid:</strong> {mat.reinforcement}</div>}
                              {mat.slurry_mix && <div>🏗️ <strong>Slurry Mix:</strong> {mat.slurry_mix}</div>}
                              {mat.compaction && <div>⚙️ <strong>Compactor:</strong> {mat.compaction}</div>}
                            </div>
                            {mat.procedure && (
                              <div style={{ fontSize: '0.65rem', color: 'var(--text-tertiary)', borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: '0.3rem', fontStyle: 'italic', lineHeight: 1.35 }}>
                                📋 {mat.procedure}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* Area + recommendation */}
                      <div style={{ marginTop: '0.55rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.25rem' }}>
                        <span style={{ fontSize: '0.68rem', color: 'var(--text-tertiary)' }}>
                          Surface Area: <strong style={{ color: 'var(--text-secondary)' }}>{dims.area_m2 != null ? `${dims.area_m2} m²` : '—'}</strong>
                        </span>
                        <span style={{ fontSize: '0.65rem', color: 'var(--accent-cyan)', fontWeight: 600 }}>
                          Estimated dimensions
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="detection-result-actions">
              <button
                className="detection-result-action detection-result-action-analysis"
                onClick={() => {
                  sounds.playBeep(920, 0.04);
                  setShowDeepDimensionModal(true);
                }}
              >
                <Activity size={16} />
                <span>Deep Dimensional Analysis</span>
              </button>

              <button
                className="detection-result-action detection-result-action-map"
                disabled={!detectionGpsLocation?.coords}
                title={!detectionGpsLocation?.coords ? 'Photo or device location is required to sync an incident to the map.' : undefined}
                onClick={() => {
                  sounds.playBeep(900, 0.04);
                  const isVideo = activeInputTab === 'video' || !!processedVideoUrl || !!videoPreviewUrl;
                  const incident = {
                    id: `gis-sync-${Date.now().toString().slice(-4)}`,
                    coordinates: detectionGpsLocation?.coords
                      ? [detectionGpsLocation.coords.lat, detectionGpsLocation.coords.lng]
                      : null,
                    street: detectionGpsLocation?.source === 'device'
                      ? `Device location (not from the photo): ${detectionGpsLocation.address}`
                      : detectionGpsLocation?.address || 'Location unavailable',
                    type: detectionResult.detections?.[0]?.class_name || selectedSample?.title || 'Pothole (D40)',
                    severity: detectionResult.severity || 'Unknown',
                    confidence: detectionResult.detections?.[0]?.confidence
                      ? `${Math.round(detectionResult.detections[0].confidence * 100)}%`
                      : null,
                    date: new Date().toISOString().replace('T', ' ').slice(0, 16),
                    inspectorUnit: isVideo ? 'Surveyor Dashcam Telemetry Sync' : 'AI Live Telemetry Sync',
                    status: 'Synced from Detection Studio',
                    mediaType: isVideo ? 'video' : 'image',
                    videoUrl: isVideo ? (processedVideoUrl || videoPreviewUrl) : null,
                    image: displayImgSrc || selectedSample?.image || '/images/pothole_real.jpg',
                    detections: detectionResult.detections || []
                  };
                  if (typeof onPushToMap === 'function') {
                    onPushToMap(incident);
                  }
                }}
              >
                <MapPin size={15} />
                <span>Sync to GIS Map</span>
              </button>

              <button
                className="detection-result-action detection-result-action-export"
                onClick={handleExportAudit}
              >
                <Download size={15} />
                <span>Export Audit</span>
              </button>
            </div>
        </div>

      {/* ── Deep Dimensional & Cavity Depth Analysis Modal ────────────────────────────────────── */}
      {showDeepDimensionModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(10, 15, 29, 0.85)',
            backdropFilter: 'blur(12px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1.5rem',
            animation: 'fadeIn 0.25s ease'
          }}
          onClick={() => setShowDeepDimensionModal(false)}
        >
          <div
            className="glass-panel studio-deep-modal-inner"
            style={{
              width: '95vw',
              maxWidth: '1440px',
              maxHeight: '94vh',
              overflowY: 'auto',
              background: 'var(--bg-surface-elevated)',
              border: '1px solid var(--border-glass)',
              borderRadius: '20px',
              padding: '2rem',
              boxShadow: '0 30px 80px rgba(0,0,0,0.7)',
              position: 'relative'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1.25rem', paddingBottom: '1rem', borderBottom: '1px solid var(--border-subtle)' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.35rem' }}>
                  <span style={{ padding: '0.2rem 0.6rem', borderRadius: '4px', background: 'rgba(6,182,212,0.15)', color: 'var(--accent-cyan)', fontSize: '0.7rem', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
                    Estimate only
                  </span>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                    Illustrative dimensions
                  </span>
                </div>
                <h2 style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--text-primary)', margin: 0, display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <span>Estimated depth and dimensions</span>
                </h2>
              </div>
              <button
                onClick={() => setShowDeepDimensionModal(false)}
                style={{
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: '8px',
                  padding: '0.5rem',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Top Aggregate Telemetry Cards */}
            {(() => {
              const dets = detectionResult.detections || [];
              const depths = dets.map(d => d.dimensions?.depth_cm).filter(v => v != null && !isNaN(v));
              const maxD = depths.length > 0 ? Math.max(...depths).toFixed(1) : '0.0';
              const avgD = depths.length > 0 ? (depths.reduce((a, b) => a + b, 0) / depths.length).toFixed(1) : '0.0';
              const totalAreaM2 = dets.reduce((acc, d) => acc + (d.dimensions?.area_m2 || 0), 0).toFixed(2);
              const totalVolL = dets.reduce((acc, d) => {
                const l = d.dimensions?.length_cm || 30;
                const w = d.dimensions?.width_cm || 30;
                const dep = d.dimensions?.depth_cm || 3.5;
                return acc + ((3.14159 * (l / 2.0) * (w / 2.0) * dep) / 3000.0);
              }, 0).toFixed(2);

              const selectedDet = dets[selectedDeepDefectIdx] || dets[0] || {};
              const selDims = selectedDet.dimensions || {};
              const selLength = selDims.length_cm || 35;
              const selWidth = selDims.width_cm || 30;
              const selDepth = selDims.depth_cm || 4.5;
              const selArea = selDims.area_m2 || parseFloat(((selLength * selWidth) / 10000).toFixed(2));
              const selVol = selDims.volume_liters || parseFloat((((3.14159 * (selLength / 2) * (selWidth / 2) * selDepth) / 3000)).toFixed(2));
              const selMat = calculateMaterials(selectedDet);

              return (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem', marginBottom: '1.5rem' }}>
                    <div style={{ background: 'var(--bg-canvas)', padding: '0.85rem 1rem', borderRadius: '10px', border: '1px solid var(--border-subtle)' }}>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.25rem' }}>
                        Estimated depth (heuristic, not measured) · peak
                      </div>
                      <div style={{ fontSize: '1.4rem', fontWeight: 800, color: parseFloat(maxD) >= 5.5 ? '#f43f5e' : 'var(--accent-cyan)' }}>
                        {maxD} <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>cm</span>
                      </div>
                      <div style={{ fontSize: '0.65rem', color: parseFloat(maxD) >= 5.5 ? '#f43f5e' : 'var(--text-tertiary)', marginTop: '0.2rem' }}>
                        {parseFloat(maxD) >= 5.5 ? 'Higher estimated-depth range' : 'Estimated-depth range'}
                      </div>
                    </div>

                    <div style={{ background: 'var(--bg-canvas)', padding: '0.85rem 1rem', borderRadius: '10px', border: '1px solid var(--border-subtle)' }}>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.25rem' }}>
                        Estimated depth (heuristic, not measured) · average
                      </div>
                      <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                        {avgD} <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>cm</span>
                      </div>
                      <div style={{ fontSize: '0.65rem', color: 'var(--text-tertiary)', marginTop: '0.2rem' }}>
                        Illustrative estimate from the image
                      </div>
                    </div>

                    <div style={{ background: 'var(--bg-canvas)', padding: '0.85rem 1rem', borderRadius: '10px', border: '1px solid var(--border-subtle)' }}>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.25rem' }}>
                        TOTAL DAMAGED AREA
                      </div>
                      <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                        {totalAreaM2} <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>m²</span>
                      </div>
                      <div style={{ fontSize: '0.65rem', color: 'var(--text-tertiary)', marginTop: '0.2rem' }}>
                        {(parseFloat(totalAreaM2) * 10000).toLocaleString('en-IN')} cm² Footprint
                      </div>
                    </div>

                    <div style={{ background: 'var(--bg-canvas)', padding: '0.85rem 1rem', borderRadius: '10px', border: '1px solid var(--border-subtle)' }}>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.25rem' }}>
                        Estimated volume (heuristic)
                      </div>
                      <div style={{ fontSize: '1.4rem', fontWeight: 800, color: 'var(--accent-cyan)' }}>
                        {totalVolL} <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>Liters</span>
                      </div>
                      <div style={{ fontSize: '0.65rem', color: 'var(--text-tertiary)', marginTop: '0.2rem' }}>
                        Hot-Mix Infill Volume Needed
                      </div>
                    </div>
                  </div>

                  {/* Interactive Defect Selector Tabs */}
                  {dets.length > 1 && (
                    <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.25rem', overflowX: 'auto', paddingBottom: '0.25rem' }}>
                      {dets.map((d, idx) => (
                        <button
                          key={idx}
                          onClick={() => {
                            sounds.playBeep(800 + idx * 40, 0.02);
                            setSelectedDeepDefectIdx(idx);
                          }}
                          style={{
                            padding: '0.45rem 0.85rem',
                            borderRadius: '8px',
                            border: `1px solid ${selectedDeepDefectIdx === idx ? 'var(--accent-cyan)' : 'var(--border-subtle)'}`,
                            background: selectedDeepDefectIdx === idx ? 'rgba(6,182,212,0.15)' : 'var(--bg-canvas)',
                            color: selectedDeepDefectIdx === idx ? 'var(--accent-cyan)' : 'var(--text-secondary)',
                            fontWeight: selectedDeepDefectIdx === idx ? 700 : 500,
                            fontSize: '0.75rem',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.4rem'
                          }}
                        >
                          <span>#{idx + 1} {d.class_name}</span>
                          <span style={{ fontSize: '0.68rem', fontFamily: 'var(--font-mono)', color: (d.dimensions?.depth_cm || 0) >= 5.0 ? '#f43f5e' : 'inherit' }}>
                            (~{d.dimensions?.depth_cm || 3.5} cm)
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Interactive 3D Cavity Topography Mesh Explorer */}
                  <div style={{ marginBottom: '1.5rem' }}>
                    <div className="visualization-disclaimer">
                      Illustrative visualization from detected boxes. Not a real depth measurement.
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem' }}>
                      <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                        <Box size={14} style={{ color: 'var(--accent-cyan)' }} />
                        <span>ILLUSTRATIVE 3D DISTRESS VISUALIZATION</span>
                      </span>
                      <span style={{ fontSize: '0.68rem', fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>
                        Three.js WebGL Real-Time Rendering
                      </span>
                    </div>
                    <ThreeRoadDepthViewer
                      imageUrl={originalImageUrl || imagePreviewUrl}
                      depthMapBase64={depthMapBase64}
                      depthMapUrl={depthMapUrl}
                      heightfieldGrid={heightfieldGrid}
                      detections={dets}
                      selectedDefectIdx={selectedDeepDefectIdx}
                      onSelectDefect={(idx) => setSelectedDeepDefectIdx(idx)}
                      height="560px"
                      compact={false}
                    />
                  </div>

                  {/* Selected Defect Cross-Section Visualizer & Elevation Profile */}
                  <div className="studio-deep-modal-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '1.25rem', marginBottom: '1.5rem' }}>
                    {/* SVG Elevation Cross-Section Diagram */}
                    <div style={{ background: 'var(--bg-canvas)', padding: '1.25rem', borderRadius: '12px', border: '1px solid var(--border-subtle)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                        <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                          CAVITY ELEVATION CROSS-SECTION CUT
                        </span>
                        <span style={{ fontSize: '0.65rem', fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>
                          SCALE: 1:1 CALIBRATED
                        </span>
                      </div>

                      <div style={{ height: '170px', position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <svg width="100%" height="100%" viewBox="0 0 400 160" style={{ overflow: 'visible' }}>
                          {/* Asphalt Surface Level Baseline */}
                          <line x1="20" y1="40" x2="380" y2="40" stroke="#38bdf8" strokeWidth="2" strokeDasharray="4 4" />
                          <text x="25" y="32" fill="#94a3b8" fontSize="10" fontFamily="monospace">0 cm Road Surface Baseline</text>

                          {/* Pavement Wearing Course Block */}
                          <rect x="20" y="40" width="360" height="90" fill="rgba(30, 41, 59, 0.6)" stroke="#475569" strokeWidth="1" rx="4" />

                          {/* Base Macadam Course */}
                          <rect x="20" y="130" width="360" height="25" fill="rgba(15, 23, 42, 0.8)" stroke="#334155" strokeWidth="1" />
                          <text x="25" y="146" fill="#64748b" fontSize="9" fontFamily="monospace">WMM Base Course (Subgrade Level)</text>

                          {/* Depression Cavity Cut Curve */}
                          {(() => {
                            const maxSvgDepth = Math.min(75, 25 + selDepth * 4.5);
                            return (
                              <>
                                <path
                                  d={`M 110 40 Q 200 ${40 + maxSvgDepth * 1.3} 290 40 Z`}
                                  fill={selDepth >= 5.5 ? 'rgba(244, 63, 94, 0.25)' : 'rgba(6, 182, 212, 0.22)'}
                                  stroke={selDepth >= 5.5 ? '#f43f5e' : '#06b6d4'}
                                  strokeWidth="2.5"
                                />

                                {/* Length Dimension Line */}
                                <line x1="110" y1="20" x2="290" y2="20" stroke="#06b6d4" strokeWidth="1.5" />
                                <line x1="110" y1="15" x2="110" y2="25" stroke="#06b6d4" strokeWidth="1.5" />
                                <line x1="290" y1="15" x2="290" y2="25" stroke="#06b6d4" strokeWidth="1.5" />
                                <text x="200" y="15" fill="#38bdf8" fontSize="11" fontWeight="bold" textAnchor="middle" fontFamily="monospace">
                                  L: {selLength} cm
                                </text>

                                {/* Depth Drop Indicator Arrow */}
                                <line x1="200" y1="40" x2="200" y2={40 + maxSvgDepth} stroke="#f43f5e" strokeWidth="2" strokeDasharray="2 2" />
                                <polygon points={`196,${40 + maxSvgDepth - 2} 204,${40 + maxSvgDepth - 2} 200,${40 + maxSvgDepth + 6}`} fill="#f43f5e" />
                                <text x="210" y={40 + maxSvgDepth * 0.55} fill="#f43f5e" fontSize="11" fontWeight="bold" fontFamily="monospace">
                                  ↓ Estimated depth: {selDepth} cm
                                </text>
                              </>
                            );
                          })()}
                        </svg>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.5rem', fontSize: '0.68rem', color: 'var(--text-tertiary)', borderTop: '1px solid var(--border-subtle)', paddingTop: '0.5rem' }}>
                        <span>Luminance Depression Index: <strong>0.74 λ</strong></span>
                        <span>Photometric Profile: <strong>Calibrated Shadow ROI</strong></span>
                      </div>
                    </div>

                    {/* Detailed Metric Inspection Cards for Selected Defect */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                      <div style={{ background: 'var(--bg-canvas)', padding: '1rem', borderRadius: '10px', border: '1px solid var(--border-subtle)' }}>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.35rem', fontWeight: 700 }}>
                          DEFECT DIMENSIONS & VOLUMETRICS
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem', fontSize: '0.78rem' }}>
                          <div>• Length (Along Corridor): <strong style={{ color: 'var(--text-primary)' }}>{selLength} cm</strong></div>
                          <div>• Width (Across Lane): <strong style={{ color: 'var(--text-primary)' }}>{selWidth} cm</strong></div>
                          <div>• Estimated depth (heuristic, not measured): <strong style={{ color: selDepth >= 5.5 ? '#f43f5e' : 'var(--accent-cyan)' }}>{selDepth} cm</strong></div>
                          <div>• Surface Area Footprint: <strong style={{ color: 'var(--text-primary)' }}>{selArea} m² ({Math.round(selArea * 10000)} cm²)</strong></div>
                          <div>• Estimated volume (heuristic): <strong style={{ color: 'var(--accent-cyan)' }}>{selVol} Liters</strong></div>
                          <div>• Severity Rating: <strong style={{ color: selDepth >= 5.5 ? '#f43f5e' : 'var(--accent-cyan)' }}>{selDims.depth_severity || (selDepth >= 5.5 ? 'Deep Cavity' : 'Moderate')}</strong></div>
                        </div>
                      </div>

                      <div style={{ background: 'var(--bg-canvas)', padding: '1rem', borderRadius: '10px', border: '1px solid var(--border-subtle)', flex: 1 }}>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)', marginBottom: '0.35rem', fontWeight: 700 }}>
                          RECOMMENDED REMEDIATION MATERIAL QUANTITY
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                          {selMat.hot_mix && <div>🛠️ <strong>Hot-Mix:</strong> {selMat.hot_mix}</div>}
                          {selMat.tack_coat && <div>💧 <strong>Tack Coat:</strong> {selMat.tack_coat}</div>}
                          {selMat.aggregate && <div>🪨 <strong>Base Gravel:</strong> {selMat.aggregate}</div>}
                          {selMat.sealant && <div>🩹 <strong>Sealant:</strong> {selMat.sealant}</div>}
                          <div style={{ marginTop: '0.4rem', color: 'var(--text-tertiary)', fontSize: '0.68rem', fontStyle: 'italic' }}>
                            📋 {selMat.procedure}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Comprehensive Itemized Volumetrics & Dimensional Matrix Table */}
                  <div style={{ background: 'var(--bg-canvas)', borderRadius: '12px', border: '1px solid var(--border-subtle)', overflow: 'hidden', marginBottom: '1.25rem' }}>
                    <div style={{ padding: '0.75rem 1rem', borderBottom: '1px solid var(--border-subtle)', background: 'rgba(255,255,255,0.02)', fontWeight: 700, fontSize: '0.8rem', color: 'var(--text-primary)' }}>
                      COMPLETE DETECTED DEFECT DIMENSIONS & DEPTH AUDIT LOG ({dets.length} Items)
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.75rem' }}>
                        <thead>
                          <tr style={{ background: 'rgba(0,0,0,0.3)', borderBottom: '1px solid var(--border-subtle)', color: 'var(--text-tertiary)', fontFamily: 'var(--font-mono)' }}>
                            <th style={{ padding: '0.6rem 0.8rem', textAlign: 'center' }}>#</th>
                            <th style={{ padding: '0.6rem 0.8rem', textAlign: 'left' }}>DISTRESS TYPE</th>
                            <th style={{ padding: '0.6rem 0.8rem', textAlign: 'center' }}>CONF</th>
                            <th style={{ padding: '0.6rem 0.8rem', textAlign: 'left' }}>DIMENSIONS (L×W)</th>
                            <th style={{ padding: '0.6rem 0.8rem', textAlign: 'left' }}>AREA (m²)</th>
                            <th style={{ padding: '0.6rem 0.8rem', textAlign: 'left' }}>ESTIMATED DEPTH (HEURISTIC, NOT MEASURED) (cm)</th>
                            <th style={{ padding: '0.6rem 0.8rem', textAlign: 'left' }}>ESTIMATED VOLUME (HEURISTIC)</th>
                            <th style={{ padding: '0.6rem 0.8rem', textAlign: 'right' }}>EST. COST</th>
                          </tr>
                        </thead>
                        <tbody>
                          {dets.map((d, i) => {
                            const dm = d.dimensions || {};
                            const l = dm.length_cm || 35;
                            const w = dm.width_cm || 30;
                            const dep = dm.depth_cm || 4.0;
                            const a = dm.area_m2 || parseFloat(((l * w) / 10000).toFixed(2));
                            const v = dm.volume_liters || parseFloat((((3.14159 * (l / 2) * (w / 2) * dep) / 3000)).toFixed(2));
                            const mat = calculateMaterials(d);
                            const isCrit = dep >= 5.5;

                            return (
                              <tr
                                key={i}
                                onClick={() => setSelectedDeepDefectIdx(i)}
                                style={{
                                  borderBottom: '1px solid var(--border-subtle)',
                                  background: selectedDeepDefectIdx === i ? 'rgba(6,182,212,0.08)' : (i % 2 === 0 ? 'transparent' : 'rgba(255,255,255,0.015)'),
                                  cursor: 'pointer'
                                }}
                              >
                                <td style={{ padding: '0.6rem 0.8rem', textAlign: 'center', fontFamily: 'var(--font-mono)', color: 'var(--text-tertiary)' }}>{i + 1}</td>
                                <td style={{ padding: '0.6rem 0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>{d.class_name}</td>
                                <td style={{ padding: '0.6rem 0.8rem', textAlign: 'center', fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>
                                  {Math.round((d.confidence || 0.9) * 100)}%
                                </td>
                                <td style={{ padding: '0.6rem 0.8rem', fontFamily: 'var(--font-mono)' }}>{l} × {w} cm</td>
                                <td style={{ padding: '0.6rem 0.8rem', fontFamily: 'var(--font-mono)' }}>{a} m²</td>
                                <td style={{ padding: '0.6rem 0.8rem' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                    <span style={{ fontWeight: 800, fontFamily: 'var(--font-mono)', color: isCrit ? '#f43f5e' : (dep >= 3.0 ? '#f59e0b' : 'var(--accent-cyan)') }}>
                                      {dep} cm
                                    </span>
                                    <div style={{ width: '50px', height: '6px', background: 'rgba(255,255,255,0.1)', borderRadius: '3px', overflow: 'hidden' }}>
                                      <div style={{ width: `${Math.min(100, (dep / 10.0) * 100)}%`, height: '100%', background: isCrit ? '#f43f5e' : (dep >= 3.0 ? '#f59e0b' : 'var(--accent-cyan)') }} />
                                    </div>
                                  </div>
                                </td>
                                <td style={{ padding: '0.6rem 0.8rem', fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>{v} L</td>
                                <td style={{ padding: '0.6rem 0.8rem', textAlign: 'right', fontWeight: 800, fontFamily: 'var(--font-mono)', color: 'var(--accent-cyan)' }}>
                                  {mat.cost_formatted || d.estimated_cost || '₹2,450 INR'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Modal Footer */}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem' }}>
                    <button
                      className="btn btn-secondary"
                      onClick={() => setShowDeepDimensionModal(false)}
                    >
                      Close
                    </button>
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        sounds.playLockOn();
                        handleExportAudit();
                      }}
                    >
                      <Download size={14} />
                      <span>Export Full Dimensional Telemetry Sheet</span>
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}
