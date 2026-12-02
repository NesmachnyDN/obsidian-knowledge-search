import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
// These development-only release packages omit their own notice file. Accept only the
// reviewed pinned release and exact native binding declared by its parent package.
const developmentNotices = {
  oxlint: {
    version: '1.96.0',
    path: 'node_modules/oxlint/LICENSE',
    label: 'same-version oxlint/LICENSE',
    sha256: '95ced5ecf1133fbf41d409b5555c86c344f83f3b019926057ddbc07cfdcc27b3',
  },
  jscpd: {
    version: '5.4.3',
    path: 'docs/third-party/jscpd-5.4.3-LICENSE.txt',
    label: 'reviewed upstream jscpd LICENSE',
    sha256: '5e6e0182b05c6b9a1d2a120dc788717267b30e4aa1c52658912ce99418a33ce7',
  },
};
function reviewedParent(name, pkg) {
  for (const [parentName, notice] of Object.entries(developmentNotices)) {
    const parent = lock.packages['node_modules/' + parentName];
    if (parent?.dev !== true || parent.version !== notice.version) continue;
    if (name === parentName) return notice;
    if (pkg.optional && parent.optionalDependencies?.[name] === notice.version) return notice;
  }
  return null;
}
function reviewedDevelopmentNotice(path, pkg) {
  if (pkg.dev !== true || pkg.license !== 'MIT') return null;
  const notice = reviewedParent(path.replace(/^node_modules\//, ''), pkg);
  return notice?.version === pkg.version ? notice : null;
}
console.log('| Package | Version | License | Installed license/notice files (SHA-256) |');
console.log('|---|---|---|---|');
for (const [path, pkg] of Object.entries(lock.packages)) {
  if (!path) continue;
  if (!['MIT', 'Apache-2.0', '0BSD'].includes(pkg.license))
    throw Error('Unreviewed license: ' + path);
  let files;
  try {
    files = await readdir(path);
  } catch (error) {
    if (error.code !== 'ENOENT' || !pkg.optional) throw error;
    console.log(
      `| ${path.replace('node_modules/', '')} | ${pkg.version} | ${pkg.license} | Optional platform binary; not installed on this host |`,
    );
    continue;
  }
  const notices = files.filter((name) => /^(license|licence|copying|notice)/i.test(name));
  if (!notices.length && path.startsWith('node_modules/@esbuild/')) {
    const license = await readFile('node_modules/esbuild/LICENSE.md');
    console.log(
      `| ${path.replace('node_modules/', '')} | ${pkg.version} | ${pkg.license} | Same-version esbuild/LICENSE.md: ${createHash('sha256').update(license).digest('hex')} |`,
    );
    continue;
  }
  if (!notices.length) {
    const reviewed = reviewedDevelopmentNotice(path, pkg);
    if (!reviewed) throw Error('Missing license: ' + path);
    const digest = createHash('sha256')
      .update(await readFile(reviewed.path))
      .digest('hex');
    if (reviewed.sha256 && digest !== reviewed.sha256)
      throw Error('Reviewed license changed: ' + path);
    console.log(
      `| ${path.replace('node_modules/', '')} | ${pkg.version} | ${pkg.license} | ${reviewed.label}: ${digest} |`,
    );
    continue;
  }
  const hashes = [];
  for (const name of notices)
    hashes.push(
      name +
        ': ' +
        createHash('sha256')
          .update(await readFile(path + '/' + name))
          .digest('hex'),
    );
  console.log(
    `| ${path.replace('node_modules/', '')} | ${pkg.version} | ${pkg.license} | ${hashes.join('; ')} |`,
  );
}
