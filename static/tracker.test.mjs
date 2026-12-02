import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('./tracker.js', import.meta.url), 'utf8');
const tracker = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
);
const {posesToTracks, possibleIncident, drawPose, updateIncidentEvents} = tracker;

const WINDOW_MS = 1500;
const REARM_MS = 300;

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

test('keeps visible full-body landmarks and draws the whole skeleton in blue', () => {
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
    strokeColors: [],
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    lineTo() { this.segments++; },
    ellipse() { this.ellipses++; },
    stroke() { this.strokeColors.push(this.strokeStyle); },
    arc() { this.dots++; },
    fill() {},
  };
  ctx.ellipses = 0;

  drawPose(ctx, [track]);

  assert.equal(track.landmarks.length, 33);
  assert.equal(ctx.segments, 27);
  assert.equal(ctx.dots, 22);
  assert.equal(ctx.ellipses, 1);
  assert.deepEqual(ctx.strokeColors, ['#38bdf8', '#38bdf8', '#38bdf8']);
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
  assert.equal(possibleIncident([track]), false);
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
