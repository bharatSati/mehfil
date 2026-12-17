import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { Box, Text, useApp, useInput, useStdin, useStdout } from 'ink';
import Gradient from 'ink-gradient';
import htm from 'htm';
import { Player } from '../player.js';
import { ambientMeta, buildEqualizer, clamp, formatTime, theme } from './theme.js';

const html = htm.bind(createElement);

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const HINTS = [
  { key: 'space', label: 'play/pause' },
  { key: 'n', label: 'queue song' },
  { key: '↑/↓', label: 'select queue' },
  { key: '[ ]', label: 'reorder' },
  { key: 'tab', label: 'channel' },
  { key: '←/→', label: 'volume' },
  { key: 's', label: 'status' },
  { key: '?', label: 'help' },
  { key: 'q', label: 'quit' },
];

const HELP_ROWS = [
  ['space / p', 'pause / resume'],
  ['x', 'stop playback'],
  ['r', 'replay current track'],
  ['tab', 'switch channel'],
  ['m / a', 'select channel'],
  ['← →  - +', 'volume ±5%'],
  ['s', 'status'],
  ['?', 'toggle help'],
  ['q', 'quit'],
  ['n', 'add song (enter · esc)'],
  ['↑ ↓', 'select queued song'],
  ['[ ]', 'move song up/down'],
];

const STATUS_PILLS = {
  idle: { label: '○ READY', color: theme.faint },
  searching: { label: '◌ SEARCHING', color: theme.violet },
  loading: { label: '◌ LOADING', color: theme.violet },
  playing: { label: '● PLAYING', color: theme.good },
  paused: { label: '❚❚ PAUSED', color: theme.warn },
  ended: { label: '■ ENDED', color: theme.muted },
  stopped: { label: '■ STOPPED', color: theme.muted },
  error: { label: '✕ ERROR', color: theme.danger },
};

const STATUS_TAGS = {
  idle: 'idle',
  searching: 'searching',
  loading: 'tuning',
  playing: 'streaming',
  paused: 'on hold',
  ended: 'finished',
  stopped: 'stopped',
  error: 'error',
};

const STATUS_RIGHT_LABELS = {
  idle: 'idle',
  searching: 'searching',
  loading: 'tuning',
  playing: 'live mix',
  paused: 'paused',
  ended: 'finished',
  stopped: 'stopped',
  error: 'error',
};

function noticeForState(state) {
  switch (state.status) {
    case 'searching':
      return `searching YouTube for “${state.query}”…`;
    case 'loading':
      return state.ambient?.available
        ? 'match found · preparing music + ambience…'
        : 'match found · tuning the audio stream…';
    case 'playing':
      if (state.reconnecting) {
        return 'audio stream interrupted · reconnecting…';
      }
      if (state.ambientError) {
        return `${state.ambientError} · music continues · space to pause`;
      }
      return state.ambient?.available
        ? 'live mix · ambience looping · space to pause · ? for controls'
        : 'streaming live · space to pause · ? for controls';
    case 'paused':
      return 'paused · space to resume';
    case 'ended':
      return 'track ended · r to replay · q to quit';
    case 'stopped':
      return 'stopped · r to replay · q to quit';
    case 'error':
      return `${state.error ?? 'playback error'} · r to retry · q to quit`;
    default:
      return 'starting session…';
  }
}

function statusSummary(state) {
  const total = state.duration > 0 ? formatTime(state.duration) : '--:--';
  const ambience = state.ambientError
    ? `${state.ambient.name} stopped`
    : state.ambient?.available
      ? `${state.ambient.name} looping`
      : state.ambient
        ? `${state.ambient.name} missing`
        : 'off';
  const queued = state.queue.length > 0 ? `${state.queue.length} queued` : 'queue empty';
  return `${state.status} · ${formatTime(state.position)} / ${total} · music ${state.musicVolume}% · ambience ${state.ambientVolume}% (${ambience}) · ${queued}`;
}

function useTerminalSize() {
  const { stdout } = useStdout();
  const read = () => ({
    columns: stdout?.columns ?? 80,
    rows: stdout?.rows ?? 24,
  });
  const [size, setSize] = useState(read);

  useEffect(() => {
    if (!stdout) {
      return undefined;
    }

    const onResize = () => setSize(read());
    stdout.on('resize', onResize);
    return () => stdout.off('resize', onResize);
  }, [stdout]);

  return size;
}

