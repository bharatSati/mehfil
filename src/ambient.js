import { readdirSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const AMBIENT_DIR = fileURLToPath(new URL('../ambience/', import.meta.url));
const AUDIO_EXTENSIONS = [
  '.wav',
  '.mp3',
  '.ogg',
  '.flac',
  '.m4a',
  '.aac',
  '.opus',
  '.webm',
  '.aiff',
  '.aif',
];
const AUDIO_EXTENSION_SET = new Set(AUDIO_EXTENSIONS);

function unavailable(name, message) {
  return {
    info: {
      name,
      file: null,
      path: null,
      relativePath: null,
      available: false,
    },
    error: message,
  };
}

function extensionRank(file) {
  return AUDIO_EXTENSIONS.indexOf(extname(file).toLowerCase());
}

/**
 * Resolves an ambient sound name to a local audio file inside ambience/.
 * Matching is case-insensitive and accepts either "rain" or "rain.mp3".
 */
export function resolveAmbientFile(input) {
  const requested = typeof input === 'string' ? input.trim() : '';

  if (!requested) {
    return unavailable('', 'Ambient sound name cannot be empty.');
  }

  if (
    requested.includes('/') ||
    requested.includes('\\') ||
    requested === '.' ||
    requested === '..' ||
    requested.includes('\0')
  ) {
    return unavailable(
      basename(requested),
      `Ambient sound must be a file name inside ambience/ (got “${requested}”).`,
    );
  }

  let entries;
  try {
    entries = readdirSync(AMBIENT_DIR, { withFileTypes: true });
  } catch {
    return unavailable(
      requested,
      'The ambience/ folder could not be read. Create it and add a local audio file.',
    );
  }

  const files = entries
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
    .filter(file => AUDIO_EXTENSION_SET.has(extname(file).toLowerCase()))
    .sort((left, right) => left.localeCompare(right));

  const lowerRequested = requested.toLowerCase();
  const exactMatch = files.find(file => file.toLowerCase() === lowerRequested);
  const baseMatches = files
    .filter(file => basename(file, extname(file)).toLowerCase() === lowerRequested)
    .sort((left, right) => extensionRank(left) - extensionRank(right));

  const match = exactMatch ?? baseMatches[0];
  if (!match) {
    const available = [
      ...new Set(files.map(file => basename(file, extname(file)))),
    ];
    const hint =
      available.length > 0
        ? ` Available: ${available.join(', ')}.`
        : ` Add a local audio file such as ambience/${requested.replace(/\s+/g, '-') || 'rain'}.mp3.`;

    return unavailable(
      requested,
      `Ambient sound “${requested}” was not found in ambience/.${hint}`,
    );
  }

  return {
    info: {
      name: basename(match, extname(match)),
      file: match,
      path: join(AMBIENT_DIR, match),
      relativePath: `ambience/${match}`,
      available: true,
    },
    error: null,
  };
}
