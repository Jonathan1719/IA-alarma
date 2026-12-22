import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('./tracker.js', import.meta.url), 'utf8');
const tracker = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
);
const page = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const {
  posesToTracks, classifyPossibleAction, drawPose, updateIncidentEvents, scaledFrameDimensions,
  weaponsNearPerson, weaponAlertReady, persistentWeaponDetections, drawHands, drawObjectDetections,
  hasSuddenMovement, containsHelpPhrase, containsInsultPhrase, updateHelpGesture,
} = tracker;

const WINDOW_MS = 1500;
const REARM_MS = 300;

test('keeps the user dashboard outside the admin-only layout', () => {
  const layoutStart = page.indexOf('<div class="layout admin-only" id="adminLayout">');
  const userViewStart = page.indexOf('<section id="userView"');
  assert.notEqual(layoutStart, -1);
  assert.notEqual(userViewStart, -1);
  assert.ok(userViewStart > layoutStart);

  const layoutMarkup = page.slice(layoutStart, userViewStart);
  const openDivs = [...layoutMarkup.matchAll(/<div\b[^>]*>/g)].length;
  const closedDivs = [...layoutMarkup.matchAll(/<\/div>/g)].length;
  assert.equal(openDivs, closedDivs, 'admin layout should be closed before user dashboard');
});

test('scales analysis frames to at most 640 pixels without enlarging smaller video', () => {
  assert.deepEqual(scaledFrameDimensions(1280, 720), {width: 640, height: 360});
  assert.deepEqual(scaledFrameDimensions(640, 480), {width: 640, height: 480});
});

test('scales labeled weapon boxes from the analysis frame to the camera overlay', () => {
  const boxes = [];
  const ctx = {
    canvas: {width: 1280, height: 720},
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
    font: '',
    textBaseline: '',
    labels: [],
    save() {},
    restore() {},
    strokeRect(...box) { boxes.push(box); },
    measureText(text) { return {width: text.length * 8}; },
    fillRect() {},
    fillText(text) { this.labels.push(text); },
  };
  drawObjectDetections(ctx, [{
    label: 'Katana',
    score: 0.8,
    box: {left: 100, top: 50, right: 300, bottom: 150},
    nearPerson: true,
  }], 640, 360);

  assert.deepEqual(boxes, [[200, 100, 400, 200]]);
  assert.deepEqual(ctx.labels, ['Katana · puntaje 80% · cerca de persona']);
});

test('marks a weapon box that overlaps or is close to a tracked person', () => {
  const knifeNearBody = {
    label: 'Cuchillo',
    box: {left: 280, top: 160, right: 360, bottom: 220},
  };
  const knifeFarAway = {
    label: 'Cuchillo',
    box: {left: 10, top: 10, right: 30, bottom: 30},
  };
  const knifeCloseToBody = {
    label: 'Cuchillo',
    box: {left: 200, top: 160, right: 230, bottom: 190},
  };
  const tracks = [{
    box: {left: 0.4, top: 0.1, right: 0.7, bottom: 0.9},
    scale: 0.2,
  }];

  assert.deepEqual(
    weaponsNearPerson([knifeNearBody, knifeFarAway], tracks, 640, 360),
    [knifeNearBody],
  );
  assert.deepEqual(
    weaponsNearPerson([knifeCloseToBody], tracks, 640, 360),
    [knifeCloseToBody],
  );
  assert.deepEqual(weaponsNearPerson([knifeNearBody], [], 640, 360), []);
});

test('detects sudden arm or body movement without requiring a second person', () => {
  assert.equal(hasSuddenMovement([{motionEligible: true, speed: [2.5, 0]}]), true);
  assert.equal(hasSuddenMovement([{motionEligible: true, speed: [2.49, 0]}]), false);
  assert.equal(hasSuddenMovement([{motionEligible: false, speed: [3, 0]}]), false);

  const pose = centerX => {
    const landmarks = Array(17).fill(null);
    landmarks[0] = {x: centerX, y: 0.2};
    landmarks[11] = {x: centerX - 0.1, y: 0.4};
    landmarks[12] = {x: centerX + 0.1, y: 0.4};
    return landmarks;
  };
  const previous = posesToTracks([pose(0.45)], [], 0.1);
  const moved = posesToTracks([pose(0.5)], previous, 0.1);
  assert.equal(hasSuddenMovement(moved), true);
});

test('recognizes spoken help requests and common Spanish insults', () => {
  assert.equal(containsHelpPhrase('¡Auxilio, ayúdame!'), true);
  assert.equal(containsHelpPhrase('Llama a la policía'), true);
  assert.equal(containsHelpPhrase('Me están arranchando el celular'), true);
  assert.equal(containsHelpPhrase('Buenos días'), false);
  assert.equal(containsInsultPhrase('Eres un imbécil'), true);
  assert.equal(containsInsultPhrase('hijueputa'), true);
  assert.equal(containsInsultPhrase('Necesito ayuda con la tarea'), false);
});

