import fs from 'fs';
import path from 'path';

const file = path.resolve(process.cwd(), 'client/src/1-kernel/core/InputContextManager.ts');
let content = fs.readFileSync(file, 'utf-8');

content = content.replace(/Engine\.time\.now\(\)/g, 'Date.now()');
content = content.replace(/Engine\.timer\.setTimeout/g, 'setTimeout');
content = content.replace(/Engine\.timer\.clearTimeout/g, 'clearTimeout');

fs.writeFileSync(file, content, 'utf-8');
console.log('Updated InputContextManager.ts');
