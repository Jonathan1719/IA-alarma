const cdn = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
const model = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const handModel = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const confidenceOf = point => point?.visibility ?? point?.presence;
const visible = point => {
  if (!point) return false;
  const confidence = confidenceOf(point);
  return confidence === undefined || (Number.isFinite(confidence) && confidence >= 0.25);
};
const confidentlyVisible = point => {
  const confidence = confidenceOf(point);
  return Number.isFinite(confidence) && confidence >= 0.55;
};
const clamp = value => Math.max(0, Math.min(1, value));
const threatPhrases = [
  /\bte voy a (?:matar|golpear|pegar|hacer dano|lastimar|apu[nñ]alar|disparar|romper)\b/,
  /\bte (?:mato|golpeo|pego)\b/,
  /\bte voy a dar (?:un tiro|una golpiza)\b/,
  /\bvas a arrepentirte\b/,
];

async function createTracker(files, PoseLandmarker, HandLandmarker, delegate) {
  const pose = await PoseLandmarker.createFromOptions(files, {
    baseOptions: {modelAssetPath: model, delegate},
    runningMode: 'VIDEO',
    numPoses: 3,
  });
  try {
    const hands = await HandLandmarker.createFromOptions(files, {
      baseOptions: {modelAssetPath: handModel, delegate},
      runningMode: 'VIDEO',
      numHands: 6,
    });
    return {pose, hands};
  } catch (error) {
    pose.close();
    throw error;
  }
}

export async function loadTracker() {
  const {FilesetResolver, PoseLandmarker, HandLandmarker} = await import(cdn + '/vision_bundle.mjs');
  const files = await FilesetResolver.forVisionTasks(cdn + '/wasm');
  try {
    return await createTracker(files, PoseLandmarker, HandLandmarker, 'GPU');
  } catch {
    return createTracker(files, PoseLandmarker, HandLandmarker, 'CPU');
  }
}

export function posesToTracks(poses, previous, elapsed) {
  return poses.flatMap(pose => {
    const landmarks = pose.map(point =>
      visible(point) && Number.isFinite(point.x) && Number.isFinite(point.y)
        && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
        ? point
        : null);
    const shoulders = [landmarks[11], landmarks[12]];
    const points = landmarks.filter(Boolean);
    if (points.length < 3) return [];
    const motionEligible = shoulders.every(Boolean);
    const hips = [landmarks[23], landmarks[24]];
    const anchors = motionEligible ? shoulders : hips.every(Boolean) ? hips : points;
    const center = anchors.length === 2
      ? {x: (anchors[0].x + anchors[1].x) / 2, y: (anchors[0].y + anchors[1].y) / 2}
      : {
          x: anchors.reduce((sum, point) => sum + point.x, 0) / anchors.length,
          y: anchors.reduce((sum, point) => sum + point.y, 0) / anchors.length,
        };
    const bounds = {
      left: Math.min(...points.map(point => point.x)),
      top: Math.min(...points.map(point => point.y)),
      right: Math.max(...points.map(point => point.x)),
      bottom: Math.max(...points.map(point => point.y)),
    };
    const bodySpan = Math.max(bounds.right - bounds.left, bounds.bottom - bounds.top);
    const scale = Math.max(
      0.09,
      motionEligible ? distance(shoulders[0], shoulders[1]) : Math.min(0.35, bodySpan * 0.25),
    );
    const nearest = previous.reduce((best, track) =>
      !best || distance(center, track.center) < distance(center, best.center) ? track : best, null);
    const prior = nearest && nearest.motionEligible === motionEligible &&
      distance(nearest.center, center) < scale * 0.8 ? nearest : null;
    const wrists = [landmarks[15], landmarks[16]];
    const elbows = [landmarks[13], landmarks[14]];
    const arms = [
      [landmarks[11], landmarks[13], landmarks[15]],
      [landmarks[12], landmarks[14], landmarks[16]],
    ].map(arm => arm.map(point =>
      visible(point) ? point : null));
    const speed = wrists.map((wrist, index) => {
      const old = prior?.wrists[index];
      if (!old || !wrist || elapsed < 0.04 || elapsed > 0.5) return 0;
      return Math.hypot(wrist.x - old.x - center.x + prior.center.x,
                        wrist.y - old.y - center.y + prior.center.y) / scale / elapsed;
    });
    const velocity = wrists.map((wrist, index) => {
      const old = prior?.wrists[index];
      if (!old || !wrist || elapsed < 0.04 || elapsed > 0.5) return {x: 0, y: 0};
      return {
        x: (wrist.x - old.x - center.x + prior.center.x) / scale / elapsed,
        y: (wrist.y - old.y - center.y + prior.center.y) / scale / elapsed,
      };
    });
    return [{
      center, wrists, elbows, arms, landmarks, speed, velocity, scale, motionEligible,
      box: {
        left: clamp(bounds.left - 0.045),
        top: clamp(bounds.top - 0.045),
        right: clamp(bounds.right + 0.045),
        bottom: clamp(bounds.bottom + 0.045),
      },
    }];
  });
}

export function updateIncidentEvents(state, detected, now, windowMs, rearmMs) {
  const events = state.events.filter(timestamp => now - timestamp < windowMs);
  let lastEvent = state.lastEvent;
  if (detected && !state.active && now - lastEvent >= rearmMs) {
    events.push(now);
    lastEvent = now;
  }
  return {events, active: detected, lastEvent};
}

