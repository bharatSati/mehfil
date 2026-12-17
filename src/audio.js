const INT16_MIN = -32768;
const INT16_MAX = 32767;

function clampSample(value) {
  if (value > INT16_MAX) {
    return INT16_MAX;
  }
  if (value < INT16_MIN) {
    return INT16_MIN;
  }
  return Math.round(value);
}

function applyGain(buffer, gain) {
  if (gain === 1 || buffer.length === 0) {
    return buffer;
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.length);
  for (let offset = 0; offset + 1 < buffer.length; offset += 2) {
    view.setInt16(offset, clampSample(view.getInt16(offset, true) * gain), true);
  }

  return buffer;
}

/**
 * Mixes two frame-aligned s16le stereo PCM buffers into one.
 * When there is no ambience, the music buffer is gain-scaled in place.
 */
export function mixPcm(music, ambient, musicGain, ambientGain) {
  if (!ambient) {
    return applyGain(music, musicGain);
  }

  if (music.length !== ambient.length) {
    throw new Error('Cannot mix PCM buffers of different lengths.');
  }

  if (music.length === 0) {
    return Buffer.alloc(0);
  }

  const output = Buffer.allocUnsafe(music.length);
  const musicView = new DataView(music.buffer, music.byteOffset, music.length);
  const ambientView = new DataView(
    ambient.buffer,
    ambient.byteOffset,
    ambient.length,
  );
  const outputView = new DataView(output.buffer, output.byteOffset, output.length);

  for (let offset = 0; offset + 1 < music.length; offset += 2) {
    const musicSample = musicView.getInt16(offset, true) * musicGain;
    const ambientSample = ambientView.getInt16(offset, true) * ambientGain;
    outputView.setInt16(offset, clampSample(musicSample + ambientSample), true);
  }

  return output;
}
