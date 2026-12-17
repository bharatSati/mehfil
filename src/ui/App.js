import { createElement, useCallback, useEffect, useState } from 'react';
import { Box, Text, useApp, useInput, useStdin, useStdout } from 'ink';
import Gradient from 'ink-gradient';
import htm from 'htm';
import { ambientMeta, buildEqualizer, clamp, formatTime, theme } from './theme.js';

const html = htm.bind(createElement);

const PREVIEW_DURATION = 227;

const HINTS = [
  { key: 'space', label: 'play/pause' },
  { key: 'tab', label: 'channel' },
  { key: '←/→', label: 'volume' },
  { key: 's', label: 'status' },
  { key: '?', label: 'help' },
  { key: 'q', label: 'quit' },
];

const HELP_ROWS = [
  ['space / p', 'pause / resume'],
  ['tab', 'switch channel'],
  ['m / a', 'select channel'],
  ['← →  - +', 'volume ±5%'],
  ['s', 'status'],
  ['?', 'toggle help'],
  ['q', 'quit'],
];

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
  const priority = ['space', 'tab', 'q', '?', '←/→', 's'];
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
  const pill =
    status === 'playing'
      ? { label: '● PLAYING', color: theme.good }
      : { label: '❚❚ PAUSED', color: theme.warn };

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

function VolumeBar({ value, color, dimmed, segments = 12 }) {
  const filled = Math.round((clamp(value, 0, 100) / 100) * segments);

  return html`
    <${Text} color=${color} dimColor=${dimmed}>
      ${'▰'.repeat(filled)}${'▱'.repeat(segments - filled)}
    <//>
  `;
}

