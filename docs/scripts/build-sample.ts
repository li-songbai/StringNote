import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {encodeShareToken,decodeShareInput,looksLikeShareInput} from '../../app/Xianpu.Tauri/src/share-code';
import type { Score } from '../../app/Xianpu.Tauri/src/score';
const source=process.argv[2],out=process.argv[3],write=process.argv.includes('--write');
const score=JSON.parse(await fs.readFile(source,'utf8')) as Score;
const token=await encodeShareToken(score);
assert(looksLikeShareInput(token));
assert.deepEqual(await decodeShareInput(token),score);
if(write) await fs.writeFile(out,token+'\n','utf8');
assert.deepEqual(await decodeShareInput(await fs.readFile(out,'utf8')),score);

console.log('PASS: production share encoder/decoder and published score match.');
