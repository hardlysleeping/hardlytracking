import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chapterNumberOf,
  countDownloadsPages,
  folderBook,
  importDownloads,
  linkedMihonPages,
  MIHON_DOWNLOAD_KEY,
  isPageName,
  orderChapters,
  parseScan,
} from '../../src/lib/files/mihon-downloads.ts';

import { LibraryStore } from '../../src/lib/db/store.ts';
import { memoryDatabase } from '../../src/lib/db/open.ts';
import { applyDocument } from '../../src/lib/sync/apply.ts';
import { toDocument } from '../../src/lib/backup/mihon.ts';
import { writeZip } from '../../src/lib/files/zip-write.ts';

const at = (name, path = `content://tree/chapter/${name}`, kind = 'folder', ext = '', bytes = 0) => ({ name, path, kind, ext, bytes });

test('a chapter name sorts by the first number in it, and specials go last', () => {
  assert.equal(chapterNumberOf('Vol.2 Ch.14.5 — A title'), 14.5);
  assert.equal(chapterNumberOf('Ch. 7'), 7);
  assert.equal(chapterNumberOf('Chapter 100'), 100);
  assert.equal(chapterNumberOf('Omake'), null);
  const ordered = orderChapters([
    at('Omake'),
    at('Ch.10'),
    at('Ch.2'),
    at('Ch.1.5'),
  ]).map((chapter) => chapter.name);
  assert.deepEqual(ordered, ['Ch.1.5', 'Ch.2', 'Ch.10', 'Omake']);
});

test('a scan keeps readable chapters and drops the rest', () => {
  const scan = parseScan({
    folder: { path: 'content://tree/downloads', name: 'downloads' },
    series: [
      {
        title: 'A Title',
        path: 'content://tree/downloads/A%20Title',
        chapters: [
          { name: 'Ch.2', path: 'p2', kind: 'folder' },
          { name: 'Ch.1', path: 'p1', kind: 'folder' },
          // Not a chapter: an unknown extension, a nameless entry, an empty path.
          { name: 'notes.txt', path: 'p9', kind: 'file', ext: 'txt' },
          { name: '', path: 'p10', kind: 'folder' },
          { name: 'Ch.3', path: '', kind: 'folder' },
        ],
      },
      // A title with nothing readable in it is not a row.
      { title: 'Empty', path: 'content://tree/downloads/Empty', chapters: [{ name: '', path: '' }] },
      { title: '', path: 'content://tree/downloads/nameless', chapters: [{ name: 'Ch.1', path: 'p1' }] },
      { title: 'CBZ Only', path: 'content://tree/downloads/CBZ', chapters: [{ name: 'Vol 1', path: 'c1', kind: 'file', ext: 'CBZ', bytes: 2048 }] },
    ],
  });
  assert.equal(scan.folder?.name, 'downloads');
  assert.deepEqual(scan.series.map((row) => row.title), ['A Title', 'CBZ Only']);
  assert.deepEqual(scan.series[0]?.chapters.map((chapter) => chapter.name), ['Ch.1', 'Ch.2']);
  // The extension is normalised, and its size survives.
  assert.equal(scan.series[1]?.chapters[0]?.ext, 'cbz');
  assert.equal(scan.series[1]?.chapters[0]?.bytes, 2048);
});

test('a scan with no folder and nothing in it is empty, not broken', () => {
  assert.deepEqual(parseScan(null), { folder: null, series: [] });
  assert.deepEqual(parseScan({ series: [] }), { folder: null, series: [] });
  assert.deepEqual(parseScan({ folder: { path: '', name: '' }, series: [] }), { folder: null, series: [] });
});

test('only image names are pages', () => {
  for (const name of ['001.jpg', '002.JPEG', 'page 3.png', 'x.webp', 'y.avif']) assert.equal(isPageName(name), true, name);
  for (const name of ['.nomedia', 'thumb.tmp', 'cover', 'notes.txt', '']) assert.equal(isPageName(name), false, name);
});

