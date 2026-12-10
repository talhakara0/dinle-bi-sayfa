import { SAMPLE_RATE } from './narration-index.js';

// PCM packets can be queued while the rest of the passage is still decoding.
export class NarrationAudio extends EventTarget {
  #context;
  #gain;
  #segments = [];
  #nodes = new Set();
  #buffered = 0;
  #position = 0;
  #anchor;
  #paused = true;
  #complete = false;
  #timer;
  #rate = 1;
  #volume = 1;
  #generation = 0;
  #native = new Audio();
  #nativeUrl;
  #blob;
  #ready = Promise.withResolvers();

  constructor() {
    super();
    this.#native.addEventListener('timeupdate', () => this.dispatchEvent(new Event('timeupdate')));
    this.#native.addEventListener('error', () => {
      if (this.#nativeUrl) this.dispatchEvent(new Event('error'));
    });
    this.#native.addEventListener('ended', () => {
      if (!this.#nativeUrl) return;
      this.pause();
      this.dispatchEvent(new Event('ended'));
    });
  }

  activate() {
    const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!this.#context) {
      this.#context = new AudioContext();
      this.#gain = this.#context.createGain();
      this.#gain.gain.value = this.#volume;
      this.#gain.connect(this.#context.destination);
    }
    return this.#context.resume();
  }

  get paused() { return this.#paused; }

  get currentTime() {
    if (this.#nativeUrl) return this.#native.currentTime;
    if (this.#anchor === undefined) return this.#position;
    return Math.max(this.#position, Math.min(this.#buffered,
      this.#position + (this.#context.currentTime - this.#anchor) * this.#rate));
  }

  set currentTime(seconds) {
    if (!Number.isFinite(seconds)) return;
    if (this.#nativeUrl) {
      this.#native.currentTime = seconds;
      return;
    }
    this.#unschedule();
    this.#position = Math.max(0, this.#complete ? Math.min(seconds, this.#buffered) : seconds);
    this.#schedule();
    this.dispatchEvent(new Event('timeupdate'));
  }

  set volume(value) {
    this.#volume = value;
    this.#native.volume = value;
    if (this.#gain) this.#gain.gain.value = value;
  }

  set playbackRate(value) {
    if (!value || value === this.#rate) return;
    this.#position = this.currentTime;
    this.#unschedule();
    this.#rate = value;
    if (this.#nativeUrl) {
      this.#native.playbackRate = value;
      return;
    }
    if (!this.#paused && value !== 1) {
      const generation = this.#generation;
      void this.#ready.promise.then(() => {
        if (generation === this.#generation && !this.#paused && this.#rate !== 1) {
          void this.#playNative().catch(() => this.dispatchEvent(new Event('error')));
        }
      });
      return;
    }
    this.#schedule();
  }

  append(bytes) {
    const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const length = bytes.byteLength / 2;
    const buffer = this.#context.createBuffer(1, length, SAMPLE_RATE);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) samples[i] = source.getInt16(i * 2, true) / 32768;
    const start = this.#buffered;
    const segment = { buffer, start, end: start + buffer.duration };
    const position = this.currentTime;
    this.#segments.push(segment);
    this.#buffered = segment.end;

    if (this.#anchor === undefined || (position >= start && this.#context.currentTime >= this.#anchor)) {
      this.#unschedule();
      this.#position = position;
      this.#schedule();
    } else {
      this.#queue(segment);
    }
  }

  finish(blob) {
    this.#blob = blob;
    this.#complete = true;
    this.#ready.resolve();
    this.#tick();
  }

  async play() {
    const generation = this.#generation;
    await this.activate();
    if (generation !== this.#generation || !this.#paused) return;
    this.#paused = false;
    if (this.#rate !== 1 || this.#nativeUrl) {
      await this.#ready.promise;
      if (generation !== this.#generation || this.#paused) return;
      if (this.#rate !== 1 || this.#nativeUrl) return this.#playNative();
    }
    this.#schedule();
    this.#timer = setInterval(() => this.#tick(), 80);
    this.dispatchEvent(new Event('playing'));
  }

  pause() {
    const wasPlaying = !this.#paused;
    this.#position = this.currentTime;
    this.#paused = true;
    this.#native.pause();
    this.#unschedule();
    clearInterval(this.#timer);
    if (wasPlaying) this.dispatchEvent(new Event('pause'));
  }

  reset() {
    this.pause();
    this.#generation += 1;
    this.#ready.resolve();
    this.#ready = Promise.withResolvers();
    if (this.#nativeUrl) {
      this.#native.removeAttribute('src');
      this.#native.load();
      URL.revokeObjectURL(this.#nativeUrl);
    }
    this.#nativeUrl = this.#blob = undefined;
    this.#segments = [];
    this.#position = this.#buffered = 0;
    this.#complete = false;
  }

  #tick() {
    this.dispatchEvent(new Event('timeupdate'));
    if (this.#nativeUrl) return;
    if (!this.#paused && this.#complete && this.currentTime >= this.#buffered) {
      this.pause();
      this.dispatchEvent(new Event('ended'));
    }
  }

  #unschedule() {
    for (const node of this.#nodes) node.stop();
    this.#nodes.clear();
    this.#anchor = undefined;
  }

  #schedule() {
    if (this.#anchor !== undefined || this.#paused || this.#rate !== 1 || this.#nativeUrl || this.#position >= this.#buffered) return;
    this.#anchor = this.#context.currentTime + .015;
    for (const segment of this.#segments) this.#queue(segment);
  }

  #queue(segment) {
    if (segment.end <= this.#position) return;
    const node = this.#context.createBufferSource();
    node.buffer = segment.buffer;
    node.playbackRate.value = this.#rate;
    node.connect(this.#gain);
    node.addEventListener('ended', () => {
      this.#nodes.delete(node);
      node.disconnect();
    }, { once: true });
    this.#nodes.add(node);
    const start = Math.max(segment.start, this.#position);
    node.start(this.#anchor + (start - this.#position) / this.#rate, start - segment.start);
  }

  async #playNative() {
    if (!this.#nativeUrl && this.#blob) {
      const position = this.currentTime;
      this.#unschedule();
      clearInterval(this.#timer);
      this.#nativeUrl = URL.createObjectURL(this.#blob);
      this.#native.src = this.#nativeUrl;
      this.#native.currentTime = position;
    }
    this.#native.playbackRate = this.#rate;
    await this.#native.play();
    this.dispatchEvent(new Event('playing'));
  }
}
