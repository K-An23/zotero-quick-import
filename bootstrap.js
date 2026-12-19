const QueueTimer = ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');
const QUEUE = 'quick-import';
let timer;
let active = false;
const itemTypes = new Set(['webpage', 'blogPost', 'journalArticle', 'preprint', 'conferencePaper']);
const itemFields = ['title', 'url', 'date', 'DOI', 'websiteTitle', 'blogTitle',
  'publicationTitle', 'abstractNote', 'archive', 'archiveID', 'proceedingsTitle'];
const normalize = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const urlKey = value => String(value || '').trim().replace(/^https?:\/\/(www\.)?/i, '').replace(/#.*$/, '').replace(/\/index\.html$/, '').replace(/\/$/, '');
const doiKey = value => String(value || '').toLowerCase().replace(/^(https?:\/\/doi\.org\/|doi:\s*)/, '').trim();

function install() {}
function uninstall() {}
function startup() {
  timer = QueueTimer.setInterval(processQueue, 750);
}
function shutdown() {
  QueueTimer.clearInterval(timer);
}

async function getCollection(libraryID, names, cache) {
  let parentID = false;
  for (const name of names) {
    const cacheKey = JSON.stringify([parentID, name]);
    if (!cache.has(cacheKey)) {
      const existing = parentID ? Zotero.Collections.getByParent(parentID, false) : Zotero.Collections.getByLibrary(libraryID);
      const matches = existing
        .filter(collection => collection.name === name && (collection.parentID || false) === parentID);
      if (matches.length > 1) throw new Error('Ambiguous collection: ' + name);
      const collection = matches[0] || new Zotero.Collection({ libraryID, name, parentID });
      if (!matches.length) await collection.saveTx();
      cache.set(cacheKey, collection.id);
    }
    parentID = cache.get(cacheKey);
  }
  return parentID;
}

async function processBatch(batch) {
  if (!Array.isArray(batch) || batch.length > 1000) throw new Error('Expected an array of up to 1000 records');
  const libraryID = Zotero.Libraries.userLibraryID;
  const candidates = (await Zotero.Items.getAll(libraryID, true, false)).filter(item => item.isRegularItem());
  const byUrl = new Map();
  const byDoi = new Map();
  const byTitle = new Map();
  const cache = new Map();
  function index(item) {
    const url = urlKey(item.getField('url'));
    const doi = doiKey(item.getField('DOI'));
    const title = normalize(item.getField('title'));
    if (url && !byUrl.has(url)) byUrl.set(url, item);
    if (doi && !byDoi.has(doi)) byDoi.set(doi, item);
    if (title) {
      if (byTitle.has(title) && byTitle.get(title) !== item) byTitle.set(title, null);
      else byTitle.set(title, item);
    }
  }
  candidates.forEach(index);
  const results = [];
  for (const entry of batch) {
    try {
      if (!entry || typeof entry !== 'object') throw new Error('Expected a record');
      if (entry.url && !/^https?:\/\//i.test(entry.url)) throw new Error('Only HTTP(S) URLs are supported');
      if (entry.collection && (!Array.isArray(entry.collection) || entry.collection.some(name => typeof name !== 'string' || !name.trim()))) {
        throw new Error('collection must be an array of folder names');
      }
      const title = normalize(entry.title);
      const doi = doiKey(entry.DOI);
      const url = urlKey(entry.url);
      const titleMatch = byTitle.get(title);
      const compatibleTitle = titleMatch && (!url || !titleMatch.getField('url') || url === urlKey(titleMatch.getField('url')))
        && (!doi || !titleMatch.getField('DOI') || doi === doiKey(titleMatch.getField('DOI')));
      let item = entry.key
        ? await Zotero.Items.getByLibraryAndKeyAsync(libraryID, entry.key)
        : byDoi.get(doi) || byUrl.get(url) || (compatibleTitle ? titleMatch : null);
      if (entry.key && !item?.isRegularItem()) throw new Error('Parent item not found: ' + entry.key);
      const created = !item;
      if (created) {
        if (!itemTypes.has(entry.itemType || 'webpage') || !title) throw new Error('A supported itemType and title are required');
        item = new Zotero.Item(entry.itemType || 'webpage');
        item.libraryID = libraryID;
        for (const field of itemFields) {
          if (entry[field]) item.setField(field, entry[field]);
        }
        if (entry.creators?.length) item.setCreators(entry.creators);
      }
      const collection = await getCollection(libraryID, entry.collection || [], cache);
      if (collection && !item.inCollection(collection)) item.addToCollection(collection);
      if (created || collection) await item.saveTx();
      if (created) index(item);
      let attachment;
      if (entry.pdf) {
        const title = entry.attachmentTitle || '网页 PDF';
        for (const id of item.getAttachments()) {
          const existing = Zotero.Items.get(id);
          if (existing.getField('title') === title && existing.attachmentContentType === 'application/pdf' && await existing.fileExists()) {
            attachment = existing;
            break;
          }
        }
        if (!attachment) {
          const info = await IOUtils.stat(entry.pdf);
          const head = await IOUtils.read(entry.pdf, { maxBytes: 5 });
          if (info.type !== 'regular' || String.fromCharCode(...head) !== '%PDF-') throw new Error('Invalid PDF file');
          attachment = await Zotero.Attachments.importFromFile({ file: entry.pdf, parentItemID: item.id, title });
        }
      }
      results.push({ key: item.key, created, attachment: attachment?.key });
    } catch (error) {
      results.push({ error: String(error) });
    }
  }
  return results;
}

async function processQueue() {
  if (active) return;
  active = true;
  try {
    const dir = PathUtils.join(Zotero.DataDirectory.dir, QUEUE);
    const inbox = PathUtils.join(dir, 'inbox');
    const outbox = PathUtils.join(dir, 'outbox');
    await IOUtils.makeDirectory(inbox, { createAncestors: true });
    await IOUtils.makeDirectory(outbox, { createAncestors: true });
    for (const file of await IOUtils.getChildren(inbox)) {
      const name = PathUtils.filename(file);
      if (!/^[a-f0-9-]{36}\.json$/i.test(name)) continue;
      const output = PathUtils.join(outbox, name);
      if (!(await IOUtils.exists(output))) {
        let result;
        try {
          result = { results: await processBatch(await IOUtils.readJSON(file)) };
        } catch (error) {
          result = { error: String(error) };
        }
        await IOUtils.writeJSON(output, result, { tmpPath: output + '.tmp' });
      }
      await IOUtils.remove(file);
    }
  } catch (error) {
    Zotero.logError(error);
  } finally {
    active = false;
  }
}
