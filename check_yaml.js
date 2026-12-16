const fs = require('fs');
const yaml = require('js-yaml');

try {
  const doc = yaml.load(fs.readFileSync('.github/workflows/night-shift.yml', 'utf8'));
  console.log('YAML is valid');
} catch (e) {
  console.error(e);
  process.exit(1);
}
