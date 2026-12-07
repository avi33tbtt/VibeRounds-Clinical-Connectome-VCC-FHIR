'use strict';
// Writes docs/schemas/*.schema.json from src/connectome/schema.js. Run after changing the constants there.
const fs = require('fs');
const path = require('path');
const { jsonSchemas } = require('../src/connectome/schema');
const dir = path.join(__dirname, '..', 'docs', 'schemas');
fs.mkdirSync(dir, { recursive: true });
for (const [file, schema] of Object.entries(jsonSchemas())) fs.writeFileSync(path.join(dir, file), JSON.stringify(schema, null, 2) + '\n');
console.log('wrote ' + Object.keys(jsonSchemas()).length + ' schema file(s)');