function pickHints(width) {
  const inner = Math.max(10, width - 2);
  const priority = ['space', 'n', 'tab', 'q', '?', '←/→', 's', '↑/↓', '[ ]'];
  const byKey = new Map(HINTS.map(hint => [hint.key, hint]));

  const chosen = new Set();
  let used = 0;

  for (const key of priority) {
    const hint = byKey.get(key);
    const itemWidth = hint.key.length + 2 + 1 + hint.label.length + (chosen.size > 0 ? 1 : 0);

    if (used + itemWidth <= inner) {
      chosen.add(key);
      used += itemWidth;
    }
  }

  return HINTS.filter(hint => chosen.has(hint.key));
}

function Key({ children }) {
  return html`<${Text} color=${theme.keyFg} backgroundColor=${theme.keyBg} bold>${' '}${children}${' '}<//>`;
}

function Hint({ hotkey, label }) {
  return html`
    <${Box} marginRight=${1}>
      <${Key}>${hotkey}<//>
      <${Text} color=${theme.faint}>${' '}${label}<//>
    <//>
  `;
}

function Header({ width, compact, status, version }) {
  const pill = STATUS_PILLS[status] ?? STATUS_PILLS.idle;

  return html`
    <${Box} width=${width} paddingX=${1} justifyContent="space-between" alignItems="center">
      <${Box} alignItems="center">
        <${Text} color=${theme.music} bold>♪<//>
        <${Gradient} colors=${theme.brand}><${Text} bold>${' '}mehfil<//><//>
        ${compact ? null : html`<${Text} color=${theme.faint}>${'   music · ambience · one output'}<//>`}
      <//>
      <${Box} alignItems="center">
        <${Text} color=${theme.bg} backgroundColor=${pill.color} bold>${` ${pill.label} `}<//>
        <${Text} color=${theme.faint}>${`  v${version}`}<//>
      <//>
    <//>
  `;
}

function ProgressBar({ ratio, width }) {
  const safeWidth = Math.max(1, width);
  const filled = clamp(Math.round(ratio * safeWidth), 1, safeWidth);
  const head = `${'━'.repeat(Math.max(0, filled - 1))}●`;
  const tail = '─'.repeat(Math.max(0, safeWidth - filled));

  return html`
    <${Text}>
      <${Text} color=${theme.music}>${head}<//>
      <${Text} color=${theme.faint}>${tail}<//>
    <//>
  `;
}

function PulseBar({ width, frame }) {
  const safeWidth = Math.max(1, width);
  const segment = Math.min(8, safeWidth);
  const travel = safeWidth - segment;
  const period = Math.max(1, travel * 2);
  const step = (frame * 2) % period;
  const offset = travel > 0 ? (step <= travel ? step : period - step) : 0;
  const line = `${'─'.repeat(offset)}${'━'.repeat(segment)}${'─'.repeat(
    Math.max(0, safeWidth - offset - segment),
  )}`;

  return html`<${Text} color=${theme.violet}>${line}<//>`;
}

function VolumeBar({ value, color, dimmed, segments = 12 }) {
  const filled = Math.round((clamp(value, 0, 100) / 100) * segments);

  return html`
    <${Text} color=${color} dimColor=${dimmed}>
      ${'▰'.repeat(filled)}${'▱'.repeat(segments - filled)}
    <//>
  `;
}

