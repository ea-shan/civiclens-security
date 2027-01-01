/**
 * The Roboflow workflow CivicLens runs on every frame.
 *
 * It is built here, not in the browser, so a visitor cannot run arbitrary
 * workflows on the owner's API key.
 */

export const PROFILES = {
  fast: { model: 'rfdetr-nano', label: 'Fast' },
  balanced: { model: 'rfdetr-small', label: 'Balanced' },
  accurate: { model: 'rfdetr-medium', label: 'Accurate' }
};

const ROAD_CLASSES = [
  'person', 'bicycle', 'car', 'motorcycle', 'bus', 'truck', 'train', 'boat',
  'traffic light', 'stop sign', 'dog', 'horse', 'cow', 'elephant'
];

// Universe models, CC BY 4.0. The mAP values are the validation scores published for these versions.
// A violation needs a stronger detection than a passing vehicle, because an operator may act on it.
export const SPECIALISTS = [
  // Found helmetless riders that helmet-and-no-helmet-rider-detection/6 missed on road pictures from another dataset.
  { name: 'helmet', output: 'helmets', model: 'rider-plate-headcls1/3', label: 'Helmet', confidence: 0.4, map: 94.6, classes: ['helmet', 'no-helmet'] },
  { name: 'toto', output: 'totos', model: 'e-rickshaw-detection-yfgdc/1', label: 'E-rickshaw', confidence: 0.5, map: 97.5 },
  { name: 'auto', output: 'autos', model: 'auto-rickshaw-9fpsm/3', label: 'Auto rickshaw', confidence: 0.5, map: 85.1 },
  { name: 'rider', output: 'riders', model: 'triple-riding-model/3', label: 'Triple riding', confidence: 0.55, map: 94.9 }
];

const BASE_CONFIDENCE = 0.4;
const PLATE_MODEL = { model: 'indian-license-plate-detection-6tmbr/1', confidence: 0.4, map: 96.0 };
const BIKES = ['motorcycle'];
const PLATED = ['motorcycle', 'car', 'bus', 'truck'];

const detect = (name, modelId, confidence, extra = {}) => ({
  type: 'roboflow_core/roboflow_object_detection_model@v2',
  name,
  images: '$inputs.image',
  model_id: modelId,
  confidence,
  iou_threshold: 0.45,
  ...extra
});

// Tracking gives every road user one ID across frames, so one rider is one violation, not thirty.
// The activation threshold must follow the detector's, or tracks between the two never start.
const track = (name, source, confidence) => ({
  type: 'roboflow_core/trackers_bytetrack@v1',
  name: `${name}_track`,
  image: '$inputs.image',
  detections: source,
  track_activation_threshold: confidence,
  high_conf_det_threshold: confidence,
  minimum_consecutive_frames: 2,
  lost_track_buffer: 30
});

// Majority vote per track. Stops one vehicle flickering between car and truck.
const lock = (name, confidence) => ({
  type: 'roboflow_core/track_class_lock@v1',
  name: `${name}_lock`,
  image: '$inputs.image',
  detections: `$steps.${name}_track.tracked_detections`,
  min_votes: 3,
  lead_margin: 1,
  vote_confidence: confidence
});

const palette = (colors) => ({
  color_palette: 'CUSTOM', palette_size: colors.length, custom_colors: colors, color_axis: 'CLASS'
});
const BLUES = palette(['#1D6FE0', '#0B4DB3', '#3D8BF2', '#0F766E', '#5B6BE8', '#0E7FB8']);
const AMBERS = palette(['#D9480F', '#B45309', '#C2255C', '#9A3412']);

function draw(name, image, predictions, colors) {
  return [
    {
      type: 'roboflow_core/bounding_box_visualization@v1',
      name: `${name}_boxes`, image, predictions, thickness: 2, ...colors
    },
    {
      type: 'roboflow_core/label_visualization@v1',
      name: `${name}_labels`, image: `$steps.${name}_boxes.image`, predictions,
      text: 'Class and Confidence', text_scale: 0.5, text_padding: 5, ...colors
    }
  ];
}

