const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const files = ['geoip.metadb', 'geoip.dat', 'geosite.dat', 'ASN.mmdb'];
const defaultDirectories = [path.resolve(__dirname, '../../GeoData'), path.resolve(__dirname, '../build/GeoData')];

async function hasData(file) {
  try {
    const entry = await fs.stat(file);
    return entry.isFile() && entry.size > 0;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function seedGeoData(home, fallbackDirectory) {
  const sources = fallbackDirectory ? [...defaultDirectories, fallbackDirectory] : defaultDirectories;
  await Promise.all(files.map(async name => {
    const target = path.join(home, name);
    if (await hasData(target)) return;
    for (const directory of sources) {
      const source = path.join(directory, name);
      if (!(await hasData(source))) continue;
      const temporary = target + '.' + randomUUID() + '.tmp';
      try {
        await fs.copyFile(source, temporary);
        await fs.rename(temporary, target);
      } finally {
        await fs.rm(temporary, {force:true});
      }
      return;
    }
  }));
}

module.exports = {seedGeoData};
