import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mixPcm } from './audio.js';
import { resolveAmbientFile } from './ambient.js';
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
const MAX_CONNECT_ATTEMPTS = 6;
const MAX_TOTAL_RECONNECTS = 12;
const RECONNECT_BASE_DELAY_MS = 250;
const EARLY_EOF_TOLERANCE_SECONDS = 5;
const AUTO_ADVANCE_DELAY_MS = 600;

function wait(ms, signal) {
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve();
      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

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

function createPcmStream() {
  return {
    queue: [],
    bufferedBytes: 0,
    carry: null,
    ended: false,
    paused: false,
  };
}

function enqueuePcm(stream, chunk) {
  let buffer = chunk;

  if (stream.carry) {
    buffer = Buffer.concat([stream.carry, chunk]);
    stream.carry = null;
  }

  const usableLength = buffer.length - (buffer.length % BYTES_PER_FRAME);
  if (usableLength <= 0) {
    stream.carry = Buffer.from(buffer);
    return 0;
  }

  if (usableLength < buffer.length) {
    stream.carry = Buffer.from(buffer.subarray(usableLength));
    buffer = buffer.subarray(0, usableLength);
  }

  stream.queue.push({ buffer, offset: 0 });
  stream.bufferedBytes += buffer.length;
  return usableLength;
}

function dequeuePcm(stream, maxBytes) {
  const pieces = [];
  let remaining = maxBytes;

  while (remaining > 0 && stream.queue.length > 0) {
    const head = stream.queue[0];
    const available = head.buffer.length - head.offset;
    const take = Math.min(available, remaining);
    pieces.push(head.buffer.subarray(head.offset, head.offset + take));
    head.offset += take;
    remaining -= take;
    stream.bufferedBytes -= take;

    if (head.offset >= head.buffer.length) {
      stream.queue.shift();
    }
  }

  if (pieces.length === 0) {
    return null;
  }

  return pieces.length === 1 ? pieces[0] : Buffer.concat(pieces);
}

function pcmOutputArgs() {
  return [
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
  ];
}

function ffplayArgs() {
  return [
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
  ];
}

export class Player extends EventEmitter {
  constructor() {
    super();

    this.state = {
      status: 'idle',
      query: '',
      track: null,
      queue: [],
      ambient: null,
      ambientActive: false,
      ambientError: null,
      reconnecting: false,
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
    this.pipeline = null;
    this.entrySeq = 0;
    this.current = null;
    this.queue = [];
    this.ambientName = null;
    this.ambientInfo = null;
    this.ambientError = null;
    this.advanceTimer = null;
  }

  getState() {
    return this.state;
  }

  updateState(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('update', this.state);
  }

  async start(query, ambientName = null) {
    this.cancelAdvance();
    this.queue = [];
    this.current = { id: ++this.entrySeq, query };
    this.ambientName = ambientName ?? null;

    let ambientInfo = null;
    let ambientError = null;

    if (ambientName) {
      const resolution = resolveAmbientFile(ambientName);
      ambientInfo = resolution.info;
      ambientError = resolution.error;
    }

    this.ambientInfo = ambientInfo;
    this.ambientError = ambientError;

    this.updateState({ queue: [] });
    return this.playCurrent();
  }

  replay() {
    if (!this.current) {
      return undefined;
    }

    return this.playCurrent();
  }

  enqueue(query) {
    const trimmed = typeof query === 'string' ? query.trim() : '';
    if (!trimmed) {
      return null;
    }

    const entry = { id: ++this.entrySeq, query: trimmed };
    this.queue = [...this.queue, entry];
    this.updateState({ queue: this.queue });
    return entry;
  }

  moveQueue(index, delta) {
    const from = index;
    const to = from + delta;

    if (
      !Number.isInteger(from) ||
      from < 0 ||
      from >= this.queue.length ||
      to < 0 ||
      to >= this.queue.length
    ) {
      return false;
    }

    const next = [...this.queue];
    [next[from], next[to]] = [next[to], next[from]];
    this.queue = next;
    this.updateState({ queue: next });
    return true;
  }

  async playCurrent() {
    const entry = this.current;
    const query = entry?.query ?? '';

    this.cancelAdvance();
    this.teardown();

    const runId = ++this.runId;
    const ambientInfo = this.ambientInfo;
    const ambientError = this.ambientError;

    if (ambientError) {
      this.updateState({
        status: 'error',
        query,
        track: null,
        ambient: ambientInfo,
        ambientActive: false,
        ambientError: null,
        reconnecting: false,
        error: ambientError,
        position: 0,
        duration: 0,
      });
      return;
    }

    const abortController = new AbortController();
    this.abortController = abortController;

    this.updateState({
      status: 'searching',
      query,
      track: null,
      ambient: ambientInfo,
      ambientActive: false,
      ambientError: null,
      reconnecting: false,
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

      let streamUrl = null;
      let lastError = null;
      for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt += 1) {
        try {
          streamUrl = await resolveAudioStream(track.url, {
            signal: abortController.signal,
          });
          break;
        } catch (error) {
          if (runId !== this.runId || abortController.signal.aborted) {
            return;
          }
          lastError = error;
          if (attempt < MAX_CONNECT_ATTEMPTS) {
            await wait(RECONNECT_BASE_DELAY_MS * attempt, abortController.signal);
            if (runId !== this.runId) {
              return;
            }
          }
        }
      }

      if (!streamUrl) {
        throw lastError ?? new Error('yt-dlp did not return a playable audio stream.');
      }

      this.startPipeline(track, streamUrl, ambientInfo, runId);
    } catch (error) {
      if (runId !== this.runId) {
        return;
      }

      this.fail(error instanceof Error ? error : new Error('Unknown playback error'));
    }
  }

  scheduleAdvance() {
    this.cancelAdvance();

    if (!this.current) {
      return;
    }

    this.advanceTimer = setTimeout(() => {
      this.advanceTimer = null;
      this.advanceToNext();
    }, AUTO_ADVANCE_DELAY_MS);
  }

  cancelAdvance() {
    if (this.advanceTimer) {
      clearTimeout(this.advanceTimer);
      this.advanceTimer = null;
    }
  }

  advanceToNext() {
    if (!this.current) {
      return;
    }

    const finished = this.current;
    const rotated = [...this.queue, finished];
    const next = rotated.shift();

    this.queue = rotated;
    this.current = next;
    this.updateState({ queue: rotated });
    this.playCurrent();
  }

  stop() {
    const wasActive = ['searching', 'loading', 'playing', 'paused'].includes(
      this.state.status,
    );

    this.cancelAdvance();
    this.runId += 1;
    this.teardown();

    if (wasActive) {
      this.updateState({
        status: 'stopped',
        ambientActive: false,
        reconnecting: false,
      });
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
    this.cancelAdvance();
    this.abortController?.abort();
    this.abortController = null;
    this.stopClock();
    this.stopPacer();
    if (this.pipeline) {
      this.pipeline.finished = true;
      if (this.pipeline.reconnectTimer) {
        clearTimeout(this.pipeline.reconnectTimer);
        this.pipeline.reconnectTimer = null;
      }
    }
    this.killChildren();
    this.pipeline = null;
    this.pacer = null;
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

    if (
      !pipeline ||
      !pacer ||
      pipeline.finished ||
      this.state.status !== 'playing'
    ) {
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

    const ambient = pipeline.ambient;
    let availableBytes = pipeline.music.bufferedBytes;

    if (ambient) {
      if (ambient.bufferedBytes > 0) {
        // Mix any buffered ambience (including a tail after the source ends).
        availableBytes = Math.min(availableBytes, ambient.bufferedBytes);
      } else if (!ambient.ended) {
        // Wait for the ambience source to produce its first frames.
        availableBytes = 0;
      }
      // Once an ended ambience buffer is empty, fall back to music only.
    }

    if (
      !pipeline.waitingDrain &&
      pacer.credit >= BYTES_PER_FRAME &&
      availableBytes >= BYTES_PER_FRAME
    ) {
      const requested =
        Math.floor(Math.min(pacer.credit, availableBytes) / BYTES_PER_FRAME) *
        BYTES_PER_FRAME;

      if (requested > 0) {
        const musicChunk = dequeuePcm(pipeline.music, requested);
        const ambientChunk = ambient ? dequeuePcm(ambient, requested) : null;

        if (musicChunk) {
          const mixed = mixPcm(
            musicChunk,
            ambientChunk,
            this.state.musicVolume / 100,
            this.state.ambientVolume / 100,
          );
          const canContinue = pipeline.ffplay.stdin.write(mixed);
          pacer.credit -= mixed.length;

          if (!canContinue) {
            pipeline.waitingDrain = true;
            pipeline.ffplay.stdin.once('drain', () => {
              pipeline.waitingDrain = false;
              if (this.pacer && !pipeline.finished) {
                this.pacer.lastTick = Date.now();
              }
            });
          }
        }
      }
    }

    for (const source of [pipeline.music, ambient]) {
      if (!source) {
        continue;
      }

      if (
        !source.ended &&
        source.bufferedBytes <= LOW_WATER_BYTES &&
        source.paused
      ) {
        source.paused = false;
        source.proc.stdout.resume();
      }
    }

    if (
      pipeline.music.ended &&
      pipeline.music.bufferedBytes === 0 &&
      !pipeline.reconnecting &&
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

  fail(error) {
    this.runId += 1;
    this.abortController?.abort();
    this.abortController = null;
    this.stopClock();
    this.stopPacer();
    if (this.pipeline) {
      this.pipeline.finished = true;
      if (this.pipeline.reconnectTimer) {
        clearTimeout(this.pipeline.reconnectTimer);
        this.pipeline.reconnectTimer = null;
      }
    }
    this.killChildren();
    this.pipeline = null;
    this.pacer = null;
    this.updateState({
      status: 'error',
      error: error.message,
      ambientActive: false,
      reconnecting: false,
    });
  }

  startPipeline(track, streamUrl, ambientInfo, runId) {
    const children = [];
    let ambientProc = null;
    let ffplay;

    try {
      if (ambientInfo?.path) {
        ambientProc = spawn(
          'ffmpeg',
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-nostdin',
            '-stream_loop',
            '-1',
            '-i',
            ambientInfo.path,
            ...pcmOutputArgs(),
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        );
        children.push(ambientProc);
      }

      ffplay = spawn('ffplay', ffplayArgs(), {
        stdio: ['pipe', 'ignore', 'pipe'],
      });
      children.push(ffplay);
    } catch (error) {
      for (const child of children) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore.
        }
      }
      this.fail(error);
      return;
    }

    const music = {
      ...createPcmStream(),
      proc: null,
      closed: true,
      stderr: '',
      decodedBytes: 0,
    };
    const ambient = ambientProc
      ? {
          ...createPcmStream(),
          proc: ambientProc,
          closed: false,
          lost: false,
          stderr: '',
        }
      : null;

    const pipeline = {
      track,
      ffplay,
      music,
      ambient,
      started: false,
      waitingDrain: false,
      inputEnded: false,
      ffplayClosed: false,
      finished: false,
      ffplayStderr: '',
      reconnecting: false,
      reconnectFailures: 0,
      totalReconnects: 0,
      reconnectTimer: null,
    };

    this.children = children;
    this.pipeline = pipeline;
    this.pacer = {
      timer: null,
      credit: INITIAL_CREDIT_BYTES,
      lastTick: Date.now(),
    };

    if (ambientProc) {
      ambientProc.stderr.setEncoding('utf8');
      ambientProc.stderr.on('data', chunk => {
        ambient.stderr = `${ambient.stderr}${chunk}`.slice(-2000);
      });
    }

    const loseAmbient = message => {
      if (
        runId !== this.runId ||
        pipeline.finished ||
        !ambient ||
        ambient.lost
      ) {
        return;
      }

      ambient.lost = true;
      ambient.ended = true;
      this.updateState({
        ambientActive: false,
        ambientError: message,
      });
    };

    ffplay.stderr.setEncoding('utf8');
    ffplay.stderr.on('data', chunk => {
      pipeline.ffplayStderr = `${pipeline.ffplayStderr}${chunk}`.slice(-2000);
    });

    ffplay.stdin.on('error', error => {
      if (runId !== this.runId || pipeline.finished || pipeline.inputEnded) {
        return;
      }

      if (error.code !== 'EPIPE') {
        this.fail(new Error(`Audio output error: ${error.message}`));
      }
    });

    ffplay.on('error', error => {
      if (runId !== this.runId || pipeline.finished) {
        return;
      }

      const message =
        error.code === 'ENOENT'
          ? 'ffplay was not found on PATH. Install FFmpeg to play audio.'
          : `ffplay failed: ${error.message}`;
      this.fail(new Error(message));
    });

    if (ambientProc) {
      ambientProc.on('error', error => {
        const message =
          error.code === 'ENOENT'
            ? 'ffmpeg was not found on PATH'
            : `Ambience decoder failed: ${error.message}`;
        loseAmbient(message);
      });

      ambientProc.stdout.on('data', chunk => {
        if (runId !== this.runId || pipeline.finished) {
          return;
        }

        enqueuePcm(ambient, chunk);

        if (ambient.bufferedBytes >= HIGH_WATER_BYTES && !ambient.paused) {
          ambient.paused = true;
          ambientProc.stdout.pause();
        }
      });

      ambientProc.stdout.on('error', error => {
        if (ambient.lost) {
          return;
        }
        ambient.closed = true;
        loseAmbient(`Ambience stream failed: ${error.message}`);
      });

      ambientProc.on('close', (code, signal) => {
        if (runId !== this.runId || pipeline.finished || ambient.closed) {
          return;
        }

        this.children = this.children.filter(child => child !== ambientProc);
        ambient.closed = true;
        ambient.ended = true;

        if (ambient.lost) {
          return;
        }

        const reason =
          code === 0
            ? 'Ambience ended'
            : `Ambience failed: ${
                lastLine(ambient.stderr) ||
                `ffmpeg exited with ${signal ?? `code ${code}`}`
              }`;
        loseAmbient(reason);
      });
    }

    const scheduleReconnect = (reason, fromLiveConnection) => {
      if (runId !== this.runId || pipeline.finished) {
        return;
      }

      music.closed = true;
      music.ended = true;
      music.paused = false;
      pipeline.reconnecting = true;
      pipeline.reconnectFailures += 1;

      if (fromLiveConnection) {
        pipeline.totalReconnects += 1;
      }

      if (
        pipeline.reconnectFailures > MAX_CONNECT_ATTEMPTS ||
        pipeline.totalReconnects > MAX_TOTAL_RECONNECTS ||
        this.abortController?.signal.aborted
      ) {
        this.fail(
          new Error(
            pipeline.started
              ? `Audio stream lost and could not reconnect: ${reason}`
              : `Audio stream failed: ${reason}`,
          ),
        );
        return;
      }

      if (pipeline.started) {
        this.updateState({ reconnecting: true });
      }

      const attempt = pipeline.reconnectFailures;
      const delayMs = RECONNECT_BASE_DELAY_MS * attempt;

      pipeline.reconnectTimer = setTimeout(async () => {
        pipeline.reconnectTimer = null;
        if (runId !== this.runId || pipeline.finished) {
          return;
        }

        let nextUrl;
        try {
          nextUrl = await resolveAudioStream(track.url, {
            signal: this.abortController?.signal,
          });
        } catch (error) {
          if (runId !== this.runId || pipeline.finished) {
            return;
          }
          if (error?.name === 'AbortError') {
            return;
          }
          scheduleReconnect(
            `stream resolver failed: ${error.message}`,
            false,
          );
          return;
        }

        if (runId !== this.runId || pipeline.finished) {
          return;
        }

        const seekSeconds = music.decodedBytes / BYTES_PER_SECOND;
        connectMusic(nextUrl, seekSeconds);
      }, delayMs);
    };

    const connectMusic = (url, seekSeconds = 0) => {
      if (runId !== this.runId || pipeline.finished) {
        return;
      }

      const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
      if (seekSeconds > 0.05) {
        args.push('-ss', seekSeconds.toFixed(3));
      }
      args.push('-i', url, ...pcmOutputArgs());

      let proc;
      try {
        proc = spawn('ffmpeg', args, {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        this.fail(
          new Error(
            error.code === 'ENOENT'
              ? 'ffmpeg was not found on PATH. Install FFmpeg to play audio.'
              : `ffmpeg failed: ${error.message}`,
          ),
        );
        return;
      }

      this.children.push(proc);
      if (this.state.status === 'paused') {
        try {
          proc.kill('SIGSTOP');
        } catch {
          // Process already exited.
        }
      }

      music.proc = proc;
      music.closed = false;
      music.ended = false;
      music.paused = false;
      music.carry = null;
      music.stderr = '';
      let producedData = false;

      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', chunk => {
        music.stderr = `${music.stderr}${chunk}`.slice(-2000);
      });

      proc.on('error', error => {
        if (
          runId !== this.runId ||
          pipeline.finished ||
          music.proc !== proc ||
          music.closed
        ) {
          return;
        }

        if (error.code === 'ENOENT') {
          this.fail(
            new Error('ffmpeg was not found on PATH. Install FFmpeg to play audio.'),
          );
          return;
        }

        scheduleReconnect(`ffmpeg failed: ${error.message}`, producedData);
      });

      proc.stdout.on('data', chunk => {
        if (
          runId !== this.runId ||
          pipeline.finished ||
          music.proc !== proc ||
          music.closed
        ) {
          return;
        }

        if (!producedData) {
          producedData = true;
          pipeline.reconnectFailures = 0;

          if (pipeline.reconnecting) {
            pipeline.reconnecting = false;
            if (pipeline.started) {
              this.updateState({ reconnecting: false });
            }
          }

          if (!pipeline.started) {
            pipeline.started = true;
            this.updateState({
              status: 'playing',
              reconnecting: false,
              ambientActive: Boolean(ambient && !ambient.lost),
            });
            this.startClock();
            this.startPacer();
          }
        }

        const added = enqueuePcm(music, chunk);
        music.decodedBytes += added;

        if (music.bufferedBytes >= HIGH_WATER_BYTES && !music.paused) {
          music.paused = true;
          proc.stdout.pause();
        }
      });

      proc.stdout.on('error', error => {
        if (
          runId !== this.runId ||
          pipeline.finished ||
          music.proc !== proc ||
          music.closed
        ) {
          return;
        }

        scheduleReconnect(
          `music stream failed: ${error.message}`,
          producedData,
        );
      });

      proc.on('close', (code, signal) => {
        if (
          runId !== this.runId ||
          pipeline.finished ||
          music.proc !== proc ||
          music.closed
        ) {
          return;
        }

        this.children = this.children.filter(child => child !== proc);
        const reason =
          lastLine(music.stderr) ||
          (code === 0
            ? 'stream ended'
            : `ffmpeg exited with ${signal ?? `code ${code}`}`);
        const decodedSeconds = music.decodedBytes / BYTES_PER_SECOND;
        const truncated =
          code === 0 &&
          producedData &&
          this.state.duration > 0 &&
          decodedSeconds <
            this.state.duration - EARLY_EOF_TOLERANCE_SECONDS;

        if (code !== 0 || !producedData || truncated) {
          scheduleReconnect(reason, producedData);
          return;
        }

        music.closed = true;
        music.ended = true;
        this.pumpAudio();
      });
    };

    ffplay.on('close', (code, signal) => {
      if (runId !== this.runId || pipeline.finished || pipeline.ffplayClosed) {
        return;
      }

      pipeline.ffplayClosed = true;

      if (!music.closed || !pipeline.inputEnded) {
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

      pipeline.finished = true;
      if (pipeline.reconnectTimer) {
        clearTimeout(pipeline.reconnectTimer);
        pipeline.reconnectTimer = null;
      }
      this.stopClock();
      this.stopPacer();
      this.killChildren();
      this.pipeline = null;
      this.pacer = null;
      this.updateState({
        status: 'ended',
        position: this.state.duration || this.state.position,
        ambientActive: false,
        reconnecting: false,
      });
      this.scheduleAdvance();
    });

    connectMusic(streamUrl, 0);
  }
}
