import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('../static/tracker.js', import.meta.url), 'utf8');
const tracker = await import(
  `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
);

const head = {x: 0.5, y: 0.2};
const leftShoulder = {x: 0.4, y: 0.4};
const rightShoulder = {x: 0.6, y: 0.4};
const emptyArm = [null, null, null];
const makeTrack = ({wrists, elbows, arms, speed, velocity, box, motionEligible = true}) => ({
  motionEligible,
  landmarks: [head],
  wrists,
  elbows,
  arms,
  speed,
  velocity,
  center: {x: 0.5, y: 0.45},
  scale: 0.2,
  box: box || {left: 0.3, top: 0.1, right: 0.7, bottom: 0.9},
});

const strike = makeTrack({
  wrists: [{x: 0.65, y: 0.5}, null],
  elbows: [{x: 0.45, y: 0.5}, null],
  arms: [[leftShoulder, {x: 0.45, y: 0.5}, {x: 0.65, y: 0.5}], emptyArm],
  speed: [4.5, 0],
});
assert.equal(tracker.classifyPossibleAction([strike]), 'golpe-posible');
assert.equal(tracker.classifyPossibleAction([{...strike, speed: [3.8, 0]}]), null);

const target = makeTrack({
  motionEligible: false,
  wrists: [null, null],
  elbows: [null, null],
  arms: [emptyArm, emptyArm],
  speed: [0, 0],
  box: {left: 0.64, top: 0.4, right: 0.85, bottom: 0.8},
});
assert.equal(tracker.classifyPossibleAction([strike, target]), 'impacto-posible');

const guard = makeTrack({
  wrists: [{x: 0.47, y: 0.22}, {x: 0.53, y: 0.22}],
  elbows: [{x: 0.35, y: 0.34}, {x: 0.65, y: 0.34}],
  arms: [
    [leftShoulder, {x: 0.35, y: 0.34}, {x: 0.47, y: 0.22}],
    [rightShoulder, {x: 0.65, y: 0.34}, {x: 0.53, y: 0.22}],
  ],
  speed: [0, 0],
});
assert.equal(tracker.classifyPossibleAction([guard]), 'defensa');

const block = makeTrack({
  wrists: [{x: 0.5, y: 0.22}, null],
  elbows: [{x: 0.45, y: 0.34}, null],
  arms: [[leftShoulder, {x: 0.45, y: 0.34}, {x: 0.5, y: 0.22}], emptyArm],
  speed: [3.5, 0],
});
assert.equal(tracker.classifyPossibleAction([block]), 'bloqueo');
assert.equal(tracker.classifyPossibleAction([{...block, speed: [2.8, 0]}]), null);

const normal = makeTrack({
  wrists: [{x: 0.5, y: 0.7}, null],
  elbows: [{x: 0.48, y: 0.55}, null],
  arms: [[leftShoulder, {x: 0.48, y: 0.55}, {x: 0.5, y: 0.7}], emptyArm],
  speed: [0, 0],
});
assert.equal(tracker.classifyPossibleAction([normal]), null);

const heldWeapon = {label: 'Katana', box: {left: 100, top: 100, right: 200, bottom: 200}};
const distantWeapon = {label: 'Cuchillo', box: {left: 400, top: 100, right: 500, bottom: 200}};
const hands = [[{x: 0.23, y: 0.42}], [{x: 0.8, y: 0.8}]];
assert.deepEqual(
  tracker.weaponsHeldInHand([heldWeapon, distantWeapon], hands, 640, 360),
  [heldWeapon],
);

assert.equal(tracker.containsSelfHarmPhrase('me estoy haciendo daño'), true);
assert.equal(tracker.containsSelfHarmPhrase('no me estoy haciendo daño'), false);

const partialPose = Array(33).fill(null);
partialPose[0] = {x: 0.5, y: 0.3};
partialPose[11] = {x: 0.35, y: 0.45};
partialPose[12] = {x: 0.65, y: 0.45};
const torsoPath = [];
let headEllipseCount = 0;
const drawingContext = {
  canvas: {width: 640, height: 480},
  save() {},
  restore() {},
  beginPath() {},
  moveTo(x, y) { torsoPath.push([x, y]); },
  lineTo(x, y) { torsoPath.push([x, y]); },
  closePath() {},
  fill() {},
  stroke() {},
  setLineDash() {},
  ellipse() { headEllipseCount++; },
  arc() {},
};
tracker.drawPose(drawingContext, [{landmarks: partialPose}]);
assert.ok(torsoPath.some(([, y]) => y > 216), 'partial poses should show an estimated torso below the shoulders');
assert.equal(headEllipseCount, 1, 'a visible head above the shoulders should be outlined');

const croppedHeadPose = Array(33).fill(null);
croppedHeadPose[0] = {x: 0.5, y: 0.44};
croppedHeadPose[11] = {x: 0.35, y: 0.45};
croppedHeadPose[12] = {x: 0.65, y: 0.45};
tracker.drawPose(drawingContext, [{landmarks: croppedHeadPose}]);
assert.equal(headEllipseCount, 1, 'a cropped or implausible head landmark should not be drawn on the torso');

console.log('Tracker motion, hand association, and self-harm phrase checks passed.');
