import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { searchSong, resolveAudioStream } from './youtube.js';

const SAMPLE_RATE = 44100;
const CHANNELS = 2;
const BYTES_PER_SAMPLE = 2;
const BYTES_PER_FRAME = CHANNELS * BYTES_PER_SAMPLE;
const BYTES_PER_SECOND = SAMPLE_RATE * BYTES_PER_FRAME;
const PUMP_INTERVAL_MS = 50;
const HIGH_WATER_BYTES = BYTES_PER_SECOND * 2;
const LOW_WATER_BYTES = BYTES_PER_SECOND;
const MAX_CREDIT_BYTES = Math.round(BYTES_PER_SECOND * 0.3);
const INITIAL_CREDIT_BYTES = Math.round(BYTES_PER_SECOND * 0.15);

function clampVolume(value) {
  return Math.min(100, Math.max(0, Math.round(value)));
}

function lastLine(text = '') {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  return lines.at(-1) ?? '';
}

function applyGain(buffer, gain) {
  if (gain === 1 || buffer.length === 0) {
    return buffer;
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.length);
  for (let offset = 0; offset + 1 < buffer.length; offset += 2) {
    const scaled = view.getInt16(offset, true) * gain;
    view.setInt16(
      offset,
      scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : Math.round(scaled),
      true,
    );
  }

  return buffer;
}

export class Player extends EventEmitter {
  constructor() {
    super();

    this.state = {
      status: 'idle',
      query: '',
      track: null,
      error: null,
      position: 0,
      duration: 0,
      musicVolume: 70,
      ambientVolume: 45,
    };

    this.runId = 0;
    this.abortController = null;
    this.children = [];
    this.clock = null;
    this.pacer = null;
    this.audioQueue = [];
    this.bufferedBytes = 0;
    this.carry = null;
    this.pipeline = null;
  }

  getState() {
    return this.state;
  }

  updateState(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('update', this.state);
  }

  async start(query) {
    this.teardown();

    const runId = ++this.runId;
    const abortController = new AbortController();
    this.abortController = abortController;

    this.updateState({
      status: 'searching',
      query,
      track: null,
      error: null,
      position: 0,
      duration: 0,
    });

    try {
      const track = await searchSong(query, { signal: abortController.signal });
      if (runId !== this.runId) {
        return;
      }

      this.updateState({
        status: 'loading',
        track,
        duration: track.duration ?? 0,
      });

      const streamUrl = await resolveAudioStream(track.url, {
        signal: abortController.signal,
      });
      if (runId !== this.runId) {
        return;
      }

      this.startPipeline(streamUrl, runId);
    } catch (error) {
      if (runId !== this.runId) {
        return;
      }

      this.fail(error instanceof Error ? error : new Error('Unknown playback error'));
    }
  }

  stop() {
    const wasActive = ['searching', 'loading', 'playing', 'paused'].includes(
      this.state.status,
    );

    this.runId += 1;
    this.teardown();

    if (wasActive) {
      this.updateState({ status: 'stopped' });
    }
  }

  pause() {
    if (this.state.status !== 'playing') {
      return;
    }

    this.stopPacer();
    this.stopClock();

    for (const child of this.children) {
      try {
        child.kill('SIGSTOP');
      } catch {
        // Process already exited.
      }
    }

    this.updateState({ status: 'paused' });
  }

  resume() {
    if (this.state.status !== 'paused') {
      return;
    }

    for (const child of this.children) {
      try {
        child.kill('SIGCONT');
      } catch {
        // Process already exited.
      }
    }

    if (this.pacer) {
      this.pacer.lastTick = Date.now();
    }

    this.updateState({ status: 'playing' });
    this.startPacer();
    this.startClock();
  }

  setMusicVolume(value) {
    this.updateState({ musicVolume: clampVolume(value) });
  }

  setAmbientVolume(value) {
    this.updateState({ ambientVolume: clampVolume(value) });
  }

  teardown() {
    this.abortController?.abort();
    this.abortController = null;
    this.stopClock();
    this.stopPacer();
    this.killChildren();
    this.pipeline = null;
    this.audioQueue = [];
    this.bufferedBytes = 0;
    this.carry = null;
  }

  killChildren() {
    for (const child of this.children) {
      try {
        child.stdin?.destroy();
      } catch {
        // Ignore stream cleanup errors.
      }
      try {
        child.stdout?.destroy();
      } catch {
        // Ignore stream cleanup errors.
      }
      try {
        child.kill('SIGCONT');
      } catch {
        // Process already exited.
      }
      try {
        child.kill('SIGKILL');
      } catch {
        // Process already exited.
      }
    }

    this.children = [];
  }