export function possibleIncident(tracks) {
  const detected = tracks.some((track, index) => track.wrists.some((wrist, hand) => {
    if (!track.motionEligible || !wrist || track.speed[hand] < 2.2) return false;

    const elbow = track.elbows[hand];
    const wristDistance = distance(wrist, track.center);
    const elbowDistance = elbow ? distance(elbow, track.center) : 0;
    const armExtended = wristDistance > track.scale * 0.55 &&
      (!elbow || wristDistance > elbowDistance * 0.75);
    if (!armExtended) return false;

    return tracks.some((other, otherIndex) => {
      if (otherIndex === index) return false;
      const paddingX = other.scale * 0.35;
      const paddingY = other.scale * 0.35;
      if (wrist.x >= other.box.left - paddingX && wrist.x <= other.box.right + paddingX &&
          wrist.y >= other.box.top - paddingY && wrist.y <= other.box.bottom + paddingY) {
        return true;
      }

      const velocity = track.velocity?.[hand];
      if (!velocity) return false;
      const dx = other.center.x - wrist.x;
      const dy = other.center.y - wrist.y;
      const distanceToOther = Math.hypot(dx, dy);
      if (distanceToOther >= other.scale * 1.35) return false;
      const movingTowardOther = (velocity.x * dx + velocity.y * dy) /
        (Math.hypot(velocity.x, velocity.y) * Math.max(distanceToOther, 0.001));
      return movingTowardOther > 0.55;
    });
  }));

  return detected;
}

export function containsThreatPhrase(transcript) {
  const text = transcript.toLocaleLowerCase('es-EC').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
  if (/\b(?:no|nunca|jamas)\b.{0,24}\b(?:te voy a|te (?:mato|golpeo|pego))\b/.test(text)) {
    return false;
  }
  return threatPhrases.some(pattern => pattern.test(text));
}

const handConnections = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

const poseConnections = [
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  [11, 23], [12, 24], [23, 24], [23, 25], [24, 26], [25, 27], [26, 28],
  [27, 29], [28, 30], [29, 31], [30, 32], [27, 31], [28, 32],
];
const poseLandmarkIndices = [...new Set(poseConnections.flat())];

export function drawPose(ctx, tracks) {
  const {width, height} = ctx.canvas;
  ctx.save();
  ctx.lineWidth = Math.max(2, width / 320);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#38bdf8';
  ctx.fillStyle = ctx.strokeStyle;

  for (const track of tracks) {
    const points = (track.landmarks || []).map(point => point && ({
      x: point.x * width,
      y: point.y * height,
    }));
    ctx.beginPath();
    for (const [from, to] of poseConnections) {
      if (!points[from] || !points[to]) continue;
      ctx.moveTo(points[from].x, points[from].y);
      ctx.lineTo(points[to].x, points[to].y);
    }
    ctx.stroke();
    const leftEar = points[7];
    const rightEar = points[8];
    const leftShoulder = points[11];
    const rightShoulder = points[12];
    if (leftEar && rightEar && leftShoulder && rightShoulder &&
        confidentlyVisible(track.landmarks[7]) && confidentlyVisible(track.landmarks[8])) {
      const earDistance = Math.hypot(leftEar.x - rightEar.x, leftEar.y - rightEar.y);
      const shoulderWidth = distance(leftShoulder, rightShoulder);
      if (shoulderWidth > 0 && earDistance >= shoulderWidth * 0.12 &&
          earDistance <= shoulderWidth * 0.65) {
        const headCenterX = (leftEar.x + rightEar.x) / 2;
        const headCenterY = (leftEar.y + rightEar.y) / 2;
        const headRadiusX = earDistance * 0.75;
        const headRadiusY = earDistance * 0.9;
        ctx.beginPath();
        ctx.ellipse(headCenterX, headCenterY, headRadiusX, headRadiusY, 0, 0, Math.PI * 2);
        ctx.stroke();
        const shoulderCenterY = (leftShoulder.y + rightShoulder.y) / 2;
        if (shoulderCenterY > headCenterY + headRadiusY) {
          ctx.beginPath();
          ctx.moveTo(headCenterX, headCenterY + headRadiusY);
          ctx.lineTo((leftShoulder.x + rightShoulder.x) / 2, shoulderCenterY);
          ctx.stroke();
        }
      }
    }
    for (const index of poseLandmarkIndices) {
      const point = points[index];
      if (!point) continue;
      ctx.beginPath();
      ctx.arc(point.x, point.y, ctx.lineWidth, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

export function drawHands(ctx, hands, debug = false, clear = true) {
  const {width, height} = ctx.canvas;
  if (clear) ctx.clearRect(0, 0, width, height);
  ctx.lineWidth = Math.max(2, width / 350);
  ctx.strokeStyle = '#38bdf8';
  ctx.fillStyle = debug ? '#ff2d55' : ctx.strokeStyle;
  const radius = ctx.lineWidth * 1.5;

  for (const landmarks of hands) {
    if (landmarks.length !== 21) continue;
    const points = landmarks.map(({x, y}) => ({x: x * width, y: y * height}));
    const xs = points.map(point => point.x);
    const ys = points.map(point => point.y);
    const padding = Math.max(4, width / 100);
    const left = Math.max(0, Math.min(...xs) - padding);
    const top = Math.max(0, Math.min(...ys) - padding);
    const right = Math.min(width, Math.max(...xs) + padding);
    const bottom = Math.min(height, Math.max(...ys) + padding);
    ctx.strokeRect(left, top, right - left, bottom - top);

    ctx.beginPath();
    for (const [from, to] of handConnections) {
      ctx.moveTo(points[from].x, points[from].y);
      ctx.lineTo(points[to].x, points[to].y);
    }
    ctx.stroke();
    for (const {x, y} of points) {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
