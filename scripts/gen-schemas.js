'use strict';
// Writes docs/schemas/*.schema.json from src/connectome/schema.js. Run after changing the constants there.
const fs = require('fs');
const path = require('path');
const all = Object.assign({}, require('../src/connectome/schema').jsonSchemas(), require('../src/signals/rule-schema').jsonSchemas());
const dir = path.join(__dirname, '..', 'docs', 'schemas');
fs.mkdirSync(dir, { recursive: true });
for (const [file, schema] of Object.entries(all)) fs.writeFileSync(path.join(dir, file), JSON.stringify(schema, null, 2) + '\n');
console.log('wrote ' + Object.keys(all).length + ' schema file(s)');
