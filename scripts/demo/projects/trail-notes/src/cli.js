#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { addTrail, formatKm, totalKm } from './trails.js';

const FILE = 'trails.json';
const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : []);

const [command, name, km] = process.argv.slice(2);

if (command === 'add') {
  writeFileSync(FILE, `${JSON.stringify(addTrail(load(), { name, km: Number(km) }), null, 2)}\n`);
  console.log(`Saved ${name}.`);
} else if (command === 'list') {
  const trails = load();
  for (const trail of trails) console.log(`${trail.name}  ${formatKm(trail.km)}`);
  console.log(`${trails.length} trails, ${formatKm(totalKm(trails))}`);
} else {
  console.log('Usage: trail-notes add <name> <km> | list');
  process.exitCode = 1;
}