const only = (name, classes) => ({
  type: 'roboflow_core/detections_filter@v1',
  name,
  predictions: '$steps.model.predictions',
  operations: [{
    type: 'DetectionsFilter',
    filter_operation: {
      type: 'StatementGroup',
      operator: 'and',
      statements: [{
        type: 'BinaryStatement',
        left_operand: { type: 'DynamicOperand', operations: [{ type: 'ExtractDetectionProperty', property_name: 'class_name' }] },
        comparator: { type: 'in (Sequence)' },
        right_operand: { type: 'StaticOperand', value: classes }
      }]
    }
  }]
});
const crop = (name, predictions) => ({ type: 'roboflow_core/dynamic_crop@v2', name, images: '$inputs.image', predictions });
const stitch = (name, predictions) => ({
  type: 'roboflow_core/detections_stitch@v2', name, reference_image: '$inputs.image', predictions, overlap_filtering_strategy: 'nms', iou_threshold: 0.3
});

const output = (name, selector) => ({ type: 'JsonField', name, coordinates_system: 'own', selector });

export function buildWorkflow({ mode = 'traffic', profile = 'balanced', readPlates = false, zoom = true } = {}) {
  const traffic = mode === 'traffic';
  const { model } = PROFILES[profile] || PROFILES.balanced;
  const steps = [
    detect('model', model, BASE_CONFIDENCE, traffic ? { class_filter: ROAD_CLASSES } : {}),
    track('model', '$steps.model.predictions', BASE_CONFIDENCE),
    lock('model', BASE_CONFIDENCE)
  ];
  const everything = '$steps.model_lock.tracked_detections';
  const outputs = [output('predictions', everything)];
  let canvas = '$inputs.image';

  if (traffic) {
    steps.push({
      type: 'roboflow_core/trace_visualization@v1',
      name: 'trails', image: canvas, predictions: everything, trace_length: 25, thickness: 2, ...BLUES
    });
    canvas = '$steps.trails.image';
  }
  steps.push(...draw('model', canvas, everything, BLUES));
  canvas = '$steps.model_labels.image';

  if (traffic) {
    for (const { name, output: field, model: id, confidence, classes } of SPECIALISTS) {
      // Helmets are not tracked here. src/scene.js ties each head to its motorcycle, which has a steadier track.
      // Their boxes also appear on the first frames, including a rider held up to the camera.
      const tracked = name !== 'helmet';
      const found = tracked ? `$steps.${name}_lock.tracked_detections` : `$steps.${name}.predictions`;
      steps.push(
        detect(name, id, confidence, classes ? { class_filter: classes } : {}),
        ...(tracked ? [track(name, `$steps.${name}.predictions`, confidence), lock(name, confidence)] : []),
        ...draw(name, canvas, found, AMBERS)
      );
      canvas = `$steps.${name}_labels.image`;
      outputs.push(output(field, found));
    }
    // Each detector shrinks the frame to about 640 pixels, which loses distant riders and plates. Cutting the vehicle
    // out of the full-size frame first is the zoom. With no vehicle in view these steps give null, so nothing that
    // draws the picture may depend on them: the video would go blank.
    if (profile !== 'fast' && zoom) {
      const helmet = SPECIALISTS[0];
      steps.push(
        only('bikes', BIKES),
        // A motorcycle's box stops at the seat. The riders' heads are up to one bike height above it.
        { type: 'roboflow_core/detection_offset@v2', name: 'rider_area', predictions: '$steps.bikes.predictions', offset_width: 60, offset_height: 210, units: 'Percent (%)' },
        crop('rider_zoom', '$steps.rider_area.predictions'),
        { ...detect('helmet_close', helmet.model, helmet.confidence, { class_filter: helmet.classes }), images: '$steps.rider_zoom.crops' },
        stitch('helmet_joined', '$steps.helmet_close.predictions')
      );
      outputs.push(output('helmets_close', '$steps.helmet_joined.predictions'));
    }
    if (readPlates) {
      steps.push(
        only('plated', PLATED),
        crop('vehicle_zoom', '$steps.plated.predictions'),
        { ...detect('plate', PLATE_MODEL.model, PLATE_MODEL.confidence), images: '$steps.vehicle_zoom.crops' },
        stitch('plate_joined', '$steps.plate.predictions'),
        // A little margin around the plate reads better than a tight cut.
        { type: 'roboflow_core/detection_offset@v2', name: 'plate_area', predictions: '$steps.plate_joined.predictions', offset_width: 24, offset_height: 24, units: 'Percent (%)' },
        crop('plate_crop', '$steps.plate_area.predictions'),
        { type: 'roboflow_core/fast_plate_ocr@v1', name: 'plate_ocr', images: '$steps.plate_crop.crops', model_size: 's', include_character_confidences: true },
        {
          type: 'roboflow_core/camera_focus@v2', name: 'plate_focus', image: '$inputs.image', detections: '$steps.plate_area.predictions',
          show_zebra_warnings: false, grid_overlay: 'None', show_hud: false, show_focus_peaking: false, show_center_marker: false
        }
      );
      // One entry per plate in every list, in the same order. src/plates.js relies on that.
      outputs.push(
        output('plate_boxes', '$steps.plate_area.predictions'),
        output('plates', '$steps.plate_ocr.result'),
        output('plate_scores', '$steps.plate_ocr.character_confidences'),
        output('plate_sharpness', '$steps.plate_focus.bbox_focus_measures'),
        output('plate_pictures', '$steps.plate_crop.crops')
      );
    }
  } else {
    steps.push({ type: 'roboflow_core/ocr_model@v1', name: 'ocr', images: '$inputs.image' });
    outputs.push(output('text', '$steps.ocr.result'));
  }

  // Privacy view: people and vehicles blurred before the picture leaves the workflow.
  steps.push({ type: 'roboflow_core/blur_visualization@v1', name: 'privacy', image: '$inputs.image', predictions: everything });
  outputs.push(output('annotated', canvas), output('blurred', '$steps.privacy.image'));

  return { version: '1.0', inputs: [{ type: 'InferenceImage', name: 'image' }], steps, outputs };
}