test('recognizes the open-palm, tucked-thumb, fist sequence', () => {
  const hand = (phase, xOffset = 0) => {
    const points = Array.from({length: 21}, () => ({x: 0.5 + xOffset, y: 0.6}));
    points[0] = {x: 0.5 + xOffset, y: 0.9};
    points[5] = {x: 0.35 + xOffset, y: 0.52};
    points[9] = {x: 0.45 + xOffset, y: 0.48};
    points[13] = {x: 0.55 + xOffset, y: 0.5};
    points[17] = {x: 0.65 + xOffset, y: 0.55};
    points[4] = phase === 'open'
      ? {x: 0.12 + xOffset, y: 0.56}
      : {x: 0.5 + xOffset, y: 0.55};
    for (const [pip, tip, pipPoint, tipPoint] of [
      [6, 8, [0.33, 0.38], [0.3, 0.2]],
      [10, 12, [0.45, 0.3], [0.45, 0.1]],
      [14, 16, [0.57, 0.35], [0.6, 0.17]],
      [18, 20, [0.68, 0.42], [0.72, 0.27]],
    ]) {
      points[pip] = {x: pipPoint[0] + xOffset, y: pipPoint[1]};
      points[tip] = phase === 'fist'
        ? {x: 0.5 + xOffset, y: 0.64}
        : {x: tipPoint[0] + xOffset, y: tipPoint[1]};
    }
    return points;
  };

  const open = updateHelpGesture({}, [hand('open')], 1000);
  assert.equal(open.detected, false);
  assert.equal(open.pending, true);
  const tuckedThumb = updateHelpGesture(open.state, [hand('tucked')], 1300);
  assert.equal(tuckedThumb.detected, false);
  const closed = updateHelpGesture(tuckedThumb.state, [hand('fist')], 1600);
  assert.equal(closed.detected, true);
  assert.equal(closed.pending, false);

  const isolatedFist = updateHelpGesture({}, [hand('fist')], 1600);
  assert.equal(isolatedFist.detected, false);
  const skippedThumb = updateHelpGesture(open.state, [hand('fist')], 1600);
  assert.equal(skippedThumb.detected, false);
  const unrelatedHand = updateHelpGesture(open.state, [hand('fist', 0.4)], 1600);
  assert.equal(unrelatedHand.detected, false);
  const expired = updateHelpGesture(open.state, [hand('fist')], 5000);
  assert.equal(expired.detected, false);
  const heldOpen = updateHelpGesture(open.state, [hand('open')], 5000);
  assert.equal(heldOpen.pending, false);
  assert.equal(updateHelpGesture(heldOpen.state, [hand('open')], 5100).pending, false);
  assert.equal(updateHelpGesture({}, undefined, 6000).detected, false);
  assert.doesNotThrow(() => updateHelpGesture({}, [Array(21)], 7000));
});

test('requires two separate high-confidence frames before a weapon alarm', () => {
  const firstFrame = [{
    label: 'Cuchillo',
    score: 0.7,
    box: {left: 100, top: 100, right: 180, bottom: 140},
  }];
  const matchingFrame = [{
    label: 'Cuchillo',
    score: 0.68,
    box: {left: 105, top: 102, right: 185, bottom: 142},
  }];
  const unrelatedFrame = [{
    label: 'Cuchillo',
    score: 0.72,
    box: {left: 400, top: 250, right: 480, bottom: 300},
  }];
  const lowConfidence = [{...firstFrame[0], score: 0.27}];

  assert.equal(weaponAlertReady(1), false);
  assert.equal(weaponAlertReady(2), true);
  assert.deepEqual(persistentWeaponDetections([], firstFrame), []);
  assert.deepEqual(persistentWeaponDetections(lowConfidence, lowConfidence), []);
  assert.deepEqual(persistentWeaponDetections(firstFrame, unrelatedFrame), []);
  assert.deepEqual(persistentWeaponDetections(firstFrame, matchingFrame), matchingFrame);
});

function update(state, detected, now) {
  return updateIncidentEvents(state, detected, now, WINDOW_MS, REARM_MS);
}

test('exposes visible shoulder, elbow, and wrist landmarks for both arms', () => {
  const pose = Array.from({length: 17}, () => ({x: 0.5, y: 0.5, visibility: 1}));
  pose[11] = {x: 0.4, y: 0.2, visibility: 1};
  pose[13] = {x: 0.3, y: 0.4, visibility: 1};
  pose[15] = {x: 0.2, y: 0.6, visibility: 1};
  pose[12] = {x: 0.6, y: 0.2, visibility: 1};
  pose[14] = {x: 0.7, y: 0.4, visibility: 1};
  pose[16] = {x: 0.8, y: 0.6, visibility: 1};

  const [track] = posesToTracks([pose], [], 0.1);

  assert.deepEqual(track.arms.map(arm => arm.map(point => [point.x, point.y])), [
    [[0.4, 0.2], [0.3, 0.4], [0.2, 0.6]],
    [[0.6, 0.2], [0.7, 0.4], [0.8, 0.6]],
  ]);
});

