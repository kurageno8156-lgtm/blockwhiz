const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const gateContext = { module: { exports: {} } };
gateContext.globalThis = gateContext;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/voiceRecordingGate.js'), 'utf8'), gateContext);
const { createVoiceRecordingController, requestVoiceModalClose } = gateContext.module.exports;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeStream() {
  const tracks = [0, 1].map(() => ({ stopCount: 0, stop() { this.stopCount++; } }));
  return { track: tracks[0], tracks, stream: { getTracks: () => tracks } };
}

class MockMediaRecorder {
  constructor({ failStart = false } = {}) {
    this.state = 'inactive';
    this.mimeType = 'audio/webm';
    this.failStart = failStart;
    this.startCount = 0;
    this.stopCount = 0;
    this.ondataavailable = null;
    this.onstop = null;
  }
  start() {
    this.startCount++;
    if (this.failStart) throw new Error('mock recorder start failure');
    this.state = 'recording';
  }
  emitData(data = new Blob(['mock audio'], { type: 'audio/webm' })) {
    if (this.ondataavailable) this.ondataavailable({ data });
  }
  stop() {
    if (this.state === 'inactive') throw new Error('recorder is inactive');
    this.stopCount++;
    this.state = 'inactive';
    if (this.ondataavailable) this.ondataavailable({ data: new Blob(['final chunk'], { type: 'audio/webm' }) });
    if (this.onstop) this.onstop();
  }
}

function createGate({ getUserMedia, recorderOptions, onBlob, onError, onState } = {}) {
  const recorders = [];
  const gate = createVoiceRecordingController({
    getUserMedia: getUserMedia || (() => Promise.resolve(makeStream().stream)),
    createRecorder: () => {
      const recorder = new MockMediaRecorder(recorderOptions);
      recorders.push(recorder);
      return recorder;
    },
    createBlob: (chunks, type) => new Blob(chunks, { type }),
    onBlob,
    onError,
    onState,
  });
  return { gate, recorders };
}

test('cancel during permission wait stops a late stream and never constructs a recorder', async () => {
  const permission = deferred();
  const late = makeStream();
  let recorderCreates = 0;
  let blobs = 0;
  const gate = createVoiceRecordingController({
    getUserMedia: () => permission.promise,
    createRecorder: () => { recorderCreates++; return new MockMediaRecorder(); },
    createBlob: chunks => new Blob(chunks),
    onBlob: () => { blobs++; },
  });

  const starting = gate.start();
  assert.equal(gate.isPending, true);
  assert.equal(gate.cancel(), true);
  permission.resolve(late.stream);

  assert.equal(await starting, false);
  assert.deepEqual(late.tracks.map(track => track.stopCount), [1, 1]);
  assert.equal(recorderCreates, 0);
  assert.equal(blobs, 0);
  assert.equal(gate.isActive, false);
});

test('closing the modal during permission wait cancels and releases the later stream', async () => {
  const permission = deferred();
  const late = makeStream();
  const { gate, recorders } = createGate({ getUserMedia: () => permission.promise });
  const starting = gate.start();
  let closed = false;
  const closeResult = requestVoiceModalClose({
    active: gate.isActive,
    hasRecording: false,
    confirm: key => key === 'voiceCancelConfirm',
    cancel: () => gate.cancel(),
    discard: () => assert.fail('no completed recording to discard'),
    close: () => { closed = true; },
  });
  permission.resolve(late.stream);

  assert.equal(closeResult, true);
  assert.equal(closed, true);
  assert.equal(await starting, false);
  assert.deepEqual(late.tracks.map(track => track.stopCount), [1, 1]);
  assert.equal(recorders.length, 0);
});

test('dataavailable delivered after cancellation is ignored', async () => {
  const trackStream = makeStream();
  let blobs = 0;
  const { gate, recorders } = createGate({
    getUserMedia: () => Promise.resolve(trackStream.stream),
    onBlob: () => { blobs++; },
  });
  assert.equal(await gate.start(), true);
  const recorder = recorders[0];
  const lateData = recorder.ondataavailable;
  const lateStop = recorder.onstop;

  gate.cancel();
  lateData({ data: new Blob(['late cancelled bytes']) });
  lateStop();

  assert.equal(recorder.ondataavailable, null);
  assert.equal(recorder.onstop, null);
  assert.deepEqual(trackStream.tracks.map(track => track.stopCount), [1, 1]);
  assert.equal(blobs, 0);
});

