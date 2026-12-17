import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { render } from 'ink';
import { App } from './ui/App.js';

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
    .action(async (song, ambient) => {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        console.error('mehfil needs an interactive terminal (TTY).');
        process.exitCode = 1;
        return;
      }

      const instance = render(
        createElement(App, {
          song,
          ambient: ambient ?? null,
          version: pkg.version,
        }),
      );

      await instance.waitUntilExit();
      console.log('\n  ♪ mehfil — until next session.\n');
    });

  return program;
}