  startClock() {
    this.stopClock();

    this.clock = setInterval(() => {
      if (this.state.status !== 'playing') {
        return;
      }

      const next = this.state.position + 1;
      const duration = this.state.duration;
      const capped = duration > 0 ? Math.min(next, duration) : next;

      this.updateState({ position: capped });

      if (duration > 0 && capped >= duration) {
        this.stopClock();
      }
    }, 1000);
  }

  stopClock() {
    if (this.clock) {
      clearInterval(this.clock);
      this.clock = null;
    }
  }

  startPacer() {
    this.stopPacer();

    if (!this.pacer) {
      this.pacer = {
        timer: null,
        credit: INITIAL_CREDIT_BYTES,
        lastTick: Date.now(),
      };
    } else {
      this.pacer.lastTick = Date.now();
    }

    this.pacer.timer = setInterval(() => this.pumpAudio(), PUMP_INTERVAL_MS);
  }

  stopPacer() {
    if (this.pacer?.timer) {
      clearInterval(this.pacer.timer);
      this.pacer.timer = null;
    }
  }

  pumpAudio() {
    const pipeline = this.pipeline;
    const pacer = this.pacer;

    if (!pipeline || !pacer || this.state.status !== 'playing') {
      return;
    }

    const now = Date.now();
    const elapsed = Math.max(0, now - pacer.lastTick);
    pacer.lastTick = now;
    pacer.credit = Math.min(
      MAX_CREDIT_BYTES,
      pacer.credit + (elapsed * BYTES_PER_SECOND) / 1000,
    );

    if (pipeline.ffplay.stdin.destroyed) {
      return;
    }

    if (!pipeline.waitingDrain && pacer.credit >= BYTES_PER_FRAME && this.bufferedBytes > 0) {
      const requested =
        Math.floor(Math.min(pacer.credit, this.bufferedBytes) / BYTES_PER_FRAME) *
        BYTES_PER_FRAME;

      if (requested > 0) {
        const chunk = this.dequeueAudio(requested);
        if (chunk) {
          applyGain(chunk, this.state.musicVolume / 100);
          const canContinue = pipeline.ffplay.stdin.write(chunk);
          pacer.credit -= chunk.length;

          if (!canContinue) {
            pipeline.waitingDrain = true;
            pipeline.ffplay.stdin.once('drain', () => {
              pipeline.waitingDrain = false;
              if (this.pacer) {
                this.pacer.lastTick = Date.now();
              }
            });
          }
        }
      }
    }

    if (this.bufferedBytes <= LOW_WATER_BYTES && pipeline.sourcePaused) {
      pipeline.sourcePaused = false;
      pipeline.ffmpeg.stdout.resume();
    }

    if (
      pipeline.sourceEnded &&
      this.bufferedBytes === 0 &&
      !pipeline.waitingDrain &&
      !pipeline.inputEnded
    ) {
      pipeline.inputEnded = true;
      try {
        pipeline.ffplay.stdin.end();
      } catch {
        // Ignore.
      }
    }
  }

  enqueueAudio(chunk) {
    let buffer = chunk;

    if (this.carry) {
      buffer = Buffer.concat([this.carry, chunk]);
      this.carry = null;
    }

    const usableLength = buffer.length - (buffer.length % BYTES_PER_FRAME);
    if (usableLength <= 0) {
      this.carry = Buffer.from(buffer);
      return;
    }

    if (usableLength < buffer.length) {
      this.carry = Buffer.from(buffer.subarray(usableLength));
      buffer = buffer.subarray(0, usableLength);
    }

    this.audioQueue.push({ buffer, offset: 0 });
    this.bufferedBytes += buffer.length;
  }

  dequeueAudio(maxBytes) {
    const pieces = [];
    let remaining = maxBytes;

    while (remaining > 0 && this.audioQueue.length > 0) {
      const head = this.audioQueue[0];
      const available = head.buffer.length - head.offset;
      const take = Math.min(available, remaining);
      pieces.push(head.buffer.subarray(head.offset, head.offset + take));
      head.offset += take;
      remaining -= take;
      this.bufferedBytes -= take;

      if (head.offset >= head.buffer.length) {
        this.audioQueue.shift();
      }
    }

    if (pieces.length === 0) {
      return null;
    }

    return pieces.length === 1 ? pieces[0] : Buffer.concat(pieces);
  }

  fail(error) {
    this.runId += 1;
    this.abortController?.abort();
    this.abortController = null;
    this.stopClock();
    this.stopPacer();
    this.killChildren();
    this.pipeline = null;
    this.audioQueue = [];
    this.bufferedBytes = 0;
    this.carry = null;
    this.updateState({ status: 'error', error: error.message });
  }