export function workflowSummary({ mode, profile, readPlates, zoom = true }) {
  const base = { source: 'predictions', label: mode === 'traffic' ? 'Road users' : 'People and objects', model: (PROFILES[profile] || PROFILES.balanced).model, threshold: BASE_CONFIDENCE };
  if (mode !== 'traffic') return [base, { source: 'text', label: 'Text reader', model: 'ocr' }];
  return [
    base,
    ...SPECIALISTS.map((item) => ({ source: item.output, label: item.label, model: item.model, threshold: item.confidence, map: item.map })),
    ...(profile === 'fast' || !zoom ? [] : [{ source: 'helmets_close', label: 'Helmet, zoomed in', model: SPECIALISTS[0].model, threshold: SPECIALISTS[0].confidence, map: SPECIALISTS[0].map }]),
    ...(readPlates ? [
      { source: 'plate_boxes', label: 'Number plate finder', model: PLATE_MODEL.model, threshold: PLATE_MODEL.confidence, map: PLATE_MODEL.map },
      { source: 'plates', label: 'Plate reader', model: 'fast_plate_ocr (s)' }
    ] : [])
  ];
}

const REGIONS = new Set(['us', 'eu', 'ap']);
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const names = (value, fallback) => {
  const list = Array.isArray(value) ? value.filter((item) => typeof item === 'string' && SLUG.test(item)).slice(0, 12) : [];
  return list.length ? list : fallback;
};

export class BadRequest extends Error {}

/** Turns what the browser asked for into what the server is willing to run. */
export function sessionPlan(request = {}, gpuPlan = 'webrtc-gpu-small') {
  const region = REGIONS.has(request.region) ? request.region : 'ap';
  const processingTimeout = request.timeout === 600 ? 600 : 3600;
  const common = { requestedRegion: region, requestedPlan: gpuPlan, processingTimeout, realtimeProcessing: true };

  if (request.custom) {
    const { workspaceName, workflowId, imageInputName } = request.custom;
    if (!SLUG.test(workspaceName || '') || !SLUG.test(workflowId || '')) {
      throw new BadRequest('Enter a valid Roboflow workspace name and workflow ID');
    }
    return {
      workflow: { workspaceName, workflowId },
      config: {
        ...common,
        imageInputName: SLUG.test(imageInputName || '') ? imageInputName : 'image',
        streamOutputNames: names(request.custom.streamOutputNames, ['output_image']).slice(0, 1),
        dataOutputNames: names(request.custom.dataOutputNames, ['predictions'])
      }
    };
  }

  const mode = request.mode === 'everyday' ? 'everyday' : 'traffic';
  const profile = PROFILES[request.profile] ? request.profile : 'balanced';
  // A picture that hides people and vehicles should not come with their number plates.
  const readPlates = mode === 'traffic' && request.readPlates === true && request.privacy !== true;
  const workflowSpec = buildWorkflow({ mode, profile, readPlates, zoom: request.zoom !== false });
  const images = new Set(['annotated', 'blurred']);
  return {
    workflow: { workflowSpec },
    config: {
      ...common,
      imageInputName: 'image',
      streamOutputNames: [request.privacy === true ? 'blurred' : 'annotated'],
      dataOutputNames: workflowSpec.outputs.map((item) => item.name).filter((name) => !images.has(name))
    }
  };
}