function NowPlaying({ width, compact, song, ambient, position, duration, status, eqFrame }) {
  const contentWidth = width - 6;
  const timeLabel = `${formatTime(position)} / ${formatTime(duration)}`;
  const barWidth = Math.max(8, contentWidth - timeLabel.length - 2);
  const ratio = duration > 0 ? clamp(position / duration, 0, 1) : 0;
  const playing = status === 'playing';
  const eq = buildEqualizer(eqFrame, 9, playing);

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
        <${Text} color=${theme.faint}>${playing ? 'streaming' : 'on hold'}<//>
      <//>
      <${Box}
        marginTop=${compact ? 0 : 1}
        justifyContent="space-between"
        alignItems="center"
      >
        <${Box} flexDirection="column" width=${Math.max(12, contentWidth - 11)} marginRight=${2}>
          <${Text} color=${theme.textBright} bold wrap="truncate-end">${song}<//>
          <${Text} color=${theme.faint} wrap="truncate-end">
            ${ambient ? 'YouTube · audio stream · local ambience' : 'YouTube · audio stream · audio only'}
          <//>
        <//>
        <${Box} flexDirection="column" alignItems="flex-end" width=${9}>
          <${Text} color=${playing ? theme.music : theme.faint}>${eq}<//>
          <${Text} color=${theme.faint}>${playing ? 'live mix' : 'paused'}<//>
        <//>
      <//>
      <${Box} marginTop=${compact ? 0 : 1} alignItems="center">
        <${ProgressBar} ratio=${ratio} width=${barWidth} />
        <${Text} color=${theme.text}>${`  ${formatTime(position)}`}<//>
        <${Text} color=${theme.faint}>${` / ${formatTime(duration)}`}<//>
      <//>
    <//>
  `;
}

function AmbientCard({ width, compact, ambient, hasVideo }) {
  const meta = ambientMeta(ambient);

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
        <${Text} color=${theme.faint}>${ambient ? '∞ looping' : 'off'}<//>
      <//>
      <${Box} marginTop=${compact ? 0 : 1} alignItems="center">
        <${Text}>${meta.icon}<//>
        <${Text}
          color=${ambient ? theme.textBright : theme.faint}
          bold
        >${`  ${ambient || 'none'}`}<//>
        ${ambient
          ? html`<${Text} color=${theme.faint}>${'  ·  local file'}<//>`
          : null}
      <//>
      <${Box} marginTop=${compact ? 0 : 1} flexDirection="column">
        <${Text} color=${theme.faint} wrap="truncate-middle">
          ${ambient ? `source · ambience/${ambient}.wav` : 'source · —'}
        <//>
        <${Text} color=${theme.faint} wrap="truncate-middle">
          ${ambient
            ? hasVideo
              ? `video  · ambience/${ambient}.mp4`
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
  const twoColumn = inner >= 52;
  const columns = twoColumn
    ? [HELP_ROWS.slice(0, 4), HELP_ROWS.slice(4)]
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
  const compact = rows < 32 || width < 64;
  const tight = compact && narrow && rows < 27;
  const sectionGap = tight ? 0 : 1;

  const [status, setStatus] = useState('playing');
  const [position, setPosition] = useState(0);
  const [musicVolume, setMusicVolume] = useState(70);
  const [ambientVolume, setAmbientVolume] = useState(45);
  const [selected, setSelected] = useState('music');
  const [eqFrame, setEqFrame] = useState(0);
  const [showHelp, setShowHelp] = useState(false);
  const [notice, setNotice] = useState('preview mode · playback engine not wired yet');

  useEffect(() => {
    if (!interactive || status !== 'playing') {
      return undefined;
    }

    const timer = setInterval(() => {
      setPosition(current => (current + 1) % PREVIEW_DURATION);
    }, 1000);

    return () => clearInterval(timer);
  }, [interactive, status]);

  useEffect(() => {
    if (!interactive || status !== 'playing') {
      return undefined;
    }

    const timer = setInterval(() => {
      setEqFrame(frame => frame + 1);
    }, 140);

    return () => clearInterval(timer);
  }, [interactive, status]);

  const selectChannel = useCallback(channel => {
    setSelected(channel);
    setNotice(`${channel === 'music' ? 'music' : 'ambience'} channel selected`);
  }, []);

  const adjustVolume = useCallback(
    delta => {
      if (selected === 'music') {
        const next = clamp(musicVolume + delta, 0, 100);
        setMusicVolume(next);
        setNotice(`music volume · ${next}%`);
      } else {
        const next = clamp(ambientVolume + delta, 0, 100);
        setAmbientVolume(next);
        setNotice(`ambience volume · ${next}%`);
      }
    },
    [ambientVolume, musicVolume, selected],
  );

  useInput(
    (input, key) => {
      if (input === 'q' || input === 'Q') {
        exit();
        return;
      }

      if (input === ' ' || input === 'p' || input === 'P') {
        if (status === 'playing') {
          setStatus('paused');
          setNotice('paused · press space to resume');
        } else {
          setStatus('playing');
          setNotice('resumed · back in the mix');
        }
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
        setNotice(
          `${status} · ${formatTime(position)} / ${formatTime(PREVIEW_DURATION)} · music ${musicVolume}% · ambience ${ambientVolume}%`,
        );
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
            song=${song}
            ambient=${ambient}
            position=${position}
            duration=${PREVIEW_DURATION}
            status=${status}
            eqFrame=${eqFrame}
          />
        <//>
        ${showHelp
          ? html`<${Box} marginTop=${sectionGap}><${HelpPanel} width=${width} /><//>`
          : html`
              <${Box}
                marginTop=${sectionGap}
                gap=${tight ? 0 : 1}
                flexDirection=${narrow ? 'column' : 'row'}
              >
                <${AmbientCard}
                  width=${narrow ? width : leftWidth}
                  compact=${compact}
                  ambient=${ambient}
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
        <${Box} marginTop=${sectionGap} flexDirection="column" paddingX=${1}>
          <${Text} color=${theme.muted} wrap="truncate-end">${`◦ ${notice}`}<//>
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
