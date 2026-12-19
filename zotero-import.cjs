#!/usr/bin/env node
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function parse(args) {
  const options = { urls: [] };
  const flags = new Set(['data-dir', 'manifest', 'collection', 'title', 'timeout']);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (!arg.startsWith('--')) {
      options.urls.push(arg);
      continue;
    }
    const flag = arg.slice(2);
    if (!flags.has(flag) || i === args.length - 1 || args[i + 1].startsWith('--')) throw new Error('Invalid argument: ' + arg);
    options[flag] = args[++i];
  }
  return options;
}

async function readPage(url, givenTitle) {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP(S) URLs are supported');
  if (givenTitle) return { url, title: givenTitle, itemType: 'webpage' };
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok || !response.headers.get('content-type')?.includes('html')) {
      throw new Error('No readable webpage metadata');
    }
    const html = await response.text();
    const rawTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
    const title = rawTitle?.replace(/\s+/g, ' ').trim().replace(
      /&(amp|lt|gt|quot|apos|#39|#x27|nbsp);/gi,
      (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#x27': "'", nbsp: ' ' })[entity.toLowerCase()]
    );
    return { url: response.url, title: title || url, itemType: 'webpage' };
  } catch (error) {
    console.error('Metadata unavailable for ' + url + ': ' + error.message);
    return { url, title: url, itemType: 'webpage' };
  }
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: node zotero-import.cjs --data-dir ZOTERO_DATA --collection "XAI/LLM" [--manifest batch.json | URL ...]');
    return;
  }
  const dataDir = options['data-dir'] || process.env.ZOTERO_IMPORT_DATA_DIR;
  if (!dataDir) throw new Error('Specify --data-dir, or set ZOTERO_IMPORT_DATA_DIR');
  if (Boolean(options.manifest) === Boolean(options.urls.length)) throw new Error('Supply a manifest or one or more URLs');
  if (options.title && options.urls.length !== 1) throw new Error('--title requires exactly one URL');
  const timeout = Number(options.timeout || 120);
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('--timeout must be positive');
  const collection = options.collection?.split('/').map(part => part.trim());
  if (options.urls.length > 1000) throw new Error('A batch must contain 1–1000 records');
  const records = options.manifest
    ? JSON.parse((await fs.readFile(options.manifest, 'utf8')).replace(/^\uFEFF/, ''))
    : [];
  for (let i = 0; i < options.urls.length; i += 8) {
    records.push(...await Promise.all(options.urls.slice(i, i + 8).map(url => readPage(url, options.title))));
  }
  if (!Array.isArray(records) || !records.length || records.length > 1000) throw new Error('A batch must contain 1–1000 records');
  const manifestDir = options.manifest ? path.dirname(path.resolve(options.manifest)) : process.cwd();
  for (const entry of records) {
    if (!entry || typeof entry !== 'object') throw new Error('Every record must be an object');
    if (collection && !entry.collection) entry.collection = collection;
    if (entry.pdf) entry.pdf = path.resolve(manifestDir, entry.pdf);
  }
  const queue = path.join(dataDir, 'quick-import');
  const inbox = path.join(queue, 'inbox');
  const outbox = path.join(queue, 'outbox');
  if (!(await fs.stat(outbox).catch(() => null))?.isDirectory()) throw new Error('Quick Import plugin queue unavailable. Open Zotero and enable Quick Import.');
  const name = randomUUID() + '.json';
  const request = path.join(inbox, name);
  const response = path.join(outbox, name);
  await fs.writeFile(request + '.tmp', JSON.stringify(records), { flag: 'wx' });
  await fs.rename(request + '.tmp', request);
  const deadline = Date.now() + timeout * 1000;
  while (Date.now() < deadline) {
    try {
      const result = JSON.parse(await fs.readFile(response, 'utf8'));
      console.log(JSON.stringify(result, null, 2));
      await fs.unlink(response);
      if (result.error || result.results?.some(row => row.error)) process.exitCode = 1;
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Job may still be running. Retrieve its response from ' + response);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