test('repeated start clicks share one permission request and one recorder', async () => {
  const permission = deferred();
  const stream = makeStream();
  let requests = 0;
  const { gate, recorders } = createGate({ getUserMedia: () => { requests++; return permission.promise; } });
  const first = gate.start();
  const second = gate.start();

  assert.equal(first, second);
  assert.equal(requests, 1);
  permission.resolve(stream.stream);
  assert.equal(await first, true);
  assert.equal(recorders.length, 1);
  assert.equal(recorders[0].startCount, 1);
  gate.cancel();
});

test('permission denial clears state and allows a successful retry', async () => {
  const stream = makeStream();
  let requests = 0;
  const errors = [];
  const { gate, recorders } = createGate({
    getUserMedia: () => {
      requests++;
      return requests === 1
        ? Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))
        : Promise.resolve(stream.stream);
    },
    onError: error => errors.push(error),
  });

  assert.equal(await gate.start(), false);
  assert.equal(gate.isActive, false);
  assert.equal(errors[0].name, 'NotAllowedError');
  assert.equal(await gate.start(), true);
  assert.equal(requests, 2);
  assert.equal(recorders[0].startCount, 1);
  gate.cancel();
});

test('MediaRecorder.start failure releases stream and recorder state', async () => {
  const stream = makeStream();
  const errors = [];
  const { gate, recorders } = createGate({
    getUserMedia: () => Promise.resolve(stream.stream),
    recorderOptions: { failStart: true },
    onError: error => errors.push(error),
  });

  assert.equal(await gate.start(), false);
  assert.equal(gate.isActive, false);
  assert.equal(gate.recorder, null);
  assert.deepEqual(stream.tracks.map(track => track.stopCount), [1, 1]);
  assert.equal(recorders[0].ondataavailable, null);
  assert.equal(recorders[0].onstop, null);
  assert.match(errors[0].message, /mock recorder start failure/);
});

test('cancel during recording stops recorder and releases every track without producing a blob', async () => {
  const stream = makeStream();
  let blobs = 0;
  const { gate, recorders } = createGate({
    getUserMedia: () => Promise.resolve(stream.stream),
    onBlob: () => { blobs++; },
  });
  assert.equal(await gate.start(), true);
  recorders[0].emitData();

  assert.equal(gate.cancel(), true);
  assert.equal(recorders[0].stopCount, 1);
  assert.deepEqual(stream.tracks.map(track => track.stopCount), [1, 1]);
  assert.equal(blobs, 0);
});

test('canceled recording cannot be attached or sent', async () => {
  const permission = deferred();
  const stream = makeStream();
  let recordedBlob = null;
  const attachments = [];
  let sends = 0;
  const { gate } = createGate({
    getUserMedia: () => permission.promise,
    onBlob: blob => { recordedBlob = blob; },
  });
  const starting = gate.start();
  gate.cancel();
  permission.resolve(stream.stream);
  await starting;

  if (recordedBlob) attachments.push(recordedBlob);
  if (recordedBlob) sends++;
  assert.equal(recordedBlob, null);
  assert.deepEqual(attachments, []);
  assert.equal(sends, 0);
  assert.deepEqual(stream.tracks.map(track => track.stopCount), [1, 1]);
});

test('normal stop still creates a review blob and releases the stream', async () => {
  const stream = makeStream();
  const blobs = [];
  const states = [];
  const { gate, recorders } = createGate({
    getUserMedia: () => Promise.resolve(stream.stream),
    onBlob: blob => blobs.push(blob),
    onState: state => states.push(state),
  });
  assert.equal(await gate.start(), true);
  recorders[0].emitData(new Blob(['first chunk']));
  assert.equal(gate.stop(), true);

  assert.equal(blobs.length, 1);
  assert.ok(blobs[0].size > 0);
  assert.deepEqual(stream.tracks.map(track => track.stopCount), [1, 1]);
  assert.equal(gate.isActive, false);
  assert.equal(states.at(-1), 'review');
});
