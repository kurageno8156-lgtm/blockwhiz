(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VoiceRecordingGate = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function stopTracks(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    for (const track of stream.getTracks()) {
      try { track.stop(); } catch (_) { }
    }
  }

  function createVoiceRecordingController(options) {
    const getUserMedia = options.getUserMedia;
    const createRecorder = options.createRecorder;
    const createBlob = options.createBlob;
    const onState = options.onState || function () { };
    const onBlob = options.onBlob || function () { };
    const onError = options.onError || function () { };
    let active = null;

    function notify(callback) {
      try { callback.apply(null, Array.prototype.slice.call(arguments, 1)); } catch (_) { }
    }

    function isCurrent(session) {
      return active === session && !session.cancelled;
    }

    function dispose(session, stopRecorder) {
      const recorder = session.recorder;
      if (recorder) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        if (stopRecorder && recorder.state && recorder.state !== 'inactive') {
          try { recorder.stop(); } catch (_) { }
        }
      }
      session.chunks.length = 0;
      stopTracks(session.stream);
      session.stream = null;
      session.recorder = null;
    }

    function fail(session, error) {
      const wasCurrent = active === session;
      session.cancelled = true;
      session.phase = 'failed';
      if (wasCurrent) active = null;
      dispose(session, true);
      if (wasCurrent) {
        notify(onState, 'idle');
        notify(onError, error);
      }
    }

    function start() {
      if (active) return active.promise || Promise.resolve(false);

      const session = {
        cancelled: false,
        phase: 'permission',
        stream: null,
        recorder: null,
        chunks: [],
        stopRequested: false,
        promise: null,
      };
      active = session;
      notify(onState, 'permission');

      session.promise = (async function () {
        try {
          const stream = await getUserMedia();
          session.stream = stream;

          // A permission prompt cannot be aborted reliably. A canceled or superseded
          // request must release its late stream before creating a recorder.
          if (!isCurrent(session)) {
            stopTracks(stream);
            session.stream = null;
            return false;
          }

          const recorder = createRecorder(stream);
          session.recorder = recorder;
          session.chunks.length = 0;
          recorder.ondataavailable = function (event) {
            if (!isCurrent(session) || (session.phase !== 'recording' && session.phase !== 'stopping')) return;
            if (event && event.data && event.data.size > 0) session.chunks.push(event.data);
          };
          recorder.onstop = function () {
            if (!isCurrent(session)) {
              session.chunks.length = 0;
              return;
            }
            const chunks = session.chunks.slice();
            session.chunks.length = 0;
            const mimeType = recorder.mimeType || 'audio/webm';
            stopTracks(session.stream);
            session.stream = null;
            recorder.ondataavailable = null;
            recorder.onstop = null;
            session.recorder = null;
            session.phase = 'complete';
            active = null;
            try {
              notify(onBlob, createBlob(chunks, mimeType));
              notify(onState, 'review');
            } catch (error) {
              notify(onState, 'idle');
              notify(onError, error);
            }
          };

          session.phase = 'recording';
          recorder.start();
          if (!isCurrent(session)) {
            dispose(session, true);
            return false;
          }
          notify(onState, 'recording');
          return true;
        } catch (error) {
          fail(session, error);
          return false;
        }
      })();

      return session.promise;
    }

    function stop() {
      const session = active;
      if (!session || session.phase !== 'recording' || session.stopRequested) return false;
      session.stopRequested = true;
      session.phase = 'stopping';
      try {
        session.recorder.stop();
        return true;
      } catch (error) {
        fail(session, error);
        return false;
      }
    }

    function cancel() {
      const session = active;
      if (!session) return false;
      session.cancelled = true;
      session.phase = 'cancelled';
      active = null;
      dispose(session, true);
      notify(onState, 'idle');
      return true;
    }

    return {
      start,
      stop,
      cancel,
      get isActive() { return active !== null; },
      get isPending() { return !!active && active.phase === 'permission'; },
      get isRecording() { return !!active && (active.phase === 'recording' || active.phase === 'stopping'); },
      get recorder() { return active ? active.recorder : null; },
    };
  }

  function requestVoiceModalClose(options) {
    if (options.active) {
      if (!options.confirm('voiceCancelConfirm')) return false;
      options.cancel();
    } else if (options.hasRecording) {
      if (!options.confirm('voiceCloseConfirm')) return false;
      options.discard();
    }
    options.close();
    return true;
  }

  return { createVoiceRecordingController, requestVoiceModalClose };
});