function NowPlaying({
  width,
  compact,
  query,
  track,
  position,
  duration,
  status,
  eqFrame,
}) {
  const contentWidth = width - 6;
  const barWidth = Math.max(8, contentWidth - 13 - 2);
  const busy = status === 'searching' || status === 'loading';
  const active = status === 'playing';
  const ratio =
    duration > 0
      ? clamp(position / duration, 0, 1)
      : status === 'ended'
        ? 1
        : 0;

  const darkEq = buildEqualizer(eqFrame, 9, active);
  const spinner = SPINNER_FRAMES[eqFrame % SPINNER_FRAMES.length];
  const rightGlyph = busy ? spinner : darkEq;
  const rightColor = busy
    ? theme.violet
    : active
      ? theme.music
      : theme.faint;

  let title = track?.title ?? query;
  let subtitle = 'ready';

  if (status === 'searching' || status === 'idle') {
    title = `Searching “${query}”`;
    subtitle = 'yt-dlp · YouTube search';
  } else if (track) {
    const channel = track.channel || 'YouTube';
    if (status === 'loading') {
      subtitle = `${channel} · resolving audio stream…`;
    } else if (status === 'error') {
      subtitle = `${channel} · playback failed`;
    } else if (status === 'ended') {
      subtitle = `${channel} · playback finished`;
    } else if (status === 'stopped') {
      subtitle = `${channel} · playback stopped`;
    } else {
      subtitle = `${channel} · YouTube audio stream`;
    }
  } else if (status === 'error') {
    subtitle = 'no track loaded';
  }

  return html`
    <${Box}
      flexDirection="column"
      borderStyle="round"
      borderColor=${theme.border}
      borderLeftColor=${theme.music}
      paddingX=${2}
      paddingY=${compact ? 0 : 1}
      width=${width}
    >
      <${Box} justifyContent="space-between">
        <${Text} color=${theme.music} bold>◆ NOW PLAYING<//>
        <${Text} color=${theme.faint}>${STATUS_TAGS[status] ?? status}<//>
      <//>
      <${Box}
        marginTop=${compact ? 0 : 1}
        justifyContent="space-between"
        alignItems="center"
      >
        <${Box} flexDirection="column" width=${Math.max(12, contentWidth - 11)} marginRight=${2}>
          <${Text} color=${theme.textBright} bold wrap="truncate-end">${title}<//>
          <${Text} color=${theme.faint} wrap="truncate-end">${subtitle}<//>
        <//>
        <${Box} flexDirection="column" alignItems="flex-end" width=${9}>
          <${Text} color=${rightColor}>${rightGlyph}<//>
          <${Text} color=${theme.faint}>${STATUS_RIGHT_LABELS[status] ?? status}<//>
        <//>
      <//>
      <${Box} marginTop=${compact ? 0 : 1} alignItems="center">
        ${busy
          ? html`<${PulseBar} width=${barWidth} frame=${eqFrame} />`
          : html`<${ProgressBar} ratio=${ratio} width=${barWidth} />`}
        <${Box} width=${13} marginLeft=${2} justifyContent="flex-end">
          ${busy
            ? html`<${Text} color=${theme.faint}>${`${status}…`}<//>`
            : html`
                <${Text} key="elapsed" color=${theme.text}>${formatTime(position)}<//>
                <${Text} key="total" color=${theme.faint}>${` / ${duration > 0 ? formatTime(duration) : '--:--'}`}<//>
              `}
        <//>
      <//>
    <//>
  `;
}

function ambientCardStatus(
  ambient,
  ambientInfo,
  status,
  ambientActive,
  ambientError,
) {
  if (!ambient) {
    return { label: 'off', color: theme.faint };
  }

  if (!ambientInfo) {
    return { label: 'queued', color: theme.faint };
  }

  if (!ambientInfo.available) {
    return { label: 'missing', color: theme.danger };
  }

  if (ambientError && ['playing', 'paused'].includes(status)) {
    return { label: 'music only', color: theme.warn };
  }

  switch (status) {
    case 'playing':
      return ambientActive
        ? { label: 'looping · mixed', color: theme.ambient }
        : { label: 'music only', color: theme.warn };
    case 'paused':
      return { label: 'paused', color: theme.warn };
    case 'searching':
    case 'loading':
      return { label: 'queued', color: theme.faint };
    case 'ended':
      return { label: 'finished', color: theme.faint };
    case 'stopped':
      return { label: 'stopped', color: theme.faint };
    case 'error':
      return { label: 'ready', color: theme.faint };
    default:
      return { label: 'ready', color: theme.faint };
  }
}

function AmbientCard({
  width,
  compact,
  ambient,
  ambientInfo,
  status,
  ambientActive,
  ambientError,
  hasVideo,
}) {
  const displayName = ambientInfo?.name || ambient || 'none';
  const available = Boolean(ambientInfo?.available);
  const meta = ambientMeta(displayName);
  const cardStatus = ambientCardStatus(
    ambient,
    ambientInfo,
    status,
    ambientActive,
    ambientError,
  );

  return html`
    <${Box}
      flexDirection="column"
      borderStyle="round"
      borderColor=${theme.border}
      borderLeftColor=${theme.ambient}
      paddingX=${2}
      paddingY=${compact ? 0 : 1}
      width=${width}
    >
      <${Box} justifyContent="space-between">
        <${Text} color=${theme.ambient} bold>◆ AMBIENCE<//>
        <${Text} color=${cardStatus.color}>${cardStatus.label}<//>
      <//>
      <${Box} marginTop=${compact ? 0 : 1} alignItems="center">
        <${Text}>${meta.icon}<//>
        <${Text}
          color=${ambient ? theme.textBright : theme.faint}
          bold
        >${`  ${displayName}`}<//>
        ${available
          ? html`<${Text} color=${theme.faint}>${'  ·  local loop'}<//>`
          : null}
      <//>
      <${Box} marginTop=${compact ? 0 : 1} flexDirection="column">
        <${Text} color=${available ? theme.muted : theme.faint} wrap="truncate-middle">
          ${available
            ? `source · ${ambientInfo.relativePath}`
            : ambient
              ? 'source · not found in ambience/'
              : 'source · —'}
        <//>
        <${Text} color=${theme.faint} wrap="truncate-middle">
          ${ambient
            ? hasVideo && available
              ? `video  · ambience/${displayName}.mp4`
              : 'video  · not mapped'
            : 'video  · —'}
        <//>
      <//>
    <//>
  `;
}

function MixerRow({ label, volume, color, selected }) {
  return html`
    <${Box} alignItems="center">
      <${Text} color=${selected ? color : theme.faint}>${selected ? '▸ ' : '  '}<//>
      <${Box} width=${9}>
        <${Text} color=${selected ? theme.textBright : theme.muted} bold=${selected}>
          ${label}
        <//>
      <//>
      <${VolumeBar} value=${volume} color=${color} dimmed=${!selected} />
      <${Text} color=${selected ? theme.text : theme.faint}>
        ${`  ${String(volume).padStart(3, ' ')}%`}
      <//>
    <//>
  `;
}

function MixerCard({ width, compact, musicVolume, ambientVolume, selected }) {
  return html`
    <${Box}
      flexDirection="column"
      borderStyle="round"
      borderColor=${theme.border}
      borderLeftColor=${theme.violet}
      paddingX=${2}
      paddingY=${compact ? 0 : 1}
      width=${width}
    >
      <${Box} justifyContent="space-between">
        <${Text} color=${theme.violet} bold>◆ MIXER<//>
        <${Text} color=${theme.faint}>FFmpeg<//>
      <//>
      <${Box} marginTop=${compact ? 0 : 1} flexDirection="column">
        <${MixerRow}
          label="MUSIC"
          volume=${musicVolume}
          color=${theme.music}
          selected=${selected === 'music'}
        />
        <${MixerRow}
          label="AMBIENCE"
          volume=${ambientVolume}
          color=${theme.ambient}
          selected=${selected === 'ambient'}
        />
      <//>
    <//>
  `;
}

function QueueCard({
  width,
  compact,
  maxRows,
  queue,
  selected,
  inputMode,
  inputValue,
}) {
  const start = Math.max(
    0,
    Math.min(selected - (maxRows - 1), queue.length - maxRows),
  );
  const visible = queue.slice(start, start + maxRows);
  const hidden = queue.length - visible.length;
  const statusLabel = inputMode
    ? 'adding…'
    : queue.length > 0
      ? `${queue.length} up next`
      : 'empty';

  return html`
    <${Box}
      flexDirection="column"
      borderStyle="round"
      borderColor=${theme.border}
      borderLeftColor=${theme.violet}
      paddingX=${2}
      paddingY=${compact ? 0 : 1}
      width=${width}
    >
      <${Box} justifyContent="space-between">
        <${Text} color=${theme.violet} bold>◆ QUEUE<//>
        <${Text} color=${inputMode ? theme.textBright : theme.faint}>${statusLabel}<//>
      <//>
      <${Box} marginTop=${compact ? 0 : 1} flexDirection="column">
        ${inputMode
          ? html`
              <${Box} flexDirection="column">
                <${Text} color=${theme.textBright} wrap="truncate-end">
                  ${`+ ${inputValue || 'type a song name…'}▌`}
                <//>
                ${compact
                  ? null
                  : html`<${Text} color=${theme.faint}>enter · add to queue   esc · cancel<//>`}
              <//>
            `
          : queue.length === 0
            ? html`<${Text} color=${theme.faint}>empty · press n to add a song<//>`
            : visible.map((entry, offset) => {
                const index = start + offset;
                return html`
                  <${Box} key=${entry.id}>
                    <${Text} color=${index === selected ? theme.music : theme.faint}>
                      ${index === selected ? '▸ ' : '  '}${`${index + 1}. `}
                    <//>
                    <${Text}
                      color=${index === selected ? theme.textBright : theme.muted}
                      bold=${index === selected}
                      wrap="truncate-end"
                    >${entry.query}<//>
                  <//>
                `;
              })}
        ${!compact && !inputMode && hidden > 0
          ? html`<${Text} color=${theme.faint}>${`+${hidden} more`}<//>`
          : null}
      <//>
      ${compact || inputMode || queue.length === 0
        ? null
        : html`
            <${Text} color=${theme.faint} wrap="truncate-end">
              ↑↓ select · [ ] move · n add · played songs loop to the end
            <//>
          `}
    <//>
  `;
}

function HelpEntry({ keys, description }) {
  return html`
    <${Box}>
      <${Box} width=${10}>
        <${Text} color=${theme.text}>${keys}<//>
      <//>
      <${Text} color=${theme.faint}>${description}<//>
    <//>
  `;
}

function HelpPanel({ width }) {
  const inner = width - 6;
  const twoColumn = inner >= 66;
  const half = Math.ceil(HELP_ROWS.length / 2);
  const columns = twoColumn
    ? [HELP_ROWS.slice(0, half), HELP_ROWS.slice(half)]
    : [HELP_ROWS];

  return html`
    <${Box}
      flexDirection="column"
      borderStyle="round"
      borderColor=${theme.border}
      borderLeftColor=${theme.brand[2]}
      paddingX=${2}
      width=${width}
    >
      <${Text} color=${theme.brand[2]} bold>◆ CONTROLS<//>
      <${Box} gap=${3}>
        ${columns.map(
          (column, index) => html`
            <${Box} key=${index} flexDirection="column">
              ${column.map(
                ([keys, description]) => html`<${HelpEntry}
                  key=${keys}
                  keys=${keys}
                  description=${description}
                />`,
              )}
            <//>
          `,
        )}
      <//>
    <//>
  `;
}

export function App({ song, ambient = null, hasVideo = false, version = '0.1.0' }) {
  const { exit } = useApp();
  const { isRawModeSupported } = useStdin();
  const { columns, rows } = useTerminalSize();
  const interactive = Boolean(isRawModeSupported);

  const width = clamp(columns - 2, 24, 88);
  const narrow = width < 72;
  const compact = rows < 42 || width < 64;
  const tight = compact && narrow && rows < 27;
  const sectionGap = tight ? 0 : 1;

  const [player] = useState(() => new Player());
  const [state, setState] = useState(() => player.getState());
  const [selected, setSelected] = useState('music');
  const [eqFrame, setEqFrame] = useState(0);
  const [showHelp, setShowHelp] = useState(false);
  const [notice, setNotice] = useState('starting session…');
  const [queueSelected, setQueueSelected] = useState(0);
  const [inputMode, setInputMode] = useState(false);
  const [inputValue, setInputValue] = useState('');
  const previousStatus = useRef(null);
  const previousAmbientError = useRef(null);

  const {
    status,
    query,
    track,
    queue,
    ambient: ambientInfo,
    ambientActive,
    ambientError,
    position,
    duration,
    musicVolume,
    ambientVolume,
  } = state;

  useEffect(() => {
    const onUpdate = snapshot => setState(snapshot);
    player.on('update', onUpdate);
    player.start(song, ambient);

    return () => {
      player.off('update', onUpdate);
      player.stop();
    };
  }, [player, song, ambient]);

  useEffect(() => {
    if (previousStatus.current === state.status) {
      return;
    }

    previousStatus.current = state.status;
    setNotice(noticeForState(state));
  }, [state]);

  useEffect(() => {
    if (!ambientError) {
      previousAmbientError.current = null;
      return;
    }

    if (previousAmbientError.current === ambientError) {
      return;
    }

    previousAmbientError.current = ambientError;
    setNotice(`${ambientError} · music continues`);
  }, [ambientError]);

  useEffect(() => {
    setQueueSelected(index => Math.min(index, Math.max(0, queue.length - 1)));
  }, [queue.length]);

  const animating =
    status === 'searching' || status === 'loading' || status === 'playing';

  useEffect(() => {
    if (!interactive || !animating) {
      return undefined;
    }

    const timer = setInterval(() => {
      setEqFrame(frame => frame + 1);
    }, 130);

    return () => clearInterval(timer);
  }, [interactive, animating]);

  const selectChannel = useCallback(channel => {
    setSelected(channel);
    setNotice(`${channel === 'music' ? 'music' : 'ambience'} channel selected`);
  }, []);

  const adjustVolume = useCallback(
    delta => {
      if (selected === 'music') {
        const next = clamp(musicVolume + delta, 0, 100);
        player.setMusicVolume(next);
        setNotice(`music volume · ${next}%`);
      } else {
        const next = clamp(ambientVolume + delta, 0, 100);
        player.setAmbientVolume(next);
        setNotice(`ambience volume · ${next}%`);
      }
    },
    [ambientVolume, musicVolume, player, selected],
  );

  const submitQueue = useCallback(() => {
    const value = inputValue.trim();
    setInputMode(false);
    setInputValue('');

    if (!value) {
      setNotice('queue unchanged · n to add a song');
      return;
    }

    const entry = player.enqueue(value);
    if (entry) {
      setNotice(`queued “${value}” · ${player.getState().queue.length} up next`);
    }
  }, [inputValue, player]);

  const moveQueueSelection = useCallback(
    delta => {
      const items = player.getState().queue;
      if (items.length === 0) {
        setNotice('queue empty · n to add a song');
        return;
      }

      const from = clamp(queueSelected, 0, items.length - 1);
      const to = from + delta;
      if (to < 0) {
        setNotice('already at the top of the queue');
        return;
      }
      if (to >= items.length) {
        setNotice('already at the end of the queue');
        return;
      }

      if (player.moveQueue(from, delta)) {
        setQueueSelected(to);
        setNotice(`moved “${items[from].query}” ${delta < 0 ? 'up' : 'down'}`);
      }
    },
    [player, queueSelected],
  );

  useInput(
    (input, key) => {
      if (inputMode) {
        if (key.return) {
          submitQueue();
          return;
        }

        if (key.escape) {
          setInputMode(false);
          setInputValue('');
          setNotice('queue input cancelled');
          return;
        }

        if (key.backspace || key.delete) {
          setInputValue(value => value.slice(0, -1));
          return;
        }

        if (
          key.ctrl ||
          key.meta ||
          key.tab ||
          key.leftArrow ||
          key.rightArrow ||
          key.upArrow ||
          key.downArrow
        ) {
          return;
        }

        if (input) {
          setInputValue(value => `${value}${input}`.slice(0, 120));
        }
        return;
      }

      if (input === 'q' || input === 'Q') {
        player.stop();
        exit();
        return;
      }

      if (input === ' ' || input === 'p' || input === 'P') {
        if (status === 'playing') {
          player.pause();
          setNotice('paused · space to resume');
        } else if (status === 'paused') {
          player.resume();
          setNotice('resumed · back in the mix');
        }
        return;
      }

      if (input === 'x' || input === 'X') {
        if (['searching', 'loading', 'playing', 'paused'].includes(status)) {
          player.stop();
          setNotice('stopped · press r to replay · q to quit');
        }
        return;
      }

      if (input === 'r' || input === 'R') {
        if (['ended', 'stopped', 'error'].includes(status)) {
          player.replay();
        }
        return;
      }

      if (input === 'n' || input === 'N') {
        setInputMode(true);
        setInputValue('');
        setNotice('add to queue · type a song · enter to queue · esc to cancel');
        return;
      }

      if (queue.length > 0 && (key.upArrow || key.downArrow)) {
        setQueueSelected(index =>
          clamp(index + (key.upArrow ? -1 : 1), 0, queue.length - 1),
        );
        return;
      }

      if (input === '[' || input === ']') {
        moveQueueSelection(input === '[' ? -1 : 1);
        return;
      }

      if (key.tab) {
        selectChannel(selected === 'music' ? 'ambient' : 'music');
        return;
      }

      if (input === 'm' || input === 'M') {
        selectChannel('music');
        return;
      }

      if (input === 'a' || input === 'A') {
        selectChannel('ambient');
        return;
      }

      if (key.leftArrow || input === '-' || input === '_') {
        adjustVolume(-5);
        return;
      }

      if (key.rightArrow || input === '+' || input === '=') {
        adjustVolume(5);
        return;
      }

      if (input === 's' || input === 'S') {
        setNotice(statusSummary(state));
        return;
      }

      if (input === '?') {
        setShowHelp(visible => !visible);
        return;
      }
    },
    { isActive: interactive },
  );

  const leftWidth = Math.floor((width - 1) / 2);
  const rightWidth = width - 1 - leftWidth;
  const noticeColor = inputMode
    ? theme.textBright
    : status === 'error'
      ? theme.danger
      : status === 'paused'
        ? theme.warn
        : status === 'ended' || status === 'stopped'
          ? theme.faint
          : theme.muted;

  return html`
    <${Box}
      flexDirection="column"
      alignItems="center"
      marginTop=${compact ? 0 : 1}
      marginBottom=${compact ? 0 : 1}
    >
      <${Box} flexDirection="column" width=${width}>
        <${Header}
          width=${width}
          compact=${compact}
          status=${status}
          version=${version}
        />
        <${Box} marginTop=${sectionGap}>
          <${NowPlaying}
            width=${width}
            compact=${compact}
            query=${query || song}
            track=${track}
            position=${position}
            duration=${duration}
            status=${status}
            eqFrame=${eqFrame}
          />
        <//>
        ${showHelp
          ? html`<${Box} key="help" marginTop=${sectionGap}><${HelpPanel} width=${width} /><//>`
          : html`
              <${Box}
                key="cards"
                marginTop=${sectionGap}
                gap=${tight ? 0 : 1}
                flexDirection=${narrow ? 'column' : 'row'}
              >
                <${AmbientCard}
                  width=${narrow ? width : leftWidth}
                  compact=${compact}
                  ambient=${ambient}
                  ambientInfo=${ambientInfo}
                  status=${status}
                  ambientActive=${ambientActive}
                  ambientError=${ambientError}
                  hasVideo=${hasVideo}
                />
                <${MixerCard}
                  width=${narrow ? width : rightWidth}
                  compact=${compact}
                  musicVolume=${musicVolume}
                  ambientVolume=${ambientVolume}
                  selected=${selected}
                />
              <//>
            `}
        ${showHelp
          ? null
          : html`
              <${Box} key="queue" marginTop=${sectionGap}>
                <${QueueCard}
                  width=${width}
                  compact=${compact}
                  maxRows=${tight ? 1 : compact ? 2 : 4}
                  queue=${queue}
                  selected=${queueSelected}
                  inputMode=${inputMode}
                  inputValue=${inputValue}
                />
              <//>
            `}
        <${Box} marginTop=${sectionGap} flexDirection="column" paddingX=${1}>
          <${Text} color=${noticeColor} wrap="truncate-end">${`◦ ${notice}`}<//>
          <${Box} marginTop=${compact ? 0 : 1}>
            ${pickHints(width).map(
              hint => html`<${Hint}
                key=${hint.key}
                hotkey=${hint.key}
                label=${hint.label}
              />`,
            )}
          <//>
        <//>
      <//>
    <//>
  `;
}
