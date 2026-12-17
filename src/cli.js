import { Command } from 'commander';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);

export function createProgram() {
  const program = new Command();

  program
    .name('mehfil')
    .description('Terminal music player with looping local ambience')
    .version(pkg.version)
    .argument('<song>', 'song name or search query')
    .argument('[ambient]', 'ambient sound name (e.g. rain, thunder, ocean)')
    .action((song, ambient) => {
      console.log(`Song: ${song}${ambient ? ` | Ambience: ${ambient}` : ''}`);
      console.log('Playback not implemented yet.');
    });

  return program;
}