test('extensionless linked chapters and pages use the document MIME type', async () => {
  const { listDownloadsPages, openDownloadsChapter } = await import('../../src/lib/files/mihon-downloads.ts');
  const scan = parseScan({ series: [{ title: 'No suffix', path: 'content://title', chapters: [
    { name: 'Chapter 1', path: 'content://chapter', kind: 'file', mimeType: 'application/zip' },
  ] }] });
  assert.equal(scan.series[0].chapters[0].ext, 'cbz');
  const bridge = {
    ...fakeBridge(),
    chapter: async () => ({ pages: [
      { name: '001', path: 'content://page/1', mediaType: 'image/png' },
      { name: '002', path: 'content://page/2', mediaType: 'image/jpeg' },
    ] }),
  };
  const chapter = at('Chapter 1', 'content://chapter');
  const pages = await listDownloadsPages(chapter, async () => bridge);
  assert.deepEqual(pages.map(page => page.name), ['001', '002']);
  const book = await openDownloadsChapter(chapter, async () => bridge);
  assert.equal(book.pageCount, 2);
  assert.equal((await book.open(0)).type, 'image/png');
  assert.equal((await book.open(1)).type, 'image/jpeg');
});

test('a folder chapter is a book in natural page order', async () => {
  const pages = [
    { name: '10.jpg', path: 'c/10.jpg' },
    { name: '2.jpg', path: 'c/2.jpg' },
    { name: '1.jpg', path: 'c/1.jpg' },
    { name: '.nomedia', path: 'c/.nomedia' },
  ];
  const book = folderBook(pages, async (path) => new Uint8Array([path === 'c/2.jpg' ? 0x42 : 0x41]));
  assert.equal(book.pageCount, 3, 'the non-image is not a page');
  const first = await book.open(0);
  assert.equal(first.type, 'image/jpeg');
  assert.deepEqual([...(new Uint8Array(await first.arrayBuffer()))], [0x41], 'page 1 is 1.jpg, not 10.jpg');
  const second = await book.open(1);
  assert.deepEqual([...(new Uint8Array(await second.arrayBuffer()))], [0x42], 'page 2 is 2.jpg');
  await assert.rejects(() => book.open(3), /past the end/);
  book.close();
});

test('an empty read is an error naming the page, not a blank page', async () => {
  const book = folderBook([{ name: '1.jpg', path: 'c/1.jpg' }], async () => new Uint8Array());
  await assert.rejects(() => book.open(0), /1\.jpg is empty/);
});

const fakeStore = () => new LibraryStore(memoryDatabase());

const fakeBridge = (pages = ['1.jpg', '2.jpg']) => ({
  pick: async () => ({ folder: { path: 'content://tree', name: 'downloads' } }),
  saved: async () => ({ folder: { path: 'content://tree', name: 'downloads' } }),
  forget: async () => {},
  scan: async () => ({ folder: { path: 'content://tree', name: 'downloads' }, series: [] }),
  chapter: async ({ path }) => ({
    pages: path.includes('broken') ? [] : pages.map((name) => ({ name, path: `${path}/${name}` })),
  }),
  file: async () => ({ base64: 'QUJD' }),
});

const scanOf = (series) => ({ folder: { path: 'content://tree', name: 'downloads' }, series });

test('an import indexes another app\'s chapters without copying a byte', async () => {
  const store = fakeStore();
  const result = await importDownloads(
    store,
    scanOf([
      {
        title: 'A Title',
        path: 'content://tree/A%20Title',
        chapters: [
          { name: 'Ch.2', path: 'content://tree/A/2', kind: 'folder', ext: '', bytes: 0 },
          { name: 'Ch.1', path: 'content://tree/A/1', kind: 'folder', ext: '', bytes: 0 },
        ],
      },
    ]),
    { load: async () => fakeBridge() },
  );
  assert.deepEqual(result, { series: 1, chapters: 2, skipped: [], errors: [] });
  const [series] = await store.listSeries();
  assert.equal(series.provider, 'local');
  assert.equal(series.title, 'A Title');
  assert.match(series.id, /^local:mihondl:/);

  const chapters = (await store.listChapters(series.id)).sort((a, b) => a.number - b.number);
  assert.deepEqual(chapters.map((row) => row.name), ['Ch.1', 'Ch.2']);
  assert.deepEqual(chapters.map((row) => row.pageCount), [2, 2]);

  assert.deepEqual(await store.listBooks(), [], 'nothing is copied into the library');
  const load = async () => fakeBridge();
  for (const [index, chapter] of chapters.entries()) {
    const pages = await linkedMihonPages(store, chapter.id, load);
    assert.equal(pages.length, 2);
    assert.equal(pages[0].url, `mihondl:content://tree/A/${index + 1}#0`);
    assert.equal((await pages[0].open()).type, 'image/jpeg');
  }
});

