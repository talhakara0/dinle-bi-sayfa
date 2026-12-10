import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordVoice } from '../src/voice-note.js';

test('collects recorder chunks and releases the microphone on stop', async () => {
  const original = globalThis.MediaRecorder;
  let released = 0;
  class Recorder extends EventTarget {
    mimeType = 'audio/webm';
    state = 'inactive';
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      for (const text of ['mer', 'haba']) {
        this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob([text]) }));
      }
      this.dispatchEvent(new Event('stop'));
    }
  }
  globalThis.MediaRecorder = Recorder;
  try {
    const recording = recordVoice({ getTracks: () => [{ stop: () => { released += 1; } }] });
    recording.stop();
    recording.stop();
    const result = await recording.result;
    assert.equal(released, 1);
    assert.equal(result.type, 'audio/webm');
    assert.equal(await result.text(), 'merhaba');
  } finally {
    globalThis.MediaRecorder = original;
  }
});