  startPipeline(streamUrl, runId) {
    let ffmpeg;
    let ffplay;

    try {
      ffmpeg = spawn(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-i',
          streamUrl,
          '-vn',
          '-sn',
          '-dn',
          '-f',
          's16le',
          '-acodec',
          'pcm_s16le',
          '-ar',
          String(SAMPLE_RATE),
          '-ac',
          String(CHANNELS),
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (error) {
      this.fail(error);
      return;
    }

    try {
      ffplay = spawn(
        'ffplay',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nodisp',
          '-autoexit',
          '-probesize',
          '32',
          '-analyzeduration',
          '0',
          '-fflags',
          'nobuffer',
          '-f',
          's16le',
          '-ar',
          String(SAMPLE_RATE),
          '-ch_layout',
          'stereo',
          '-i',
          'pipe:0',
        ],
        { stdio: ['pipe', 'ignore', 'pipe'] },
      );
    } catch (error) {
      try {
        ffmpeg.kill('SIGKILL');
      } catch {
        // Ignore.
      }
      this.fail(error);
      return;
    }

    const pipeline = {
      ffmpeg,
      ffplay,
      started: false,
      ffmpegClosed: false,
      ffplayClosed: false,
      sourceEnded: false,
      sourcePaused: false,
      waitingDrain: false,
      inputEnded: false,
      ffmpegStderr: '',
      ffplayStderr: '',
    };

    this.children = [ffmpeg, ffplay];
    this.pipeline = pipeline;
    this.pacer = {
      timer: null,
      credit: INITIAL_CREDIT_BYTES,
      lastTick: Date.now(),
    };

    ffmpeg.stderr.setEncoding('utf8');
    ffmpeg.stderr.on('data', chunk => {
      pipeline.ffmpegStderr = `${pipeline.ffmpegStderr}${chunk}`.slice(-2000);
    });

    ffplay.stderr.setEncoding('utf8');
    ffplay.stderr.on('data', chunk => {
      pipeline.ffplayStderr = `${pipeline.ffplayStderr}${chunk}`.slice(-2000);
    });

    ffplay.stdin.on('error', error => {
      if (runId !== this.runId || pipeline.inputEnded) {
        return;
      }

      if (error.code !== 'EPIPE') {
        this.fail(new Error(`Audio output error: ${error.message}`));
      }
    });

    ffmpeg.on('error', error => {
      if (runId !== this.runId) {
        return;
      }

      const message =
        error.code === 'ENOENT'
          ? 'ffmpeg was not found on PATH. Install FFmpeg to play audio.'
          : `ffmpeg failed: ${error.message}`;
      this.fail(new Error(message));
    });

    ffplay.on('error', error => {
      if (runId !== this.runId) {
        return;
      }

      const message =
        error.code === 'ENOENT'
          ? 'ffplay was not found on PATH. Install FFmpeg to play audio.'
          : `ffplay failed: ${error.message}`;
      this.fail(new Error(message));
    });

    ffmpeg.stdout.on('data', chunk => {
      if (runId !== this.runId) {
        return;
      }

      if (!pipeline.started) {
        pipeline.started = true;
        this.updateState({ status: 'playing' });
        this.startClock();
        this.startPacer();
      }

      this.enqueueAudio(chunk);

      if (this.bufferedBytes >= HIGH_WATER_BYTES && !pipeline.sourcePaused) {
        pipeline.sourcePaused = true;
        ffmpeg.stdout.pause();
      }
    });

    ffmpeg.on('close', code => {
      if (runId !== this.runId || pipeline.ffmpegClosed) {
        return;
      }

      pipeline.ffmpegClosed = true;
      pipeline.sourceEnded = true;

      if (code !== 0) {
        const reason =
          lastLine(pipeline.ffmpegStderr) || `ffmpeg exited with code ${code}`;
        this.fail(new Error(`Audio stream failed: ${reason}`));
        return;
      }

      this.pumpAudio();
    });

    ffplay.on('close', (code, signal) => {
      if (runId !== this.runId || pipeline.ffplayClosed) {
        return;
      }

      pipeline.ffplayClosed = true;

      if (!pipeline.ffmpegClosed) {
        const reason =
          lastLine(pipeline.ffplayStderr) ||
          `ffplay exited with ${signal ?? `code ${code}`}`;
        this.fail(new Error(`Audio output failed: ${reason}`));
        return;
      }

      if (!pipeline.started) {
        const reason =
          lastLine(pipeline.ffplayStderr) || 'Audio output failed to start.';
        this.fail(new Error(reason));
        return;
      }

      this.stopClock();
      this.stopPacer();
      this.killChildren();
      this.pipeline = null;
      this.audioQueue = [];
      this.bufferedBytes = 0;
      this.carry = null;
      this.pacer = null;
      this.updateState({
        status: 'ended',
        position: this.state.duration || this.state.position,
      });
    });
  }
}
