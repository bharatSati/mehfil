import { spawn } from 'node:child_process';

function createAbortError() {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function lastMeaningfulLine(text) {
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  return lines.at(-1) ?? '';
}

function cleanErrorMessage(text) {
  return lastMeaningfulLine(text).replace(/^ERROR:\s*/i, '');
}

function runYtDlp(args, { signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    const child = spawn('yt-dlp', args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const finish = (callback, value) => {
      if (settled) {
        return;
      }

      settled = true;
      signal?.removeEventListener('abort', onAbort);
      callback(value);
    };

    const onAbort = () => {
      child.kill('SIGTERM');
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });

    child.on('error', error => {
      if (error.code === 'ENOENT') {
        finish(
          reject,
          new Error('yt-dlp was not found on PATH. Install yt-dlp to search YouTube.'),
        );
        return;
      }

      finish(reject, error);
    });

    child.on('close', code => {
      if (signal?.aborted) {
        finish(reject, createAbortError());
        return;
      }

      if (code !== 0) {
        const reason = cleanErrorMessage(stderr) || `yt-dlp exited with code ${code}`;
        finish(reject, new Error(reason));
        return;
      }

      finish(resolve, stdout.trim());
    });
  });
}

export async function searchSong(query, { signal } = {}) {
  const stdout = await runYtDlp(
    [
      '--no-warnings',
      '--flat-playlist',
      '--dump-single-json',
      `ytsearch1:${query}`,
    ],
    { signal },
  );

  let payload;
  try {
    payload = JSON.parse(stdout);
  } catch {
    throw new Error('yt-dlp returned unreadable search results.');
  }

  const entry = payload?.entries?.[0];
  if (!entry) {
    throw new Error(`No YouTube results found for “${query}”.`);
  }

  const id = entry.id ?? null;
  const directUrl =
    entry.webpage_url ??
    (typeof entry.url === 'string' && entry.url.startsWith('http') ? entry.url : null);

  return {
    id,
    title: entry.title ?? query,
    channel: entry.channel ?? entry.uploader ?? 'YouTube',
    duration: Number.isFinite(entry.duration) ? entry.duration : null,
    url: directUrl ?? (id ? `https://www.youtube.com/watch?v=${id}` : query),
  };
}

export async function resolveAudioStream(videoUrl, { signal } = {}) {
  const stdout = await runYtDlp(
    ['--no-warnings', '--no-playlist', '-f', 'bestaudio/best', '-g', videoUrl],
    { signal },
  );

  const streamUrl = stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line.startsWith('http'));

  if (!streamUrl) {
    throw new Error('yt-dlp did not return a playable audio stream.');
  }

  return streamUrl;
}
