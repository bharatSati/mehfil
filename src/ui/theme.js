export const theme = {
  bg: '#0b0e14',
  surface: '#111621',
  text: '#e6edf3',
  textBright: '#ffffff',
  muted: '#9aa4b2',
  faint: '#5b657a',
  border: '#2b3447',
  music: '#ffb86b',
  ambient: '#7dd3fc',
  violet: '#c792ea',
  good: '#7ee787',
  warn: '#ffd580',
  danger: '#ff7b72',
  keyFg: '#dbe4f0',
  keyBg: '#232c3d',
  brand: ['#ffd580', '#ff9a8b', '#c792ea'],
};

const EQ_CHARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

const AMBIENT_META = {
  rain: { icon: '🌧', label: 'rain' },
  thunder: { icon: '⛈', label: 'thunder' },
  storm: { icon: '⛈', label: 'storm' },
  ocean: { icon: '🌊', label: 'ocean' },
  waves: { icon: '🌊', label: 'waves' },
  forest: { icon: '🌲', label: 'forest' },
  fireplace: { icon: '🔥', label: 'fireplace' },
  fire: { icon: '🔥', label: 'fire' },
  wind: { icon: '🍃', label: 'wind' },
  night: { icon: '🌙', label: 'night' },
  cafe: { icon: '☕', label: 'cafe' },
  snow: { icon: '❄', label: 'snow' },
};

export function ambientMeta(name) {
  if (!name) {
    return { icon: '◦', label: 'none' };
  }

  const key = name.toLowerCase();
  return AMBIENT_META[key] ?? { icon: '✦', label: name };
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function formatTime(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function buildEqualizer(frame, bars = 9, active = true) {
  return Array.from({ length: bars }, (_, index) => {
    if (!active) {
      const idle = [2, 1, 2, 1, 0, 1, 2, 1, 2][index % 9];
      return EQ_CHARS[idle];
    }

    const wave =
      Math.sin(frame * 0.85 + index * 1.4) +
      Math.sin(frame * 0.45 + index * 0.65) +
      2;
    const level = clamp(wave / 4, 0, 1);
    return EQ_CHARS[Math.min(EQ_CHARS.length - 1, Math.floor(level * EQ_CHARS.length))];
  }).join('');
}