test('a second run skips what is already here, and never duplicates a row', async () => {
  const store = fakeStore();
  const scan = scanOf([{ title: 'A Title', path: 'content://tree/A', chapters: [at('Ch.1', 'content://tree/A/1')] }]);
  const first = await importDownloads(store, scan, { load: async () => fakeBridge() });
  assert.equal(first.series, 1);
  const again = await importDownloads(store, scan, { load: async () => fakeBridge() });
  assert.deepEqual(again, { series: 0, chapters: 0, skipped: ['A Title'], errors: [] });
  const [title] = await store.listSeries();
  const [firstChapter] = await store.listChapters(title.id);
  await store.setProgress(firstChapter.id, 1, 2);
  scan.series[0].chapters.unshift(at('Ch.0', 'content://tree/A/0'));
  assert.equal((await importDownloads(store, scan, { load: async () => fakeBridge() })).chapters, 1);
  assert.equal((await store.listSeries()).length, 1);
  assert.equal((await store.listChapters(title.id)).length, 2);
  assert.equal((await store.getProgress(firstChapter.id)).page, 1);
});

test('a title with no readable chapter is an error, and the next title still imports', async () => {
  const store = fakeStore();
  const result = await importDownloads(
    store,
    scanOf([
      { title: 'Broken', path: 'content://tree/broken', chapters: [at('Ch.1', 'content://tree/broken/1')] },
      { title: 'Fine', path: 'content://tree/fine', chapters: [at('Ch.1', 'content://tree/fine/1')] },
    ]),
    { load: async () => fakeBridge() },
  );
  assert.equal(result.series, 1);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /^Broken: no readable chapter/);
  assert.deepEqual((await store.listSeries()).map((row) => row.title), ['Fine']);
});

test('counting a chapter\'s pages reads names, not pixels', async () => {
  const chapter = at('Ch.1', 'content://tree/A/1');
  assert.equal(await countDownloadsPages(chapter, async () => fakeBridge(['1.jpg', '2.jpg', '3.jpg'])), 3);
  // An unreadable folder is 0 pages rather than an exception the importer would report as a failure.
  assert.equal(await countDownloadsPages(at('Ch.1', 'content://tree/broken/1'), async () => fakeBridge()), 0);
  // A file chapter has no page listing here: its count is the archive's business.
  assert.equal(await countDownloadsPages(at('Vol 1', 'content://tree/A/1.cbz', 'file', 'cbz'), async () => fakeBridge()), 0);
});

