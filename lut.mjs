// Writes grade.js LUTs as .cube files for ffmpeg.
//   node lut.mjs grade.json out.cube          one grade
//   echo '[{"grade":{},"out":"a.cube"}]' | node lut.mjs    many at once
import { readFileSync, writeFileSync } from 'node:fs';
import { buildLUT } from './grade.js';

const SIZE = 33;
export function cube(grade, size = SIZE) {
  const lut = buildLUT(grade, size), rows = [`LUT_3D_SIZE ${size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  for (let i = 0; i < lut.length; i += 3) rows.push(`${lut[i].toFixed(7)} ${lut[i + 1].toFixed(7)} ${lut[i + 2].toFixed(7)}`);
  return rows.join('\n') + '\n';
}
const [, , src, out] = process.argv;
const jobs = src ? [{ grade: JSON.parse(readFileSync(src, 'utf8')), out }] : JSON.parse(readFileSync(0, 'utf8'));
for (const job of jobs) writeFileSync(job.out, cube(job.grade), { flag: 'wx' });   // never over an existing file
