#!/usr/bin/env bun
import skills from '../src/lib/skills';

async function main() {
  try {
    if (skills && typeof skills.getProjectMap === 'function') {
      const map = await skills.getProjectMap();
      console.log('--- Project Map ---');
      console.log(map);
      process.exit(0);
    }
    console.error('Skills.getProjectMap not available');
    process.exit(2);
  } catch (e) {
    console.error('Failed to print project map:', (e as Error).message || e);
    process.exit(1);
  }
}

main();