test('a restored chapter links to its CBZ with its category, read mark and resume page intact', async () => {
  const store = fakeStore();
  const source = '2499283573021220255';
  const doc = toDocument({
    categories: [{ id: '5', name: 'Reading', order: 0 }],
    sources: [{ sourceId: source, name: 'Source' }],
    stores: [],
    mangas: [{
      source, title: 'A Title', url: '/manga', categories: ['5'], dateAdded: 1,
      chapters: [{ url: '/ch/1', name: 'Ch.1', scanlator: 'Group', chapterNumber: 1, read: true, lastPageRead: 1 }],
      history: [{ url: '/ch/1', lastRead: 200 }], tracking: [],
    }],
  }, { device: 'test', at: 300 });
  await applyDocument(store, doc);
  const [series] = await store.listSeries();
  const [chapter] = await store.listChapters(series.id);
  const archive = at('Group_Ch.1', 'content://tree/A/1.cbz', 'file', 'cbz', 2048);
  const load = async () => ({
    ...fakeBridge(),
    file: async () => ({
      base64: Buffer.from(writeZip([
        { name: '1.png', bytes: Uint8Array.of(1) },
        { name: '2.png', bytes: Uint8Array.of(2) },
      ])).toString('base64'),
    }),
  });
  const result = await importDownloads(store, scanOf([
    { title: 'A Title', source: 'Source (EN)', path: 'content://tree/A', chapters: [archive] },
  ]), { load });
  assert.deepEqual(result, { series: 0, chapters: 1, skipped: [], errors: [] });
  assert.deepEqual((await store.listSeries()).map((row) => row.id), [series.id]);
  assert.deepEqual(series.categoryIds, ['c:5']);
  assert.equal(await store.isRead(chapter.id), true);
  assert.equal((await store.getPosition(series.id)).page, 1);
  assert.equal((await store.getPref(MIHON_DOWNLOAD_KEY + chapter.id)).path, archive.path);
  const pages = await linkedMihonPages(store, chapter.id, load);
  assert.deepEqual(new Uint8Array(await (await pages[1].open()).arrayBuffer()), Uint8Array.of(2));

  await store.setPref(`mihonSource:${source}`, 'Source (EN)');
  await importDownloads(store, scanOf([
    { title: 'A Title', source: 'Source (ES)', path: 'content://tree/Spanish/A', chapters: [
      { ...archive, path: 'content://tree/Spanish/A/1.cbz' },
    ] },
  ]), { load });
  assert.equal((await store.getPref(MIHON_DOWNLOAD_KEY + chapter.id)).path, archive.path);
  assert.equal((await store.listSeries()).length, 2, 'the Spanish comic remains separately readable');
});

test('folder backup reads only the discovered file, handles no backup and surfaces permission failures', async () => {
  const { latestFolderBackup, scanDownloadsFolder } = await import('../../src/lib/files/mihon-downloads.ts');
  const bridge = {
    latestBackup: async ({path}) => path === 'root' ? {name:'latest.tachibk',path:'selected'} : {},
    file: async ({path}) => { assert.equal(path, 'selected'); return {base64:'AQID'}; },
    scan: async () => { throw new Error('access expired'); },
  };
  const load = async () => bridge;
  assert.deepEqual(await latestFolderBackup('root',load), {name:'latest.tachibk',bytes:new Uint8Array([1,2,3])});
  assert.equal(await latestFolderBackup('downloads',load), null);
  await assert.rejects(scanDownloadsFolder(load), /access expired/);
});

test('a restored folder opens without the extension, even when the resume point is online only', async () => {
  const { preferLinkedDownloads } = await import('../../src/lib/files/mihon-downloads.ts');
  const store = fakeStore();
  const series = { id: 'dalvik:123:/title', title: 'Title', provider: 'dalvik' };
  const chapters = [1, 2].map(number => ({
    number, id: `dalvik:ch:123:/ch/${number}`, seriesId: series.id, name: `Ch.${number}`, pageCount: 0, read: false,
  }));
  await store.addSeries(series);
  await store.putChapters(series.id, chapters);
  await store.setPosition(series.id, chapters[0].id, 3);
  const load = async () => fakeBridge();
  const result = await importDownloads(store, scanOf([
    { title: 'Title', source: 'Source', path: 'content://tree/Title', chapters: [at('Ch.2')] },
  ]), { load });
  assert.equal(result.chapters, 1);
  const { linked } = await store.chapterFlags(await store.listChapters(series.id));
  assert.deepEqual([...linked], [chapters[1].id]);
  assert.equal(preferLinkedDownloads(series.id, linked, []), true);
  assert.equal(preferLinkedDownloads(series.id, linked, [{id:'dalvik:src:123'}]), false);
  assert.equal(preferLinkedDownloads(series.id, new Set(), []), false);
  assert.equal(preferLinkedDownloads('komga:1', linked, []), false);
  const pages = await linkedMihonPages(store, chapters[1].id, load);
  assert.ok((await pages[0].open()).size > 0);
  assert.equal((await store.getPosition(series.id)).chapterId, chapters[0].id);
});
