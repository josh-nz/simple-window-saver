// Runs every *.test.js file in this folder, one after another, and exits with a non-zero code
// if any of them fails.
//
// Run from anywhere with Node (no packages needed):   node tests/run.js

const { spawnSync } = require('child_process');
const fs = require('fs'), path = require('path');

const files = fs.readdirSync(__dirname).filter(f => f.endsWith('.test.js')).sort();
const failed = [];
for (const file of files) {
  console.log(`\n=== ${file}`);
  const result = spawnSync(process.execPath, [path.join(__dirname, file)], { stdio: 'inherit' });
  if (result.status !== 0) failed.push(file);
}

console.log(failed.length
  ? `\n${failed.length} of ${files.length} test files failed: ${failed.join(', ')}`
  : `\nAll ${files.length} test files passed.`);
if (failed.length) process.exitCode = 1;
