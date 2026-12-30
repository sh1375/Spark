// Install-time, offline-capable provenance gate for Spark npm lockfiles.
// The approved registry is explicit; npm ci validates package bytes using
// integrity metadata. A local mirror can only substitute byte-identical bytes
// using the separately approved air-gap bundle process.
import { readFileSync } from 'node:fs';

const registry = 'https://registry.npmjs.org/';
const version = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const integrity = /^sha512-[A-Za-z0-9+/]{86}==$/;
const packageName = '(?:@[a-z0-9._-]+/)?[a-z0-9._-]+';
const packagePath = new RegExp('^node_modules/' + packageName + '(?:/node_modules/' + packageName + ')*$', 'i');

function fail(reason) {
  throw new Error(reason);
}

function checkLock(file) {
  const lock = JSON.parse(readFileSync(file, 'utf8'));
  if (lock.lockfileVersion !== 3 || !lock.packages || !Object.hasOwn(lock.packages, '')) {
    fail('Expected npm lockfile version 3');
  }
  const packages = lock.packages;
  let count = 0;
  let bundled = 0;
  for (const [path, entry] of Object.entries(packages)) {
    if (path === '') continue;
    if (!packagePath.test(path) || !entry || !version.test(entry.version || '') || entry.link === true) {
      fail('Invalid locked package entry');
    }
    const name = path.split('node_modules/').pop();
    const leaf = name.slice(name.lastIndexOf('/') + 1);
    if (entry.name !== undefined && entry.name !== name) fail('Unexpected package alias');
    if (entry.inBundle === true) {
      // Bundled children have no separate tarball. Trust only an explicitly
      // bundled dependency of a parent with independently checked provenance.
      const ownerPath = path.slice(0, path.lastIndexOf('/node_modules/'));
      const owner = packages[ownerPath];
      if (!owner || owner.inBundle === true || !Array.isArray(owner.bundleDependencies) ||
          !owner.bundleDependencies.includes(name) || entry.resolved !== undefined ||
          entry.integrity !== undefined) fail('Unexpected bundled package');
      bundled++;
      continue;
    }
    const expected = registry + name + '/-/' + leaf + '-' + entry.version + '.tgz';
    if (entry.resolved !== expected || !integrity.test(entry.integrity || '')) {
      fail('Package tarball source or SHA-512 integrity is not approved');
    }
    count++;
  }
  if (!count) fail('Missing locked packages');
  console.log('Approved npm lockfile provenance: ' + count + ' registry tarballs, ' + bundled + ' bundled packages');
}

try {
  const files = process.argv.slice(2);
  if (!files.length) fail('Pass the lockfile path');
  for (const file of files) checkLock(file);
} catch (error) {
  // Avoid printing malformed lock contents, arbitrary URLs or filesystem paths.
  console.error('Spark npm provenance gate rejected a lockfile.');
  process.exitCode = 1;
}
