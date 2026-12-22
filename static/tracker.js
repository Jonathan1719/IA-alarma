const cdn = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21';
const model = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
const handModel = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export function scaledFrameDimensions(width, height, maxDimension = 640) {
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const confidenceOf = point => point?.visibility ?? point?.presence;
const visible = point => {
  if (!point) return false;
  const confidence = confidenceOf(point);
  return confidence === undefined || (Number.isFinite(confidence) && confidence >= 0.25);
};
const clamp = value => Math.max(0, Math.min(1, value));
const threatPhrases = [
  /\bte voy a (?:matar|golpear|pegar|hacer dano|lastimar|apu[nñ]alar|disparar|romper)\b/,
  /\bte (?:mato|golpeo|pego)\b/,
  /\bte voy a dar (?:un tiro|una golpiza)\b/,
  /\bvas a arrepentirte\b/,
];
const selfHarmPhrases = [
  /\bme (?:estoy )?haciendo dano\b/,
  /\b(?:quiero hacerme dano|me quiero hacer dano)\b/,
  /\bme voy a cortar\b/,
  /\b(?:quiero cortarme|me quiero cortar)\b/,
  /\b(?:quiero suicidarme|me quiero suicidar|me voy a suicidar)\b/,
  /\b(?:quiero quitarme la vida|me quiero quitar la vida|me voy a quitar la vida)\b/,
];
const helpPhrases = [
  /\b(?:ayuda|ayudame|auxilio|socorro|help(?: me)?|necesito que me ayuden)\b/,
  /\bllama(?:n)? a (?:la )?(?:policia|911)\b/,
  /\bme estan (?:atacando|haciendo dano|robando|siguiendo)\b/,
  /\bme (?:estan )?(?:arranchando|arrebatando|robando) (?:el|mi) (?:celular|telefono)\b/,
  /\bme (?:estan quitando|quitan) (?:el|mi) (?:celular|telefono)\b/,
];
const insultPhrases = [
  /\b(?:idiota|estupido|imbecil|inutil|basura|pendej[oa]|cabron|malparid[oa]|maricon|marica|culero|mierda)\b/,
  /\b(?:hijo|hija) de (?:puta|perra)\b/,
  /\bhijueputa\b/,
];

async function createTracker(files, PoseLandmarker, HandLandmarker, delegate) {
  const pose = await PoseLandmarker.createFromOptions(files, {
    baseOptions: {modelAssetPath: model, delegate},
    runningMode: 'VIDEO',
    numPoses: 3,
    minPoseDetectionConfidence: 0.35,
    minPosePresenceConfidence: 0.35,
    minTrackingConfidence: 0.35,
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
  const {FilesetResolver, PoseLandmarker, HandLandmarker} =
    await import(cdn + '/vision_bundle.mjs');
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
    const bodySpeed = prior && elapsed >= 0.04 && elapsed <= 0.5
      ? distance(center, prior.center) / scale / elapsed
      : 0;
    const velocity = wrists.map((wrist, index) => {
      const old = prior?.wrists[index];
      if (!old || !wrist || elapsed < 0.04 || elapsed > 0.5) return {x: 0, y: 0};
      return {
        x: (wrist.x - old.x - center.x + prior.center.x) / scale / elapsed,
        y: (wrist.y - old.y - center.y + prior.center.y) / scale / elapsed,
      };
    });
    return [{
      center, wrists, elbows, arms, landmarks, speed, velocity, bodySpeed, scale, motionEligible,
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

export function classifyPossibleAction(tracks) {
  for (const [index, track] of tracks.entries()) {
    if (!track.motionEligible) continue;
    const head = track.landmarks[0];
    const defensiveHands = track.arms.map(([shoulder, , wrist]) =>
      Boolean(head && shoulder && wrist
        && distance(wrist, head) < track.scale * 0.9
        && wrist.y < shoulder.y + track.scale * 0.3));
    if (defensiveHands.filter(Boolean).length === 2) return 'defensa';

    const movingBlock = track.arms.some(([shoulder, elbow, wrist], hand) =>
      Boolean(head && shoulder && elbow && wrist
        && track.speed[hand] >= 3.2
        && distance(wrist, head) < track.scale * 1.1
        && wrist.y < shoulder.y + track.scale * 0.3));
    if (movingBlock) return 'bloqueo';

    for (const [hand, wrist] of track.wrists.entries()) {
      if (!wrist || track.speed[hand] < 4.0) continue;
      const elbow = track.elbows[hand];
      const wristDistance = distance(wrist, track.center);
      const elbowDistance = elbow ? distance(elbow, track.center) : 0;
      if (wristDistance <= track.scale * 0.55
          || (elbow && wristDistance <= elbowDistance * 0.75)) {
        continue;
      }

      const possibleImpact = tracks.some((other, otherIndex) =>
        otherIndex !== index && other.box
        && wrist.x >= other.box.left && wrist.x <= other.box.right
        && wrist.y >= other.box.top && wrist.y <= other.box.bottom);
      const directedAtPerson = possibleImpact || tracks.some((other, otherIndex) => {
        if (otherIndex === index) return false;
        if (!other.box) return false;
        const paddingX = other.scale * 0.35;
        const paddingY = other.scale * 0.35;
        if (wrist.x >= other.box.left - paddingX && wrist.x <= other.box.right + paddingX
            && wrist.y >= other.box.top - paddingY && wrist.y <= other.box.bottom + paddingY) {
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
      return possibleImpact ? 'impacto-posible'
        : directedAtPerson ? 'golpe-dirigido' : 'golpe-posible';
    }
  }
  return null;
}

export function hasSuddenMovement(tracks) {
  return tracks.some(track => track.motionEligible &&
    (track.bodySpeed >= 2.5 ||
      track.speed?.some(speed => Number.isFinite(speed) && speed >= 2.5)));
}

export function weaponsNearPerson(detections, tracks, sourceWidth, sourceHeight) {
  if (!sourceWidth || !sourceHeight || !tracks.length) return [];

  return detections.filter(detection => {
    const box = detection.box;
    if (!box || ![box.left, box.top, box.right, box.bottom].every(Number.isFinite)
        || box.right <= box.left || box.bottom <= box.top) {
      return false;
    }
    const weaponBox = {
      left: box.left / sourceWidth,
      top: box.top / sourceHeight,
      right: box.right / sourceWidth,
      bottom: box.bottom / sourceHeight,
    };

    return tracks.some(track => {
      const personBox = track.box;
      if (!personBox
          || ![personBox.left, personBox.top, personBox.right, personBox.bottom].every(Number.isFinite)) {
        return false;
      }
      const margin = Math.max(0.025, Math.min(0.08, (track.scale || 0.1) * 0.25));
      return weaponBox.right >= personBox.left - margin
        && weaponBox.left <= personBox.right + margin
        && weaponBox.bottom >= personBox.top - margin
        && weaponBox.top <= personBox.bottom + margin;
    });
  });
}

export function weaponsHeldInHand(detections, hands, sourceWidth, sourceHeight) {
  if (!sourceWidth || !sourceHeight || !hands.length) return [];
  const handPoints = hands.flatMap(hand => hand.filter(point =>
    point && Number.isFinite(point.x) && Number.isFinite(point.y)));
  if (!handPoints.length) return [];

  return detections.filter(detection => {
    const box = detection.box;
    if (!box || ![box.left, box.top, box.right, box.bottom].every(Number.isFinite)
        || box.right <= box.left || box.bottom <= box.top) {
      return false;
    }
    const marginX = Math.max(8, (box.right - box.left) * 0.08) / sourceWidth;
    const marginY = Math.max(8, (box.bottom - box.top) * 0.08) / sourceHeight;
    return handPoints.some(point => {
      const x = point.x * sourceWidth;
      const y = point.y * sourceHeight;
      return x >= box.left - marginX * sourceWidth
        && x <= box.right + marginX * sourceWidth
        && y >= box.top - marginY * sourceHeight
        && y <= box.bottom + marginY * sourceHeight;
    });
  });
}

export function weaponAlertReady(consecutiveDetections) {
  return consecutiveDetections >= 2;
}

export function persistentWeaponDetections(previous, current, minimumScore = 0.45) {
  const overlap = (first, second) => {
    const firstArea = Math.max(0, first.right - first.left) * Math.max(0, first.bottom - first.top);
    const secondArea = Math.max(0, second.right - second.left) * Math.max(0, second.bottom - second.top);
    if (!firstArea || !secondArea) return 0;
    const width = Math.max(0, Math.min(first.right, second.right) - Math.max(first.left, second.left));
    const height = Math.max(0, Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top));
    const intersection = width * height;
    return intersection / (firstArea + secondArea - intersection);
  };
  return current.filter(detection => detection.score >= minimumScore
    && previous.some(prior => prior.label === detection.label
      && prior.score >= minimumScore
      && prior.box && detection.box
      && overlap(prior.box, detection.box) >= 0.15));
}

export function containsThreatPhrase(transcript) {
  const text = normalizeTranscript(transcript);
  if (/\b(?:no|nunca|jamas)\b.{0,24}\b(?:te voy a|te (?:mato|golpeo|pego))\b/.test(text)) {
    return false;
  }
  return threatPhrases.some(pattern => pattern.test(text));
}

export function containsSelfHarmPhrase(transcript) {
  const text = normalizeTranscript(transcript);
  if (/\b(?:no|nunca|jamas)\s+(?:me (?:estoy )?haciendo dano|quiero hacerme dano|me quiero hacer dano|me voy a cortar|quiero cortarme|me quiero cortar|quiero suicidarme|me quiero suicidar|me voy a suicidar|quiero quitarme la vida|me quiero quitar la vida|me voy a quitar la vida)\b/.test(text)) {
    return false;
  }
  return selfHarmPhrases.some(pattern => pattern.test(text));
}

function normalizeTranscript(transcript) {
  return transcript.toLocaleLowerCase('es-EC').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
}

export function containsHelpPhrase(transcript) {
  const text = normalizeTranscript(transcript);
  return helpPhrases.some(pattern => pattern.test(text));
}

export function containsInsultPhrase(transcript) {
  const text = normalizeTranscript(transcript);
  return insultPhrases.some(pattern => pattern.test(text));
}

function isOpenHelpHand(hand) {
  if (!Array.isArray(hand) || hand.length < 21) return false;
  const wrist = hand[0];
  if (![0, 4, 5, 9, 17].every(index =>
    hand[index] && Number.isFinite(hand[index].x) && Number.isFinite(hand[index].y))) {
    return false;
  }
  const palmWidth = distance(hand[5], hand[17]);
  if (!wrist || !Number.isFinite(palmWidth) || palmWidth <= 0) return false;
  const extendedFingers = [[6, 8], [10, 12], [14, 16], [18, 20]]
    .filter(([pip, tip]) =>
      hand[pip] && hand[tip] &&
      distance(hand[tip], wrist) > distance(hand[pip], wrist) * 1.12).length;
  return extendedFingers >= 3 && distance(hand[4], hand[5]) > palmWidth * 0.6;
}

function isClosedHelpHand(hand) {
  if (!Array.isArray(hand) || hand.length < 21) return false;
  const wrist = hand[0];
  if (![0, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17, 18, 20].every(index =>
    hand[index] && Number.isFinite(hand[index].x) && Number.isFinite(hand[index].y))) {
    return false;
  }
  const palmWidth = distance(hand[5], hand[17]);
  if (!wrist || !Number.isFinite(palmWidth) || palmWidth <= 0) return false;
  const fingersFolded = [[6, 8], [10, 12], [14, 16], [18, 20]]
    .every(([pip, tip]) =>
      hand[pip] && hand[tip] &&
      distance(hand[tip], wrist) < distance(hand[pip], wrist) * 1.1);
  const palmCenter = [5, 9, 13, 17].reduce((center, index) => ({
    x: center.x + hand[index].x / 4,
    y: center.y + hand[index].y / 4,
  }), {x: 0, y: 0});
  return fingersFolded && distance(hand[4], palmCenter) < palmWidth * 0.85;
}

function isThumbTuckedHelpHand(hand) {
  if (!Array.isArray(hand) || hand.length < 21) return false;
  if (![0, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17, 18, 20].every(index =>
    hand[index] && Number.isFinite(hand[index].x) && Number.isFinite(hand[index].y))) {
    return false;
  }
  const palmWidth = distance(hand[5], hand[17]);
  if (!Number.isFinite(palmWidth) || palmWidth <= 0) return false;
  const extendedFingers = [[6, 8], [10, 12], [14, 16], [18, 20]]
    .filter(([pip, tip]) =>
      distance(hand[tip], hand[0]) > distance(hand[pip], hand[0]) * 1.12).length;
  const palmCenter = [5, 9, 13, 17].reduce((center, index) => ({
    x: center.x + hand[index].x / 4,
    y: center.y + hand[index].y / 4,
  }), {x: 0, y: 0});
  return extendedFingers >= 3 && distance(hand[4], palmCenter) < palmWidth * 0.85;
}

function helpHandCenter(hand) {
  return {x: (hand[0].x + hand[9].x) / 2, y: (hand[0].y + hand[9].y) / 2};
}

export function updateHelpGesture(state, hands, now) {
  const landmarks = Array.isArray(hands) ? hands : [];
  let openAt = state?.openAt;
  let thumbTuckedAt = state?.thumbTuckedAt;
  let center = state?.center;
  let openHandPresent = Boolean(state?.openHandPresent);
  if (openAt !== undefined && now - openAt > 3000) {
    openAt = undefined;
    thumbTuckedAt = undefined;
    center = undefined;
  }
  const openHand = landmarks.find(isOpenHelpHand);
  if (openHand) {
    thumbTuckedAt = undefined;
    if (openAt === undefined && !openHandPresent) {
      openAt = now;
      center = helpHandCenter(openHand);
    }
    openHandPresent = true;
  } else {
    openHandPresent = false;
  }
  const thumbTuckedHand = landmarks.find(isThumbTuckedHelpHand);
  if (thumbTuckedHand && openAt !== undefined && thumbTuckedAt === undefined
      && now - openAt <= 3000
      && center && distance(center, helpHandCenter(thumbTuckedHand)) <= 0.25) {
    thumbTuckedAt = now;
  }
  const closedHand = landmarks.find(isClosedHelpHand);
  const sameHand = closedHand && openAt !== undefined && thumbTuckedAt !== undefined
    && now - thumbTuckedAt <= 3000 && now - openAt <= 3000
    && center && distance(center, helpHandCenter(closedHand)) <= 0.25;
  if (sameHand) {
    return {
      state: {
        openAt: undefined,
        thumbTuckedAt: undefined,
        center: undefined,
        openHandPresent: false,
      },
      pending: false,
      detected: true,
    };
  }
  return {
    state: {openAt, thumbTuckedAt, center, openHandPresent},
    pending: openAt !== undefined,
    detected: false,
  };
}

const handConnections = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

const poseConnections = [
  [11, 12], [11, 13], [13, 15],
  [12, 14], [14, 16],
  [11, 23], [12, 24], [23, 24], [23, 25], [24, 26], [25, 27], [26, 28],
  [27, 29], [28, 30], [29, 31], [30, 32], [27, 31], [28, 32],
];
const poseLandmarkIndices = [
  11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32,
];

export function drawPose(ctx, tracks) {
  const {width, height} = ctx.canvas;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const track of tracks) {
    const points = (track.landmarks || []).map(point => point && ({
      x: point.x * width,
      y: point.y * height,
    }));

    const shoulders = [points[11], points[12]];
    const hips = [points[23], points[24]];
    let torsoBottom = hips;
    let estimatedTorso = false;
    if (shoulders.every(Boolean) && !hips.every(Boolean)) {
      const shoulderWidth = distance(shoulders[0], shoulders[1]);
      if (shoulderWidth > 0) {
        const across = {
          x: (shoulders[1].x - shoulders[0].x) / shoulderWidth,
          y: (shoulders[1].y - shoulders[0].y) / shoulderWidth,
        };
        let down = {x: -across.y, y: across.x};
        if (down.y < 0) down = {x: -down.x, y: -down.y};
        const shoulderCenter = {
          x: (shoulders[0].x + shoulders[1].x) / 2,
          y: (shoulders[0].y + shoulders[1].y) / 2,
        };
        const depth = Math.min(shoulderWidth * 0.85, height - shoulderCenter.y - 2);
        const halfWidth = shoulderWidth * 0.34;
        if (depth > shoulderWidth * 0.2) {
          const lowerCenter = {
            x: shoulderCenter.x + down.x * depth,
            y: shoulderCenter.y + down.y * depth,
          };
          torsoBottom = [
            {
              x: lowerCenter.x - across.x * halfWidth,
              y: lowerCenter.y - across.y * halfWidth,
            },
            {
              x: lowerCenter.x + across.x * halfWidth,
              y: lowerCenter.y + across.y * halfWidth,
            },
          ];
          estimatedTorso = true;
        }
      }
    }
    if (shoulders.every(Boolean) && torsoBottom.every(Boolean)) {
      ctx.beginPath();
      ctx.moveTo(shoulders[0].x, shoulders[0].y);
      ctx.lineTo(shoulders[1].x, shoulders[1].y);
      ctx.lineTo(torsoBottom[1].x, torsoBottom[1].y);
      ctx.lineTo(torsoBottom[0].x, torsoBottom[0].y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.65)';
      ctx.lineWidth = Math.max(1.5, width / 400);
      ctx.setLineDash(estimatedTorso ? [7, 6] : []);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.beginPath();
    for (const [from, to] of poseConnections) {
      if (!points[from] || !points[to]) continue;
      ctx.moveTo(points[from].x, points[from].y);
      ctx.lineTo(points[to].x, points[to].y);
    }
    ctx.strokeStyle = 'rgba(3, 18, 31, 0.88)';
    ctx.lineWidth = Math.max(6, width / 100);
    ctx.stroke();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = Math.max(2.5, width / 240);
    ctx.stroke();

    const ears = [points[7], points[8]];
    const nose = points[0];
    const shoulderWidth = shoulders.every(Boolean) ? distance(shoulders[0], shoulders[1]) : 0;
    const earDistance = ears.every(Boolean) ? distance(ears[0], ears[1]) : 0;
    const plausibleEars = earDistance > width * 0.025
      && earDistance < width * 0.2
      && (!shoulderWidth || earDistance < shoulderWidth * 0.65);
    const headWidth = plausibleEars ? earDistance : shoulderWidth * 0.38;
    if (headWidth > width * 0.025 && headWidth < width * 0.2) {
      const anchor = plausibleEars
        ? {
            x: (ears[0].x + ears[1].x) / 2,
            y: (ears[0].y + ears[1].y) / 2,
          }
        : nose;
      const head = anchor && {x: anchor.x, y: anchor.y - headWidth * 0.08};
      const shoulderCenter = shoulders.every(Boolean)
        ? {
            x: (shoulders[0].x + shoulders[1].x) / 2,
            y: (shoulders[0].y + shoulders[1].y) / 2,
          }
        : null;
      const headPositionIsPlausible = head
        && (!shoulderCenter
          || (shoulderCenter.y - head.y > shoulderWidth * 0.12
            && Math.abs(head.x - shoulderCenter.x) < shoulderWidth * 0.65));
      if (headPositionIsPlausible) {
        ctx.beginPath();
        ctx.ellipse(
          head.x,
          head.y,
          headWidth * 0.48,
          headWidth * 0.59,
          0,
          0,
          Math.PI * 2,
        );
        ctx.strokeStyle = 'rgba(3, 18, 31, 0.88)';
        ctx.lineWidth = Math.max(6, width / 100);
        ctx.stroke();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = Math.max(2.5, width / 240);
        ctx.stroke();
      }
    }

    for (const index of poseLandmarkIndices) {
      const point = points[index];
      if (!point) continue;
      ctx.beginPath();
      ctx.arc(point.x, point.y, Math.max(3, width / 180), 0, Math.PI * 2);
      ctx.fillStyle = '#dff7ff';
      ctx.fill();
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = Math.max(1.5, width / 400);
      ctx.stroke();
    }
  }

  ctx.restore();
}

export function drawObjectDetections(ctx, detections, sourceWidth, sourceHeight) {
  if (!sourceWidth || !sourceHeight) return;
  const scaleX = ctx.canvas.width / sourceWidth;
  const scaleY = ctx.canvas.height / sourceHeight;
  ctx.save();
  ctx.strokeStyle = '#ff314f';
  ctx.lineWidth = Math.max(5, ctx.canvas.width / 180);
  ctx.font = `${Math.max(14, ctx.canvas.width / 80)}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  for (const detection of detections) {
    const box = detection.box;
    if (!box || ![box.left, box.top, box.right, box.bottom].every(Number.isFinite)
        || typeof detection.label !== 'string' || !Number.isFinite(detection.score)) {
      continue;
    }
    const left = box.left * scaleX;
    const top = box.top * scaleY;
    const width = (box.right - box.left) * scaleX;
    const height = (box.bottom - box.top) * scaleY;
    ctx.fillStyle = 'rgba(255, 49, 79, 0.12)';
    ctx.fillRect(left, top, width, height);
    ctx.strokeRect(left, top, width, height);
    const proximity = detection.nearPerson ? ' · cerca de persona' : '';
    const label = `${detection.label} · puntaje ${Math.round(detection.score * 100)}%${proximity}`;
    const labelWidth = ctx.measureText(label).width + 10;
    const labelTop = Math.max(0, top - 22);
    ctx.fillStyle = '#ff314f';
    ctx.fillRect(left, labelTop, labelWidth, 22);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, left + 5, labelTop + 11);
  }
  ctx.restore();
}

export function drawHands(ctx, hands, debug = false, clear = true) {
  const {width, height} = ctx.canvas;
  ctx.save();
  if (clear) ctx.clearRect(0, 0, width, height);
  const accent = debug ? '#ff2d55' : '#38bdf8';
  const outlineWidth = Math.max(5, width / 120);
  const boneWidth = Math.max(2, width / 300);
  const palmIndices = [0, 5, 9, 13, 17];

  for (const landmarks of hands) {
    if (landmarks.length !== 21) continue;
    const points = landmarks.map(({x, y}) => ({x: x * width, y: y * height}));

    ctx.beginPath();
    for (const [index, pointIndex] of palmIndices.entries()) {
      const point = points[pointIndex];
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    }
    ctx.closePath();
    ctx.fillStyle = debug ? 'rgba(255, 45, 85, 0.16)' : 'rgba(56, 189, 248, 0.16)';
    ctx.fill();

    ctx.beginPath();
    for (const [from, to] of handConnections) {
      ctx.moveTo(points[from].x, points[from].y);
      ctx.lineTo(points[to].x, points[to].y);
    }
    ctx.strokeStyle = 'rgba(3, 18, 31, 0.9)';
    ctx.lineWidth = outlineWidth;
    ctx.stroke();
    ctx.strokeStyle = accent;
    ctx.lineWidth = boneWidth;
    ctx.stroke();

    ctx.lineWidth = Math.max(1.5, width / 420);
    for (const {x, y} of points) {
      ctx.beginPath();
      ctx.arc(x, y, Math.max(2, width / 420), 0, Math.PI * 2);
      ctx.fillStyle = '#e0f7ff';
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.stroke();
    }
  }
  ctx.restore();
}
