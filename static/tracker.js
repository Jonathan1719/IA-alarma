const cdn = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
const model = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const handModel = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const visible = point => point && point.visibility >= 0.55;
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
    const shoulders = [pose[11], pose[12]];
    const points = pose.filter(visible);
    if (!shoulders.every(visible) || points.length < 6) return [];
    const [left, right] = shoulders;
    const center = {x: (left.x + right.x) / 2, y: (left.y + right.y) / 2};
    const scale = Math.max(0.09, distance(left, right));
    const nearest = previous.reduce((best, track) =>
      !best || distance(center, track.center) < distance(center, best.center) ? track : best, null);
    const prior = nearest && distance(nearest.center, center) < scale * 0.8 ? nearest : null;
    const wrists = [pose[15], pose[16]].map(wrist =>
      wrist && Number.isFinite(wrist.x) && Number.isFinite(wrist.y) ? wrist : null);
    const elbows = [pose[13], pose[14]].map(elbow =>
      elbow && Number.isFinite(elbow.x) && Number.isFinite(elbow.y) ? elbow : null);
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
      center, wrists, elbows, speed, velocity, scale,
      box: {
        left: clamp(Math.min(...points.map(p => p.x)) - 0.045),
        top: clamp(Math.min(...points.map(p => p.y)) - 0.045),
        right: clamp(Math.max(...points.map(p => p.x)) + 0.045),
        bottom: clamp(Math.max(...points.map(p => p.y)) + 0.045),
      },
    }];
  });
}

export function possibleIncident(tracks) {
  const detected = tracks.some((track, index) => track.wrists.some((wrist, hand) => {
    if (!wrist || track.speed[hand] < 2.2) return false;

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

export function drawHands(ctx, hands, red = false, debug = false, clear = true) {
  const {width, height} = ctx.canvas;
  if (clear) ctx.clearRect(0, 0, width, height);
  ctx.lineWidth = Math.max(2, width / 350);
  ctx.strokeStyle = red ? '#ff405b' : '#4be9cc';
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