test('draws the body skeleton without facial landmarks in blue', () => {
  const pose = Array.from({length: 33}, (_, index) => ({
    x: 0.1 + (index % 8) * 0.1,
    y: 0.1 + Math.floor(index / 8) * 0.15,
  }));
  pose[0] = {x: 0.5, y: 0.15};
  pose[7] = {x: 0.46, y: 0.14, visibility: 1};
  pose[8] = {x: 0.54, y: 0.14, visibility: 1};
  pose[11] = {x: 0.4, y: 0.25};
  pose[12] = {x: 0.6, y: 0.25};
  const [track] = posesToTracks([pose], [], 0.1);
  const ctx = {
    canvas: {width: 960, height: 720},
    lineWidth: 0,
    strokeStyle: '',
    fillStyle: '',
    segments: 0,
    dots: 0,
    heads: 0,
    strokeColors: [],
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() { this.segments++; },
    closePath() {},
    setLineDash() {},
    stroke() { this.strokeColors.push(this.strokeStyle); },
    arc() { this.dots++; },
    ellipse() { this.heads++; },
    fill() {},
  };
  drawPose(ctx, [track]);

  assert.equal(track.landmarks.length, 33);
  assert.equal(ctx.segments, 21);
  assert.equal(ctx.dots, 16);
  assert.equal(ctx.heads, 1);
  assert.ok(ctx.strokeColors.includes('#38bdf8'));
});

test('draws hand palms and bones without bounding boxes', () => {
  const rectangles = [];
  const ctx = {
    canvas: {width: 640, height: 480},
    lineWidth: 0,
    strokeStyle: '',
    fillStyle: '',
    dots: 0,
    save() {},
    restore() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    stroke() {},
    fill() {},
    arc() { this.dots++; },
    strokeRect(...rectangle) { rectangles.push(rectangle); },
  };
  const hand = Array.from({length: 21}, (_, index) => ({
    x: 0.25 + (index % 5) * 0.04,
    y: 0.35 + Math.floor(index / 5) * 0.04,
  }));
  drawHands(ctx, [hand]);

  assert.equal(ctx.dots, 21);
  assert.deepEqual(rectangles, []);
});

test('omits pose landmarks predicted outside the camera frame', () => {
  const pose = Array.from({length: 33}, () => ({x: 0.5, y: 0.5, visibility: 1}));
  pose[11] = {x: 0.4, y: 0.2, visibility: 1};
  pose[12] = {x: 0.6, y: 0.2, visibility: 1};
  pose[27] = {x: -0.1, y: 0.8, visibility: 1};

  const [track] = posesToTracks([pose], [], 0.1);

  assert.equal(track.landmarks[27], null);
});

test('draws partial body poses without using them for aggression detection', () => {
  const pose = Array(33).fill(null);
  pose[0] = {x: 0.5, y: 0.15};
  pose[11] = {x: 0.4, y: 0.25};
  pose[13] = {x: 0.35, y: 0.4};
  const [track] = posesToTracks([pose], [], 0.1);
  track.wrists = [{x: 0.2, y: 0.6}, null];
  track.speed = [10, 0];

  assert.equal(track.motionEligible, false);
  assert.equal(track.landmarks[11], pose[11]);
  assert.equal(classifyPossibleAction([track]), null);
});

test('detects one fast extended arm moving into another person', () => {
  const head = {x: 0.25, y: 0.2};
  const shoulder = {x: 0.35, y: 0.35};
  const elbow = {x: 0.42, y: 0.5};
  const wrist = {x: 0.6, y: 0.5};
  const attacker = {
    motionEligible: true,
    center: {x: 0.25, y: 0.5},
    landmarks: [head],
    wrists: [wrist, null],
    elbows: [elbow, null],
    arms: [[shoulder, elbow, wrist], [null, null, null]],
    speed: [4.5, 0],
    velocity: [{x: 3, y: 0}, {x: 0, y: 0}],
    scale: 0.2,
  };
  const target = {
    center: {x: 0.68, y: 0.5},
    box: {left: 0.55, top: 0.35, right: 0.8, bottom: 0.75},
    scale: 0.2,
  };

  assert.equal(classifyPossibleAction([attacker, target]), 'impacto-posible');
});

test('counts distinct movements within the confirmation window', () => {
  let state = {events: [], active: false, lastEvent: -Infinity};
  state = update(state, true, 1000);
  state = update(state, false, 1100);
  state = update(state, true, 1450);

  assert.deepEqual(state.events, [1000, 1450]);
});

test('does not count a continuous movement as multiple events', () => {
  let state = {events: [], active: false, lastEvent: -Infinity};
  state = update(state, true, 1000);
  state = update(state, true, 1200);
  state = update(state, true, 1500);

  assert.deepEqual(state.events, [1000]);
});

test('expires old movement events', () => {
  let state = {events: [], active: false, lastEvent: -Infinity};
  state = update(state, true, 1000);
  state = update(state, false, 1100);
  state = update(state, true, 2600);

  assert.deepEqual(state.events, [2600]);
});
